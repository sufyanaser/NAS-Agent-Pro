import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { Ledger } from './ledger.js';
import { ExecutionPolicy } from './policy.js';
import type { Config } from './types.js';
import { createNasMcpServer } from './mcp-server.js';
import type { McpHub } from './mcp-hub.js';
import { AGENT_EVENT_VERSION, sessionFeed, type AgentEvents } from './events.js';
import type { Workbench } from './workbench.js';
import type { InstanceRecord } from './instance.js';
import { developerModeStatus } from './developer-mode.js';

function localToken(stateDir: string, file = 'mcp-local.token'): string {
  const path = join(stateDir, file);
  if (!existsSync(path)) {
    try { writeFileSync(path, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  const token = readFileSync(path, 'utf8').trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid local MCP token file');
  return token;
}

export const UI_EVENTS_TOKEN_FILE = 'ui-events.token';

/** Local desktop control as it runs: allowed apps in the live policy, whether it runs with a current policy, whether a restart is due. */
export function desktopState(live: Config, workbench?: Workbench): { apps: number; running: boolean; restartRequired: boolean } {
  const apps = live.computerUse?.enabled === true ? live.computerUse.allowedApps.length : 0;
  const current = workbench?.desktopPolicyCurrent?.() !== false;
  const running = Boolean(workbench?.computer) && current;
  return { apps, running, restartRequired: !current || (apps > 0 && !running) };
}

export interface LocalMcpHttpOptions {
  onerror?: (error: Error) => void;
  /** Who this daemon is (src/instance.ts). With it GET /health answers and the event stream's hello names the instance. */
  identity?: () => InstanceRecord | undefined;
  /** Live configuration accessor so /health and /mcp always see hot-reloaded permissions. */
  getConfig?: () => Config;
}

export async function startLocalMcpHttp(
  config: Config,
  ledger: Ledger,
  policy: ExecutionPolicy,
  hub?: McpHub,
  events?: AgentEvents,
  workbench?: Workbench,
  options: LocalMcpHttpOptions = {},
): Promise<Server> {
  if (config.mcpHttpPort === undefined) throw new Error('mcpHttpPort is not configured');
  const token = Buffer.from(localToken(config.stateDir));
  const uiToken = events ? Buffer.from(localToken(config.stateDir, UI_EVENTS_TOKEN_FILE)) : undefined;
  const currentConfig = (): Config => options.getConfig?.() ?? config;
  const handler = createMcpHandler(() => {
    const live = currentConfig();
    return createNasMcpServer(ledger, policy, { config: live, getConfig: currentConfig, hub, workbench });
  }, {
    onerror: (error) => { options.onerror?.(error); },
  });
  const nodeHandler = toNodeHandler(handler);
  const sseStreams = new Set<() => void>();
  let port = config.mcpHttpPort;
  const server = createServer((request, reply) => {
    const host = request.headers.host;
    const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
    if (!host || !allowedHosts.has(host.toLowerCase())) { reply.writeHead(403).end(); return; }
    const origin = request.headers.origin;
    if (origin && ![`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(origin)) {
      reply.writeHead(403).end(); return;
    }
    let pathname: string;
    try { pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname; }
    catch { reply.writeHead(400).end(); return; }
    const authorization = request.headers.authorization;
    const supplied = authorization?.startsWith('Bearer ') ? Buffer.from(authorization.slice(7)) : Buffer.alloc(0);
    if (pathname === '/health' && options.identity) {
      // Identity only, no credential and no path: another start of the daemon, the launcher and the window ask who answers on this port.
      if (request.method !== 'GET') { reply.writeHead(405, { allow: 'GET' }).end(); return; }
      const identity = options.identity();
      if (!identity) { reply.writeHead(503).end(); return; }
      const { instanceId, pid, version, commit, protocolVersion, eventVersion, startedAt } = identity;
      const live = currentConfig();
      // Developer Mode is reported as a state only (no folder names): the window's footer shows it and offers the switch-off.
      const { available, active, expiresAt } = developerModeStatus(live);
      // Permissions in force, as states and counts only (no folder names, no secret): which source applies, the digest of the approved
      // policy, which tools are on. Live hot-reload updates this immediately.
      const interactive = live.remote?.interactive;
      const tools = { sessions: interactive?.sessions === true, memory: interactive?.memory === true, git: interactive?.git === true, browser: interactive?.browser === true,
        computer: interactive?.computer === true, bridge: interactive?.bridge === true, shell: live.shell?.enabled === true && (interactive as { shell?: boolean } | undefined)?.shell === true };
      const { source, digest, approvedAt, error, lockdown } = live.permissions ?? { source: 'config' as const };
      const permissions = { source, ...(digest ? { digest } : {}), ...(approvedAt ? { approvedAt } : {}), ...(error ? { error } : {}), ...(lockdown ? { lockdown: true } : {}), tools,
        readRoots: live.readRoots.length, writeRoots: live.writeRoots.length, remoteReadRoots: live.remote?.readRoots.length ?? 0, remoteWriteRoots: live.remote?.writeRoots.length ?? 0,
        // Local desktop control as it runs (tools.computer above is the remote switch only): how many apps the policy allows, whether
        // the desktop facade runs with a current policy, and whether an approved change waits for a local restart.
        desktop: desktopState(live, workbench) };
      reply.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        .end(JSON.stringify({ ok: true, instanceId, pid, port, version, commit, protocolVersion, eventVersion, startedAt, uptimeSec: Math.round((Date.now() - Date.parse(startedAt)) / 1000), halted: ledger.halted(), tasks: ledger.counts(), developerMode: { available, active, ...(expiresAt ? { expiresAt } : {}) }, permissions }));
      return;
    }
    if (pathname === '/events' && events && uiToken) {
      // Read-only feed for the desktop UI. It has its own token, so a UI never holds the credential that can submit tasks.
      if (request.method !== 'GET') { reply.writeHead(405, { allow: 'GET' }).end(); return; }
      if (supplied.length !== uiToken.length || !timingSafeEqual(supplied, uiToken)) { reply.writeHead(401).end(); return; }
      reply.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      const send = (name: string, data: unknown): void => { reply.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`); };
      const identity = options.identity?.();
      send('hello', { version: AGENT_EVENT_VERSION, at: new Date().toISOString(), halted: ledger.halted(), tasks: ledger.counts(),
        ...(identity ? { instance: { instanceId: identity.instanceId, pid: identity.pid, port, version: identity.version, commit: identity.commit, startedAt: identity.startedAt, protocolVersion: identity.protocolVersion } } : {}) });
      const unsubscribe = events.subscribe((event) => send('agent', event));
      const unsubscribeRuns = sessionFeed.subscribe((event) => send('agent', event));
      const beat = setInterval(() => reply.write(': keep-alive\n\n'), 20_000);
      beat.unref();
      const closeStream = (): void => {
        if (!sseStreams.delete(closeStream)) return;
        clearInterval(beat);
        unsubscribe();
        unsubscribeRuns();
        try { if (!reply.writableEnded) reply.end(); } catch { /* ignore */ }
      };
      sseStreams.add(closeStream);
      request.on('close', closeStream);
      return;
    }
    if (pathname !== '/mcp') { reply.writeHead(404).end(); return; }
    if (supplied.length !== token.length || !timingSafeEqual(supplied, token)) { reply.writeHead(401).end(); return; }
    void Promise.resolve(nodeHandler(request, reply)).catch(() => {
      if (!reply.headersSent) reply.writeHead(500);
      reply.end();
    });
  });

  const rawClose = server.close.bind(server);
  let shuttingDown = false;
  server.close = ((cb?: (err?: Error) => void) => {
    if (!shuttingDown) {
      shuttingDown = true;
      for (const closeStream of [...sseStreams]) closeStream();
      void handler.close().catch(() => undefined).finally(() => {
        server.closeIdleConnections?.();
      });
    }
    return rawClose(cb);
  }) as Server['close'];

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.mcpHttpPort, '127.0.0.1', resolve);
    });
    port = (server.address() as AddressInfo).port;
    return server;
  } catch (error) { await handler.close(); throw error; }
}
