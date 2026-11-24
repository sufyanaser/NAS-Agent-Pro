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
    const relay = await listen((request, reply) => { reply.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ deviceConnected: request.url === '/health' })); });
    const daemon = await listen((_request, reply) => { sse(reply); send(reply, 'hello', { version: 1, at: new Date().toISOString(), halted: false, tasks: {} }); });
    const link = makeLink(daemon, { remote: { relayUrl: `http://127.0.0.1:${relay}` } });
    link.start();
    await waitFor(() => link.state.relay === 'connected');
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
