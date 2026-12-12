// @vitest-environment node
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { diagnose, type DaemonIdentity } from '../../shared/diagnostics';
import { DaemonLink, resolveConnection, type DaemonConnection } from '../../electron/daemon-link';
import { fetchHealth, readAppBuild, readLiveInstance } from '../../electron/instance';

let dir: string;
let holders: ChildProcess[] = [];
let servers: Server[] = [];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'nas-ui-instance-')); });
afterEach(async () => {
  for (const holder of holders) holder.kill();
  for (const server of servers) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
  holders = []; servers = [];
  rmSync(dir, { recursive: true, force: true });
});

const sleeper = (): ChildProcess => { const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' }); holders.push(child); return child; };

function writeConfig(port: number, stateName = 'config-state'): string {
  const state = join(dir, stateName); mkdirSync(state, { recursive: true });
  const path = join(dir, 'config.json');
  writeFileSync(path, JSON.stringify({ stateDir: state, mcpHttpPort: port }));
  return path;
}
function writeInstance(pid: number, port: number | null, stateDir: string): string {
  const instanceDir = join(dir, 'instance'); mkdirSync(instanceDir, { recursive: true });
  writeFileSync(join(instanceDir, 'instance.json'), JSON.stringify({
    instanceId: 'a'.repeat(8), pid, port, startedAt: new Date().toISOString(), version: '0.3.1', commit: 'abc1234', protocolVersion: 1, eventVersion: 1, configPath: 'C:\\install\\data\\config.json', stateDir,
  }));
  return instanceDir;
}

describe('resolveConnection', () => {
  it('follows the running daemon\u2019s record and reports that the configuration names another one', () => {
    const holder = sleeper();
    const live = join(dir, 'live-state'); mkdirSync(live);
    const connection = resolveConnection(writeConfig(4395), writeInstance(holder.pid!, 4405, live)) as DaemonConnection;
    expect(connection.source).toBe('instance');
    expect(connection.port).toBe(4405);
    expect(connection.stateDir).toBe(live);
    expect(connection.configured?.port).toBe(4395);
  });

  it('reports no difference when the configuration and the running daemon agree', () => {
    const holder = sleeper();
    const config = writeConfig(4405);
    const connection = resolveConnection(config, writeInstance(holder.pid!, 4405, join(dir, 'config-state'))) as DaemonConnection;
    expect(connection.source).toBe('instance');
    expect(connection.configured).toBeUndefined();
  });

  it('falls back to the configuration when the recorded process is gone, when the port is not bound yet, or when there is no record', async () => {
    const dead = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await new Promise<void>((resolve) => dead.once('exit', () => resolve()));
    const config = writeConfig(4395);
    expect((resolveConnection(config, writeInstance(dead.pid!, 4405, dir)) as DaemonConnection).source).toBe('config');
    const holder = sleeper();
    expect((resolveConnection(config, writeInstance(holder.pid!, null, dir)) as DaemonConnection).port).toBe(4395);
    expect((resolveConnection(config, join(dir, 'nothing-here')) as DaemonConnection).source).toBe('config');
  });

  it('still reaches a running daemon when the configuration file is missing, and reports an error when neither exists', () => {
    const holder = sleeper();
    const live = join(dir, 'live-state'); mkdirSync(live);
    const found = resolveConnection(join(dir, 'missing.json'), writeInstance(holder.pid!, 4405, live)) as DaemonConnection;
    expect(found.port).toBe(4405);
    expect('error' in (resolveConnection(join(dir, 'missing.json'), join(dir, 'none')) as object)).toBe(true);
  });
});

describe('readLiveInstance, fetchHealth, readAppBuild', () => {
  it('ignores a malformed record', () => {
    const instanceDir = join(dir, 'instance'); mkdirSync(instanceDir);
    writeFileSync(join(instanceDir, 'instance.json'), '{"pid": "x"');
    expect(readLiveInstance(instanceDir)).toBeUndefined();
  });

  it('accepts only an identity answer from /health', async () => {
    const good = { ok: true, instanceId: 'i'.repeat(8), pid: 77, port: 1, version: '0.3.1', commit: 'abc1234', protocolVersion: 1, eventVersion: 1, startedAt: new Date().toISOString(), uptimeSec: 5 };
    const server = createServer((request, reply) => { reply.writeHead(request.url === '/health' ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(request.url === '/health' ? good : {})); });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    expect((await fetchHealth(port))?.pid).toBe(77);
    const other = createServer((_request, reply) => { reply.writeHead(200).end('<html>not a daemon</html>'); });
    servers.push(other);
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    expect(await fetchHealth((other.address() as AddressInfo).port)).toBeUndefined();
  });

  it('reads the Developer Mode state the daemon reports, and ignores anything malformed', async () => {
    const answer = (developerMode: unknown): Promise<number> => new Promise((resolve) => {
      const body = { ok: true, instanceId: 'i'.repeat(8), pid: 77, port: 1, version: '0.3.1', commit: 'abc1234', protocolVersion: 1, eventVersion: 1, startedAt: new Date().toISOString(), uptimeSec: 5, developerMode };
      const server = createServer((_request, reply) => { reply.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body)); });
      servers.push(server);
      server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
    });
    expect((await fetchHealth(await answer({ available: true, active: true, expiresAt: '2026-12-02T04:00:00.000Z' })))?.developerMode).toEqual({ available: true, active: true, expiresAt: '2026-12-02T04:00:00.000Z' });
    expect((await fetchHealth(await answer({ available: true, active: false })))?.developerMode).toEqual({ available: true, active: false });
    expect((await fetchHealth(await answer({ available: 'yes', active: 1 })))?.developerMode).toBeUndefined();
    expect((await fetchHealth(await answer(undefined)))?.developerMode).toBeUndefined();
  });

  it('reads which permissions the daemon runs with (the digest, never paths) and ignores anything malformed', async () => {
    const answer = (permissions: unknown): Promise<number> => new Promise((resolve) => {
      const body = { ok: true, instanceId: 'i'.repeat(8), pid: 77, port: 1, version: '0.3.3', commit: 'abc1234', protocolVersion: 1, eventVersion: 1, startedAt: new Date().toISOString(), uptimeSec: 5, permissions };
      const server = createServer((_request, reply) => { reply.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body)); });
      servers.push(server);
      server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
    });
    const digest = 'c'.repeat(64);
    expect((await fetchHealth(await answer({ source: 'policy', digest, approvedAt: '2026-12-01T10:00:00.000Z', tools: { git: true }, readRoots: 2 })))?.permissions).toEqual({ source: 'approved', digest, approvedAt: '2026-12-01T10:00:00.000Z' });
    expect((await fetchHealth(await answer({ source: 'config' })))?.permissions).toEqual({ source: 'config' });
    expect((await fetchHealth(await answer({ source: 'config', error: 'the approved permissions file was changed after approval' })))?.permissions).toEqual({ source: 'config', error: 'the approved permissions file was changed after approval' });
    expect((await fetchHealth(await answer({ source: 'policy', digest: 'short' })))?.permissions).toEqual({ source: 'approved' });
    expect((await fetchHealth(await answer({ source: 'lockdown', lockdown: true, error: 'damaged' })))?.permissions).toEqual({ source: 'lockdown', lockdown: true, error: 'damaged' });
    expect((await fetchHealth(await answer({ source: 'other' })))?.permissions).toBeUndefined();
    expect((await fetchHealth(await answer(undefined)))?.permissions).toBeUndefined();
  });

  it('reads the window\u2019s version and commit from VERSION.json above the application folder', () => {
    const app = join(dir, 'install', 'app', 'resources'); mkdirSync(app, { recursive: true });
    writeFileSync(join(dir, 'install', 'VERSION.json'), JSON.stringify({ version: '0.3.1', commit: 'deadbeef' }));
    expect(readAppBuild(app, '0.0.0')).toEqual({ version: '0.3.1', commit: 'deadbeef' });
    expect(readAppBuild(join(dir, 'elsewhere'), '9.9.9')).toEqual({ version: '9.9.9', commit: 'unknown' });
  });
});

const daemon = (patch: Partial<DaemonIdentity> = {}): DaemonIdentity => ({ instanceId: 'x', pid: 1, port: 4405, version: '0.3.1', commit: 'abc1234', startedAt: '2026-12-01T10:00:00.000Z', uptimeSec: 1, eventVersion: 1, protocolVersion: 1, ...patch });
const base = { app: { version: '0.3.1', commit: 'abc1234def' }, source: 'instance' as const, eventVersion: 1, configDiffers: false };

describe('diagnose', () => {
  it('is clean for a matching window and daemon (a short commit matches its full form)', () => { expect(diagnose({ ...base, health: daemon() })).toEqual([]); });
  it('reports a version mismatch, then a commit mismatch only when the versions are equal', () => {
    expect(diagnose({ ...base, health: daemon({ version: '0.3.0' }) })).toEqual(['version-mismatch']);
    expect(diagnose({ ...base, health: daemon({ commit: 'fffffff' }) })).toEqual(['commit-mismatch']);
  });
  it('does not call an unknown commit a mismatch', () => { expect(diagnose({ ...base, app: { version: '0.3.1', commit: 'unknown' }, health: daemon() })).toEqual([]); });
  it('reports a different event protocol, a configuration that names another daemon, and silence', () => {
    expect(diagnose({ ...base, health: daemon({ eventVersion: 2 }) })).toEqual(['event-protocol']);
    expect(diagnose({ ...base, configDiffers: true, health: daemon() })).toEqual(['config-differs']);
    expect(diagnose({ ...base })).toEqual(['instance-unreachable']);
    expect(diagnose({ ...base, source: 'config' })).toEqual(['no-instance']);
  });
});

describe('DaemonLink diagnostics', () => {
  it('asks the connected daemon who it is and publishes the identity next to the window\u2019s own build', async () => {
    const identity = { ok: true, instanceId: 'b'.repeat(8), pid: 4242, port: 0, version: '0.3.1', commit: 'abc1234', protocolVersion: 1, eventVersion: 1, startedAt: new Date().toISOString(), uptimeSec: 12 };
    const server = createServer((request, reply) => {
      if (request.url === '/health') { reply.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...identity, port: (server.address() as AddressInfo).port })); return; }
      reply.writeHead(404).end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const link = new DaemonLink(
      { configPath: 'c', stateDir: dir, port, source: 'instance' },
      { app: { version: '0.3.0', commit: 'abc1234' }, reconnectMs: [20], relayPollMs: 60_000, healthPollMs: 60_000 },
    );
    try {
      link.start();
      const end = Date.now() + 4_000;
      while (!link.state.diagnostics?.daemon) { if (Date.now() > end) throw new Error('no diagnostics'); await new Promise((resolve) => setTimeout(resolve, 15)); }
      const diagnostics = link.state.diagnostics!;
      expect(diagnostics.daemon?.pid).toBe(4242);
      expect(diagnostics.daemon?.port).toBe(port);
      expect(diagnostics.app.version).toBe('0.3.0');
      expect(diagnostics.issues).toContain('version-mismatch');
    } finally { link.stop(); }
  });

  it('refreshIdentity re-reads /health at once, so a Developer Mode switch-off shows without waiting for the next poll', async () => {
    let developerMode: { available: boolean; active: boolean } = { available: true, active: true };
    const server = createServer((request, reply) => {
      if (request.url === '/health') { reply.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, instanceId: 'c'.repeat(8), pid: 9, port: (server.address() as AddressInfo).port, version: '0.3.1', commit: 'abc1234', protocolVersion: 1, eventVersion: 1, startedAt: new Date().toISOString(), uptimeSec: 1, developerMode })); return; }
      reply.writeHead(404).end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const link = new DaemonLink({ configPath: 'c', stateDir: dir, port, source: 'instance' }, { app: { version: '0.3.1', commit: 'abc1234' }, reconnectMs: [20], relayPollMs: 60_000, healthPollMs: 600_000 });
    try {
      link.start();
      const end = Date.now() + 4_000;
      while (!link.state.diagnostics?.daemon) { if (Date.now() > end) throw new Error('no diagnostics'); await new Promise((resolve) => setTimeout(resolve, 15)); }
      expect(link.state.diagnostics.daemon.developerMode?.active).toBe(true);
      developerMode = { available: true, active: false };
      await link.refreshIdentity();
      expect(link.state.diagnostics?.daemon?.developerMode?.active).toBe(false);
    } finally { link.stop(); }
  });

  it('follows the daemon to a new port after a restart (resolve is asked before every connect)', async () => {
    const connections: number[] = [];
    const first = createServer((_request, reply) => { connections.push(1); reply.writeHead(500).end(); });
    const second = createServer((_request, reply) => { connections.push(2); reply.writeHead(500).end(); });
    servers.push(first, second);
    await new Promise<void>((resolve) => first.listen(0, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => second.listen(0, '127.0.0.1', resolve));
    const portOne = (first.address() as AddressInfo).port; const portTwo = (second.address() as AddressInfo).port;
    writeFileSync(join(dir, 'ui-events.token'), 'e'.repeat(64));
    let current = portOne;
    const link = new DaemonLink({ configPath: 'c', stateDir: dir, port: portOne, source: 'instance' }, {
      reconnectMs: [20], relayPollMs: 60_000,
      resolve: () => ({ configPath: 'c', stateDir: dir, port: current, source: 'instance' }),
    });
    try {
      link.start();
      while (!connections.includes(1)) await new Promise((resolve) => setTimeout(resolve, 15));
      current = portTwo;
      const end = Date.now() + 4_000;
      while (!connections.includes(2)) { if (Date.now() > end) throw new Error('did not follow the new port'); await new Promise((resolve) => setTimeout(resolve, 15)); }
      expect(link.state.port).toBe(portTwo);
    } finally { link.stop(); }
  });
});
