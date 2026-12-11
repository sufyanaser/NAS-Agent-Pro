import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  appendFeed, type DaemonState, EVENT_VERSION, type FeedEntry, parseAgentEvent, parseCapabilities, parseHello,
} from '../shared/contracts.js';
import { diagnose, type DaemonIdentity } from '../shared/diagnostics.js';
import { fetchHealth, instanceDir, readLiveInstance } from './instance.js';
import { SseParser } from './sse.js';

export const EVENTS_TOKEN_FILE = 'ui-events.token';
export const LOCAL_TOKEN_FILE = 'mcp-local.token';
const FEED_LIMIT = 500;
const SILENCE_MS = 45_000; // the daemon sends a keep-alive comment every 20 s
const RECONNECT_MS = [1_000, 2_000, 4_000, 8_000, 15_000];

export interface DaemonConnection {
  configPath: string; stateDir: string; port: number; relayUrl?: string;
  /** instance: the port and state folder came from the running daemon's own record; config: from the configuration file. */
  source?: 'instance' | 'config';
  /** Set when this window's configuration names another port or state folder than the daemon that is running. */
  configured?: { port: number; stateDir: string };
}

const sameFolder = (a: string, b: string): boolean => resolve(a).toLowerCase() === resolve(b).toLowerCase();

/**
 * THE daemon is the one that holds the per-user instance record (src/instance.ts in the daemon package). When one runs, the window follows it,
 * whatever its own configuration file says, and reports the difference; without one it falls back to the configuration (an older daemon, or none yet).
 * The record is believed only after the daemon on that port answers /health with the same instance id (checked by the diagnostics poll).
 */
export function resolveConnection(configPath: string, dir: string = instanceDir()): DaemonConnection | { error: string; configPath?: string } {
  const live = readLiveInstance(dir);
  let configured: DaemonConnection | undefined;
  let configError: string | undefined;
  try { configured = loadConnection(configPath); } catch (error) { configError = error instanceof Error ? error.message : String(error); }
  if (live && live.port !== null) {
    const differs = configured !== undefined && (configured.port !== live.port || !sameFolder(configured.stateDir, live.stateDir));
    return {
      configPath: live.configPath || configPath, stateDir: live.stateDir, port: live.port, relayUrl: configured?.relayUrl, source: 'instance',
      ...(differs && configured ? { configured: { port: configured.port, stateDir: configured.stateDir } } : {}),
    };
  }
  if (configured) return { ...configured, source: 'config' };
  return { error: configError ?? 'The daemon configuration could not be read.', configPath };
}

/** Reads only the three settings the UI needs from the daemon's private config. Secrets are not in that file; tokens are separate files. */
export function loadConnection(configPath: string): DaemonConnection {
  if (!existsSync(configPath)) throw new Error(`The daemon configuration was not found at ${configPath}. Set NAS_AGENT_CONFIG to its path.`);
  const raw = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>;
  const stateDir = typeof raw.stateDir === 'string' ? (isAbsolute(raw.stateDir) ? raw.stateDir : resolve(dirname(configPath), raw.stateDir)) : '';
  const port = raw.mcpHttpPort;
  if (!stateDir) throw new Error('The daemon configuration has no stateDir.');
  if (typeof port !== 'number' || !Number.isInteger(port)) throw new Error('The daemon configuration has no mcpHttpPort, so there is no local event feed to follow.');
  const remote = raw.remote !== null && typeof raw.remote === 'object' ? (raw.remote as Record<string, unknown>) : {};
  return { configPath, stateDir, port, relayUrl: typeof remote.relayUrl === 'string' ? remote.relayUrl : undefined };
}

export function readToken(stateDir: string, file: string): string | undefined {
  const path = join(stateDir, file);
  if (!existsSync(path)) return undefined;
  const token = readFileSync(path, 'utf8').trim();
  return /^[a-f0-9]{64}$/.test(token) ? token : undefined;
}

export interface LinkOptions {
  fetchImpl?: typeof fetch; relayPollMs?: number; silenceMs?: number; reconnectMs?: number[];
  /** This window's own build (VERSION.json / package metadata). With it the link asks the daemon who it is and fills state.diagnostics. */
  app?: { version: string; commit: string };
  healthPollMs?: number;
  /** Called before every (re)connect: after a restart or an upgrade the daemon may have a new port, and the window follows it without being reopened. */
  resolve?: () => DaemonConnection | { error: string; configPath?: string };
}

/**
 * Follows the daemon from outside: the read-only event feed with its own token, plus get_capabilities through the local MCP endpoint for
 * counts and capability flags. Holds no daemon state of its own beyond what it last heard. The daemon runs fine without it.
 */
export class DaemonLink extends EventEmitter {
  state: DaemonState = { link: 'connecting', counts: {}, relay: 'unknown' };
  feed: FeedEntry[] = [];
  private seq = 0;
  private abort?: AbortController;
  private stopped = true;
  private attempt = 0;
  private timer?: NodeJS.Timeout;
  private relayTimer?: NodeJS.Timeout;
  private refreshTimer?: NodeJS.Timeout;
  private healthTimer?: NodeJS.Timeout;
  private readonly fetcher: typeof fetch;
  private readonly silenceMs: number;
  private readonly backoff: number[];
  private connection: DaemonConnection | { error: string; configPath?: string };

  constructor(connection: DaemonConnection | { error: string; configPath?: string }, private readonly options: LinkOptions = {}) {
    super();
    this.connection = connection;
    this.fetcher = options.fetchImpl ?? fetch;
    this.silenceMs = options.silenceMs ?? SILENCE_MS;
    this.backoff = options.reconnectMs ?? RECONNECT_MS;
    if ('error' in connection) this.state = { link: 'unconfigured', detail: connection.error, counts: {}, relay: 'unknown', configPath: connection.configPath };
    else this.state = { link: 'connecting', counts: {}, relay: 'unknown', port: connection.port, configPath: connection.configPath };
    if (options.app) this.state = { ...this.state, diagnostics: { app: options.app, source: 'error' in connection ? 'config' : (connection.source ?? 'config'), issues: [] } };
  }

  start(): void {
    if (!this.stopped || 'error' in this.connection) return;
    this.stopped = false;
    void this.connect();
    void this.pollRelay();
    this.relayTimer = setInterval(() => { void this.pollRelay(); }, this.options.relayPollMs ?? 30_000);
    this.relayTimer.unref();
    if (this.options.app) {
      void this.pollHealth();
      this.healthTimer = setInterval(() => { void this.pollHealth(); }, this.options.healthPollMs ?? 15_000);
      this.healthTimer.unref();
    }
  }

  stop(): void {
    this.stopped = true;
    this.abort?.abort();
    for (const timer of [this.timer, this.relayTimer, this.refreshTimer]) if (timer) clearTimeout(timer);
    if (this.healthTimer) clearInterval(this.healthTimer);
  }

  /**
   * Asks the daemon on the connected port who it is (GET /health: instance id, pid, version, commit, uptime) and compares it with this window's own build.
   * The result is the footer and the diagnostics panel; a mismatch or silence is reported there and nothing is changed.
   */
  /** Re-reads the daemon's identity now instead of at the next poll (after the owner changed something the footer shows, e.g. Developer Mode). */
  refreshIdentity(): Promise<void> { return this.pollHealth(); }

  private async pollHealth(): Promise<void> {
    const connection = this.connection;
    const app = this.options.app;
    if (this.stopped || 'error' in connection || !app) return;
    const health = await fetchHealth(connection.port, this.fetcher);
    if (this.stopped || connection !== this.connection) return;
    const daemon: DaemonIdentity | undefined = health ? { ...health } : undefined;
    const source = connection.source ?? 'config';
    // A record that no daemon answers for is not believed: the window falls back to its configuration at the next connect.
    const issues = diagnose({ app, source, health: daemon, eventVersion: EVENT_VERSION, configDiffers: connection.configured !== undefined });
    this.update({
      diagnostics: {
        app, source, ...(daemon ? { daemon } : {}), configPath: connection.configPath, stateDir: connection.stateDir,
        ...(connection.configured ? { configured: connection.configured } : {}), issues,
      },
    });
  }

  private update(patch: Partial<DaemonState>): void {
    this.state = { ...this.state, ...patch };
    this.emit('state', this.state);
  }

  private async connect(): Promise<void> {
    if (this.stopped || 'error' in this.connection) return;
    // After a restart or an upgrade the daemon may sit on another port or state folder: follow it.
    if (this.options.resolve) {
      const next = this.options.resolve();
      if (!('error' in next) && (next.port !== this.connection.port || next.stateDir !== this.connection.stateDir || next.source !== this.connection.source)) {
        this.connection = next;
        this.update({ port: next.port, configPath: next.configPath });
        void this.pollHealth();
      }
    }
    if ('error' in this.connection) return;
    const { stateDir, port } = this.connection;
    const token = readToken(stateDir, EVENTS_TOKEN_FILE);
    if (!token) {
      this.update({ link: 'unauthorized', detail: `The event token ${EVENTS_TOKEN_FILE} is missing from the daemon state folder. Start the daemon once, then reopen this window.` });
      return this.scheduleReconnect();
    }
    this.update({ link: 'connecting', detail: undefined });
    const controller = new AbortController();
    this.abort = controller;
    let watchdog: NodeJS.Timeout | undefined;
    const arm = (): void => { if (watchdog) clearTimeout(watchdog); watchdog = setTimeout(() => controller.abort(), this.silenceMs); };
    try {
      arm();
      const response = await this.fetcher(`http://127.0.0.1:${port}/events`, { headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' }, signal: controller.signal });
      if (response.status === 401) { this.update({ link: 'unauthorized', detail: 'The daemon refused the event token. It may have been replaced; reopen this window.' }); return this.scheduleReconnect(); }
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      const parser = new SseParser();
      const decoder = new TextDecoder();
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        arm();
        for (const message of parser.push(decoder.decode(value, { stream: true }))) this.handle(message.event, message.data);
      }
    } catch (error) {
      if (this.stopped) return;
      this.update({ link: 'offline', detail: error instanceof Error && error.name !== 'AbortError' ? error.message : 'The daemon stopped sending events.' });
    } finally {
      if (watchdog) clearTimeout(watchdog);
    }
    if (!this.stopped && this.state.link === 'online') this.update({ link: 'offline', detail: 'The connection to the daemon closed.' });
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    const wait = this.backoff[Math.min(this.attempt, this.backoff.length - 1)] ?? 15_000;
    this.attempt += 1;
    this.timer = setTimeout(() => { void this.connect(); }, wait);
    this.timer.unref();
  }

  private handle(name: string, data: string): void {
    let value: unknown;
    try { value = JSON.parse(data); } catch { return; }
    if (name === 'hello') {
      const hello = parseHello(value);
      if (!hello) return;
      this.attempt = 0;
      if (hello.version !== EVENT_VERSION) { this.update({ link: 'unauthorized', detail: `The daemon speaks event version ${hello.version}; this UI understands version ${EVENT_VERSION}.`, eventVersion: hello.version }); return; }
      this.update({ link: 'online', detail: undefined, eventVersion: hello.version, halted: hello.halted, counts: hello.tasks, lastEventAt: hello.at });
      void this.refreshCapabilities();
      void this.pollHealth();
      return;
    }
    if (name !== 'agent') return;
    const event = parseAgentEvent(value);
    if (!event) return;
    const entry: FeedEntry = { seq: ++this.seq, event };
    this.feed = appendFeed(this.feed, entry, FEED_LIMIT);
    const patch: Partial<DaemonState> = { lastEventAt: event.at };
    if (event.type === 'halt.changed') patch.halted = event.halted;
    if (event.type === 'relay.changed') patch.relay = event.connected ? 'connected' : 'disconnected';
    this.update(patch);
    this.emit('event', entry);
    if (event.type.startsWith('task.')) this.scheduleRefresh();
    if (event.type === 'permissions.changed') {
      void this.pollHealth();
      void this.refreshCapabilities();
    }
  }

  /** Counts and capability flags come from the daemon itself, not from arithmetic on events. */
  private scheduleRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => { void this.refreshCapabilities(); }, 400);
    this.refreshTimer.unref();
  }

  /**
   * Calls one tool of the daemon's local MCP endpoint with the local token, which only this process ever reads. Returns the tool's JSON answer;
   * throws the daemon's own message when the tool reports an error. The renderer never gets this function, only the fixed requests in local-api.ts.
   */
  async callTool(name: string, args: Record<string, unknown>, timeoutMs = 20_000): Promise<unknown> {
    const content = (await this.callToolBlocks(name, args, timeoutMs)).find((block) => block.type === 'text')?.text ?? '';
    try { return JSON.parse(content); } catch { throw new Error('The daemon answered with text that is not JSON.'); }
  }

  /** The same call, returning every content block of a successful answer (a picture arrives as an image block next to its description). */
  async callToolBlocks(name: string, args: Record<string, unknown>, timeoutMs = 20_000): Promise<{ type: string; text?: string; data?: string; mimeType?: string }[]> {
    if ('error' in this.connection) throw new Error(this.connection.error);
    const token = readToken(this.connection.stateDir, LOCAL_TOKEN_FILE);
    if (!token) throw new Error(`The local access token ${LOCAL_TOKEN_FILE} is missing from the daemon state folder.`);
    const response = await this.fetcher(`http://127.0.0.1:${this.connection.port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 401) throw new Error('The daemon refused the local access token.');
    if (!response.ok) throw new Error(`The daemon answered HTTP ${response.status}.`);
    const text = await response.text();
    const json = (response.headers.get('content-type') ?? '').includes('event-stream')
      ? text.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('') : text;
    const envelope = JSON.parse(json) as { result?: { isError?: boolean; content?: { type: string; text?: string; data?: string; mimeType?: string }[] }; error?: { message?: string } };
    if (envelope.error) throw new Error(envelope.error.message ?? 'The daemon returned a protocol error.');
    const blocks = Array.isArray(envelope.result?.content) ? envelope.result.content : [];
    if (envelope.result?.isError) throw new Error(blocks.find((block) => block.type === 'text')?.text?.slice(0, 400) || 'The daemon reported an error.');
    return blocks;
  }

  private async refreshCapabilities(): Promise<void> {
    if (this.stopped || 'error' in this.connection) return;
    try {
      const parsed = (await this.callTool('get_capabilities', {}, 8_000)) as Record<string, unknown>;
      const capabilities = parseCapabilities(parsed);
      const tasks = parsed.tasks !== null && typeof parsed.tasks === 'object' ? (parsed.tasks as Record<string, unknown>) : undefined;
      const counts: Record<string, number> = {};
      if (tasks) for (const [key, count] of Object.entries(tasks)) if (typeof count === 'number') counts[key] = count;
      this.update({ ...(capabilities ? { capabilities } : {}), ...(tasks ? { counts } : {}), ...(typeof parsed.halted === 'boolean' ? { halted: parsed.halted } : {}) });
    } catch { /* the feed stays authoritative; capabilities are refreshed on the next task event */ }
  }

  /**
   * Which device to ask the relay about, or null when the relay must not be asked at all.
   *  - An install with its own key pair (0.4.0 on): only while the owner's link switch is on, and then about its own device id. While
   *    the link is off the window contacts the relay no more than the daemon does, so nothing about this PC reaches it before consent.
   *  - An install with a device token from an earlier version: its id file, as before; the owner's own copy has none and asks plainly.
   */
  private relayQuery(): string | null {
    if ('error' in this.connection) return null;
    const dir = this.connection.stateDir;
    const identityFile = join(dir, 'device-identity.json');
    if (existsSync(identityFile) || !existsSync(join(dir, 'remote-device.token'))) {
      try {
        if ((JSON.parse(readFileSync(join(dir, 'remote-link.json'), 'utf8')) as { enabled?: unknown }).enabled !== true) return null;
        // Only the public device id is read; the key in the same file is never touched here.
        const id = String((JSON.parse(readFileSync(identityFile, 'utf8')) as { deviceId?: unknown }).deviceId ?? '');
        return /^[a-f0-9]{32}$/.test(id) ? `/health?d=${id}` : null;
      } catch { return null; }
    }
    const idFile = join(dir, 'remote-device.id');
    const id = existsSync(idFile) ? readFileSync(idFile, 'utf8').trim() : '';
    return /^[a-f0-9]{32}$/.test(id) ? `/health?d=${id}` : '/health';
  }

  /** The relay's public health endpoint tells whether the PC tunnel is up, including at the moment the UI starts. */
  private async pollRelay(): Promise<void> {
    if (this.stopped || 'error' in this.connection || !this.connection.relayUrl) return;
    const query = this.relayQuery();
    // Not linked: the relay is not asked, and the tunnel is reported as unknown (not as a fault).
    if (query === null) { this.update({ relay: 'unknown' }); return; }
    try {
      const response = await this.fetcher(new URL(query, this.connection.relayUrl), { signal: AbortSignal.timeout(8_000) });
      const body = (await response.json()) as { deviceConnected?: unknown };
      this.update({ relay: body.deviceConnected === true ? 'connected' : 'disconnected' });
    } catch { this.update({ relay: 'unknown' }); }
  }
}
