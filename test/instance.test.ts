import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { Daemon } from '../src/daemon.js';
import { buildInfo } from '../src/build-info.js';
import { AGENT_EVENT_VERSION } from '../src/events.js';
import {
  acquireInstance, DaemonAlreadyRunning, INSTANCE_FILE, newInstanceRecord, readInstance, readLiveInstance, STARTING_GRACE_MS, type InstanceRecord,
} from '../src/instance.js';
import type { Config } from '../src/types.js';

function tempDir(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'nas-instance-test-'));
  return { dir, cleanup: () => { const target = resolve(dir); if (target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith('nas-instance-test-')) rmSync(target, { recursive: true, force: true }); } };
}

const parts = { version: '9.9.9', commit: 'abcdef1', eventVersion: AGENT_EVENT_VERSION, configPath: 'C:\\x\\config.json', stateDir: 'C:\\x\\state' };

/** A live process that is not this one, standing in for "the daemon that is already running". */
function sleeper(): ChildProcess { return spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' }); }
async function exited(child: ChildProcess): Promise<void> { if (child.exitCode === null) { const done = new Promise<void>((r) => child.once('exit', () => r())); child.kill(); await done; } }

function otherRecord(pid: number, startedAt: string, port: number | null = 4405): InstanceRecord {
  return { ...newInstanceRecord(parts), pid, port, startedAt };
}

test('the first start takes the instance, publishes its port and removes the record on release', async () => {
  const { dir, cleanup } = tempDir();
  try {
    const handle = await acquireInstance(dir, newInstanceRecord(parts));
    assert.equal(readInstance(dir)?.instanceId, handle.record.instanceId);
    assert.equal(readInstance(dir)?.port, null);
    handle.setPort(4405);
    assert.equal(readInstance(dir)?.port, 4405);
    assert.equal(readLiveInstance(dir)?.pid, process.pid);
    handle.release();
    assert.equal(existsSync(join(dir, INSTANCE_FILE)), false);
  } finally { cleanup(); }
});

test('a second start is refused while a daemon that is still starting holds the instance', async () => {
  const { dir, cleanup } = tempDir();
  const holder = sleeper();
  try {
    writeFileSync(join(dir, INSTANCE_FILE), JSON.stringify(otherRecord(holder.pid!, new Date().toISOString(), null)));
    await assert.rejects(() => acquireInstance(dir, newInstanceRecord(parts)), (error: unknown) => error instanceof DaemonAlreadyRunning && error.reason === 'still starting');
  } finally { await exited(holder); cleanup(); }
});

test('a second start is refused while the running daemon answers as that instance, and takes over when it does not', async () => {
  const { dir, cleanup } = tempDir();
  const holder = sleeper();
  try {
    const old = new Date(Date.now() - STARTING_GRACE_MS - 5_000).toISOString();
    const existing = otherRecord(holder.pid!, old);
    writeFileSync(join(dir, INSTANCE_FILE), JSON.stringify(existing));
    await assert.rejects(() => acquireInstance(dir, newInstanceRecord(parts), async (r) => r.instanceId === existing.instanceId),
      (error: unknown) => error instanceof DaemonAlreadyRunning && error.reason === 'answering' && error.existing.port === 4405);
    assert.equal(readInstance(dir)?.instanceId, existing.instanceId, 'a refused start leaves the record of the running daemon untouched');
    // Alive pid, past the grace, nothing answers as that instance (a reused pid): stale, taken over, the other process is not touched.
    const mine = await acquireInstance(dir, newInstanceRecord(parts), async () => false);
    assert.notEqual(mine.record.instanceId, existing.instanceId);
    assert.equal(readInstance(dir)?.instanceId, mine.record.instanceId);
    assert.equal(holder.exitCode, null);
    mine.release();
  } finally { await exited(holder); cleanup(); }
});

test('a record of a dead process is stale and is taken over', async () => {
  const { dir, cleanup } = tempDir();
  try {
    const dead = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await new Promise<void>((r) => dead.once('exit', () => r()));
    writeFileSync(join(dir, INSTANCE_FILE), JSON.stringify(otherRecord(dead.pid!, new Date().toISOString())));
    const handle = await acquireInstance(dir, newInstanceRecord(parts));
    assert.equal(readInstance(dir)?.pid, process.pid);
    handle.release();
  } finally { cleanup(); }
});

test('release never removes the record of another instance', async () => {
  const { dir, cleanup } = tempDir();
  const holder = sleeper();
  try {
    const handle = await acquireInstance(dir, newInstanceRecord(parts));
    const other = otherRecord(holder.pid!, new Date().toISOString());
    writeFileSync(join(dir, INSTANCE_FILE), JSON.stringify(other));
    handle.release();
    assert.equal(readInstance(dir)?.instanceId, other.instanceId);
  } finally { await exited(holder); cleanup(); }
});

test('four daemons started at the same moment: exactly one holds the instance, three are refused', async () => {
  const { dir, cleanup } = tempDir();
  try {
    const module = new URL('../src/instance.js', import.meta.url).href;
    const script = `
      const m = await import(${JSON.stringify(module)});
      const record = m.newInstanceRecord(${JSON.stringify(parts)});
      try { const handle = await m.acquireInstance(${JSON.stringify(dir)}, record); console.log('HELD'); await new Promise((r) => setTimeout(r, 2500)); handle.release(); }
      catch (error) { console.log(error instanceof m.DaemonAlreadyRunning ? 'REFUSED' : 'ERROR ' + error); }`;
    const runs = Array.from({ length: 4 }, () => new Promise<string>((done) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
      let out = '';
      child.stdout!.on('data', (chunk: Buffer) => { out += chunk.toString(); });
      child.once('exit', () => done(out.trim()));
    }));
    const results = await Promise.all(runs);
    assert.equal(results.filter((r) => r === 'HELD').length, 1, results.join(','));
    assert.equal(results.filter((r) => r === 'REFUSED').length, 3, results.join(','));
    assert.equal(existsSync(join(dir, INSTANCE_FILE)), false, 'the holder released on exit');
  } finally { cleanup(); }
});

async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address() as { port: number }; server.close(() => resolvePort(port)); });
  });
}

test('a running daemon answers GET /health with its identity, and the same identity names it in the event stream', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nas-instance-test-'));
  const dir = join(root, 'instance');
  try {
    const port = await freePort();
    const config: Config = { stateDir: join(root, 'state'), readRoots: [], writeRoots: [], pollMs: 50, mcpServers: [], mcpHttpPort: port };
    const build = buildInfo();
    const handle = await acquireInstance(dir, newInstanceRecord({ version: build.version, commit: build.commit, eventVersion: AGENT_EVENT_VERSION, configPath: 'x', stateDir: config.stateDir }));
    const daemon = new Daemon(config, { handleSignals: false, relay: false, instance: handle });
    const running = daemon.run();
    const deadline = Date.now() + 8_000;
    while (readInstance(dir)?.port !== port) { if (Date.now() > deadline) throw new Error('port was not published'); await new Promise((r) => setTimeout(r, 25)); }
    const reply = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(reply.status, 200);
    const body = await reply.json() as Record<string, unknown>;
    assert.equal(body.instanceId, handle.record.instanceId);
    assert.equal(body.pid, process.pid);
    assert.equal(body.port, port);
    assert.equal(body.version, build.version);
    assert.equal(body.eventVersion, AGENT_EVENT_VERSION);
    assert.equal(JSON.stringify(body).includes(config.stateDir), false, 'no path in /health');
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`, { method: 'POST' })).status, 405);
    // The event stream names the same instance.
    const token = readFileSync(join(config.stateDir, 'ui-events.token'), 'utf8').trim();
    const abort = new AbortController();
    const stream = await fetch(`http://127.0.0.1:${port}/events`, { headers: { authorization: `Bearer ${token}` }, signal: abort.signal });
    const reader = stream.body!.getReader();
    const { value } = await reader.read();
    abort.abort();
    const hello = new TextDecoder().decode(value);
    assert.match(hello, /event: hello/);
    assert.ok(hello.includes(handle.record.instanceId));
    daemon.stop();
    await running;
    handle.release();
    assert.equal(readInstance(dir), undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
