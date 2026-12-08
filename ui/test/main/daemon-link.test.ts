// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DaemonState } from '../../shared/contracts';
import { DaemonLink, loadConnection } from '../../electron/daemon-link';

const EVENTS_TOKEN = 'e'.repeat(64);
const LOCAL_TOKEN = 'a'.repeat(64);

let dir: string;
let servers: Server[] = [];
let links: DaemonLink[] = [];

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'nas-ui-')); });
afterEach(async () => {
  for (const link of links) link.stop();
  for (const server of servers) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
  servers = []; links = [];
  rmSync(dir, { recursive: true, force: true });
});

async function listen(handler: (request: IncomingMessage, reply: ServerResponse) => void): Promise<number> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

const waitFor = async (check: () => boolean, ms = 4_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error('timed out waiting for the link'); await new Promise((resolve) => setTimeout(resolve, 15)); }
};

function makeLink(port: number, extra: Record<string, unknown> = {}, tokens = true): DaemonLink {
  if (tokens) { writeFileSync(join(dir, 'ui-events.token'), EVENTS_TOKEN); writeFileSync(join(dir, 'mcp-local.token'), LOCAL_TOKEN); }
  const config = join(dir, 'config.json');
  writeFileSync(config, JSON.stringify({ stateDir: dir, mcpHttpPort: port, ...extra }));
  const link = new DaemonLink(loadConnection(config), { reconnectMs: [20], relayPollMs: 60_000 });
  links.push(link);
  return link;
}

const sse = (reply: ServerResponse): void => { reply.writeHead(200, { 'content-type': 'text/event-stream' }); };
const send = (reply: ServerResponse, name: string, data: unknown): void => { reply.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`); };

describe('DaemonLink', () => {
  it('goes online on hello, then follows validated events and ignores malformed ones', async () => {
    let seenAuth = '';
    const port = await listen((request, reply) => {
      if (request.url !== '/events') { reply.writeHead(404).end(); return; }
      seenAuth = request.headers.authorization ?? '';
      sse(reply);
      send(reply, 'hello', { version: 1, at: new Date().toISOString(), halted: false, tasks: { succeeded: 4 } });
      send(reply, 'agent', { type: 'task.started', at: new Date().toISOString(), id: 'job-1', kind: 'verify_file', origin: 'local', attempt: 1 });
      send(reply, 'agent', { type: 'task.started', at: 'not a date', id: 'bad', kind: 'verify_file', origin: 'local', attempt: 1 });
      send(reply, 'agent', { type: 'unknown.type', at: new Date().toISOString() });
      send(reply, 'agent', { type: 'halt.changed', at: new Date().toISOString(), halted: true });
    });
    const link = makeLink(port);
    link.start();
    await waitFor(() => link.state.halted === true);
    expect(seenAuth).toBe(`Bearer ${EVENTS_TOKEN}`);
    expect(link.state.link).toBe('online');
    expect(link.state.counts).toEqual({ succeeded: 4 });
    expect(link.feed.map((entry) => entry.event.type)).toEqual(['task.started', 'halt.changed']);
  });

  it('reports unauthorized when the daemon answers 401', async () => {
    const port = await listen((_request, reply) => { reply.writeHead(401).end(); });
    const link = makeLink(port);
    link.start();
    await waitFor(() => link.state.link === 'unauthorized');
    expect(link.state.detail).toMatch(/refused/);
  });

  it('reports unauthorized with a plain reason when the event token file is missing', async () => {
    const port = await listen((_request, reply) => { reply.writeHead(200).end(); });
    const link = makeLink(port, {}, false);
    link.start();
    await waitFor(() => link.state.link === 'unauthorized');
    expect(link.state.detail).toMatch(/ui-events\.token/);
  });

  it('goes offline when the stream drops and reconnects by itself', async () => {
    let connections = 0;
    const port = await listen((request, reply) => {
      if (request.url !== '/events') { reply.writeHead(404).end(); return; }
      connections += 1;
      sse(reply);
      send(reply, 'hello', { version: 1, at: new Date().toISOString(), halted: false, tasks: {} });
      if (connections === 1) setTimeout(() => reply.destroy(), 40);
    });
    const link = makeLink(port);
    const states: string[] = [];
    link.on('state', (state: DaemonState) => states.push(state.link));
    link.start();
    await waitFor(() => connections >= 2 && link.state.link === 'online');
    expect(states).toContain('offline');
    expect(states.indexOf('offline')).toBeLessThan(states.lastIndexOf('online'));
  });

  it('refuses a daemon that speaks another event version', async () => {
    const port = await listen((_request, reply) => { sse(reply); send(reply, 'hello', { version: 2, at: new Date().toISOString(), halted: false, tasks: {} }); });
    const link = makeLink(port);
    link.start();
    await waitFor(() => link.state.link === 'unauthorized');
    expect(link.state.detail).toMatch(/version 2/);
  });

  it('reads counts and capabilities from the daemon after task events, never by counting events itself', async () => {
    let calls = 0;
    const port = await listen((request, reply) => {
      if (request.url === '/events') {
        sse(reply);
        send(reply, 'hello', { version: 1, at: new Date().toISOString(), halted: false, tasks: { succeeded: 1 } });
        setTimeout(() => send(reply, 'agent', { type: 'task.finished', at: new Date().toISOString(), id: 'j', kind: 'copy_file', status: 'succeeded' }), 60);
        return;
      }
      if (request.url === '/mcp') {
        calls += 1;
        expect(request.headers.authorization).toBe(`Bearer ${LOCAL_TOKEN}`);
        const body = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ name: 'nas-agent', version: '9.9.9', taskKinds: ['verify_file'], engines: ['codex'], commands: [], hubServers: ['dc'],
          computerUse: ['notepad.exe'], interactive: { features: ['browser'] }, limits: { attemptsPerTask: 5 }, halted: false, tasks: { succeeded: calls > 1 ? 2 : 1 } }) }] } });
        reply.writeHead(200, { 'content-type': 'application/json' }).end(body);
        return;
      }
      reply.writeHead(404).end();
    });
    const link = makeLink(port);
    link.start();
    await waitFor(() => link.state.counts.succeeded === 2);
    expect(link.state.capabilities).toMatchObject({ name: 'nas-agent', version: '9.9.9', hubServers: ['dc'], computerUse: ['notepad.exe'], interactiveFeatures: ['browser'] });
  });

  it('shows the relay as connected or disconnected from its public health endpoint', async () => {
    // The owner's own copy: a device token from before key pairs existed, and no id file.
    writeFileSync(join(dir, 'remote-device.token'), 'a'.repeat(64));
    const relay = await listen((request, reply) => { reply.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ deviceConnected: request.url === '/health' })); });
    const daemon = await listen((_request, reply) => { sse(reply); send(reply, 'hello', { version: 1, at: new Date().toISOString(), halted: false, tasks: {} }); });
    const link = makeLink(daemon, { remote: { relayUrl: `http://127.0.0.1:${relay}` } });
    link.start();
    await waitFor(() => link.state.relay === 'connected');
  });

  it('asks the relay about this install\'s own device when it has a device id (an installed copy)', async () => {
    const id = 'c'.repeat(32);
    writeFileSync(join(dir, 'remote-device.id'), id);
    writeFileSync(join(dir, 'remote-device.token'), 'b'.repeat(64));
    const relay = await listen((request, reply) => { reply.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ deviceConnected: request.url === `/health?d=${id}` })); });
    const daemon = await listen((_request, reply) => { sse(reply); send(reply, 'hello', { version: 1, at: new Date().toISOString(), halted: false, tasks: {} }); });
    const link = makeLink(daemon, { remote: { relayUrl: `http://127.0.0.1:${relay}` } });
    link.start();
    await waitFor(() => link.state.relay === 'connected');
  });

  it('an install with its own key pair does not contact the relay at all while the owner has not linked it', async () => {
    const id = 'd'.repeat(32);
    writeFileSync(join(dir, 'device-identity.json'), JSON.stringify({ version: 1, deviceId: id, publicKey: 'x', protectedPrivateKey: 'synthetic', protection: 'test', createdAt: '2026-12-08T10:00:00.000Z' }));
    const asked: string[] = [];
    const relay = await listen((request, reply) => { asked.push(String(request.url)); reply.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ deviceConnected: true })); });
    const daemon = await listen((_request, reply) => { sse(reply); send(reply, 'hello', { version: 1, at: new Date().toISOString(), halted: false, tasks: {} }); });
    const link = makeLink(daemon, { remote: { relayUrl: `http://127.0.0.1:${relay}` } });
    link.start();
    await waitFor(() => link.state.link === 'online');
    await new Promise((done) => setTimeout(done, 150));
    expect(asked).toEqual([]);
    expect(link.state.relay).toBe('unknown');
    link.stop();

    // Once the owner turns the link on, the relay is asked about this device and no other.
    writeFileSync(join(dir, 'remote-link.json'), JSON.stringify({ enabled: true }));
    const linked = makeLink(daemon, { remote: { relayUrl: `http://127.0.0.1:${relay}` } });
    linked.start();
    await waitFor(() => linked.state.relay === 'connected');
    expect(asked).toEqual([`/health?d=${id}`]);
  });

  it('a fresh install with no identity yet and no token does not contact the relay either', async () => {
    const asked: string[] = [];
    const relay = await listen((request, reply) => { asked.push(String(request.url)); reply.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ deviceConnected: true })); });
    const daemon = await listen((_request, reply) => { sse(reply); send(reply, 'hello', { version: 1, at: new Date().toISOString(), halted: false, tasks: {} }); });
    const link = makeLink(daemon, { remote: { relayUrl: `http://127.0.0.1:${relay}` } });
    link.start();
    await waitFor(() => link.state.link === 'online');
    await new Promise((done) => setTimeout(done, 150));
    expect(asked).toEqual([]);
  });
});

describe('DaemonLink.callTool', () => {
  const answer = (reply: ServerResponse, text: string, isError = false): void => {
    reply.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { isError, content: [{ type: 'text', text }] } }));
  };

  it('sends the tool name, the arguments and the local token, and returns the parsed answer', async () => {
    let seen: { auth?: string; body?: { params?: { name?: string; arguments?: unknown } } } = {};
    const port = await listen((request, reply) => {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => { seen = { auth: request.headers.authorization, body: JSON.parse(body) }; answer(reply, JSON.stringify([{ ok: 1 }])); });
    });
    const link = makeLink(port);
    expect(await link.callTool('list_tasks', { limit: 3 })).toEqual([{ ok: 1 }]);
    expect(seen.auth).toBe(`Bearer ${LOCAL_TOKEN}`);
    expect(seen.body?.params).toEqual({ name: 'list_tasks', arguments: { limit: 3 } });
  });

  it('throws the message of the daemon itself when the tool reports an error', async () => {
    const port = await listen((_request, reply) => answer(reply, 'Unknown work item', true));
    await expect(makeLink(port).callTool('work_resume', {})).rejects.toThrow('Unknown work item');
  });

  it('explains a refused token, a missing token and non-JSON answers', async () => {
    const refusing = await listen((_request, reply) => { reply.writeHead(401).end(); });
    await expect(makeLink(refusing).callTool('x', {})).rejects.toThrow(/refused the local access token/);
    const plain = await listen((_request, reply) => answer(reply, 'not json at all'));
    await expect(makeLink(plain).callTool('x', {})).rejects.toThrow(/not JSON/);
    const port = await listen((_request, reply) => { reply.writeHead(200).end(); });
    const link = makeLink(port);
    rmSync(join(dir, 'mcp-local.token'));
    await expect(link.callTool('x', {})).rejects.toThrow(/mcp-local.token/);
  });
});

describe('loadConnection', () => {
  it('explains a missing configuration file and a missing event port', () => {
    expect(() => loadConnection(join(dir, 'missing.json'))).toThrow(/NAS_AGENT_CONFIG/);
    const config = join(dir, 'config.json');
    writeFileSync(config, JSON.stringify({ stateDir: dir }));
    expect(() => loadConnection(config)).toThrow(/mcpHttpPort/);
  });

  it('starts as unconfigured when the connection could not be loaded, and never connects', () => {
    const link = new DaemonLink({ error: 'No config', configPath: 'x' });
    link.start();
    expect(link.state).toMatchObject({ link: 'unconfigured', detail: 'No config' });
  });
});
