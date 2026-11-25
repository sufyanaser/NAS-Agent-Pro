import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { Ledger } from './ledger.js';
import { ExecutionPolicy } from './policy.js';
import type { Config } from './types.js';
import { createNasMcpServer } from './mcp-server.js';
import type { Workbench } from './workbench.js';

export const DEVICE_TOKEN_FILE = 'remote-device.token';
const REFUSED_LOG_MAX_BYTES = 1_048_576;

export function readDeviceToken(stateDir: string): string {
  const path = join(stateDir, DEVICE_TOKEN_FILE);
  if (!existsSync(path)) throw new Error('Remote device token is missing; run the remote-init command first');
  const token = readFileSync(path, 'utf8').trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid remote device token file');
  return token;
}

export const tokenFingerprint = (token: string): string => createHash('sha256').update(token).digest('hex');

// MCP revisions from 2026-07 on expect `Mcp-Method` (and `Mcp-Name` for tools/call, prompts/get, resources/read and tasks/*) to mirror the
// JSON-RPC body so intermediaries can route without parsing it. When the relay omits those headers, the daemon rebuilds missing mirrors
// from the received body; when the client sent them, they are preserved verbatim so header/body mismatches are still rejected (-32020).
const NAME_FIELD: Record<string, string> = { 'tools/call': 'name', 'prompts/get': 'name', 'resources/read': 'uri',
  'tasks/get': 'taskId', 'tasks/update': 'taskId', 'tasks/cancel': 'taskId' };

const isBase64Sentinel = (value: string): boolean => value.startsWith('=?base64?') && value.endsWith('?=');
const headerSafe = (value: string): string =>
  /^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(value) && !isBase64Sentinel(value)
    ? value
    : `=?base64?${Buffer.from(value, 'utf8').toString('base64')}?=`;

export function standardMcpHeaders(body: string): Record<string, string> {
  let message: unknown;
  try { message = JSON.parse(body); } catch { return {}; }
  if (message === null || typeof message !== 'object' || Array.isArray(message)) return {};
  const { method, params } = message as { method?: unknown; params?: unknown };
  if (typeof method !== 'string' || method.length === 0 || method.length > 256) return {};
  const headers: Record<string, string> = { 'mcp-method': headerSafe(method) };
  const field = Object.hasOwn(NAME_FIELD, method) ? NAME_FIELD[method] : undefined;
  const name = field && params !== null && typeof params === 'object' && !Array.isArray(params) ? (params as Record<string, unknown>)[field] : undefined;
  if (typeof name === 'string' && name.length > 0 && name.length <= 2048) headers['mcp-name'] = headerSafe(name);
  return headers;
}

export interface RelayClient { close(): Promise<void>; connected(): boolean }
export interface RpcMessage {
  type: 'rpc';
  id: string;
  body: string;
  protocolVersion?: string;
  contentType?: string;
  mcpMethod?: string;
  mcpName?: string;
}

export interface RelayClientOptions {
  rpcTimeoutMs?: number;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  WebSocketImpl?: typeof WebSocket;
}

function recordRefused(stateDir: string, entry: Record<string, unknown>): void {
  try {
    const logPath = join(stateDir, 'relay-refused.log');
    if (existsSync(logPath) && statSync(logPath).size >= REFUSED_LOG_MAX_BYTES) {
      renameSync(logPath, `${logPath}.1`);
    }
    appendFileSync(logPath, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch { /* diagnostics must never break a reply */ }
}

async function readResponseText(reply: Response, signal: AbortSignal): Promise<string> {
  if (!reply.body) return reply.text();
  const reader = reply.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let cancelPromise: Promise<void> | undefined;
  const onAbort = () => {
    cancelPromise ??= reader.cancel(signal.reason).catch(() => undefined);
  };
  if (signal.aborted) {
    await reader.cancel(signal.reason).catch(() => undefined);
    throw signal.reason instanceof Error ? signal.reason : new Error('Local MCP response aborted');
  }
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (cancelPromise || signal.aborted) {
        await (cancelPromise ?? reader.cancel(signal.reason).catch(() => undefined));
        throw signal.reason instanceof Error ? signal.reason : new Error('Local MCP response timed out');
      }
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    signal.removeEventListener('abort', onAbort);
    try { reader.releaseLock(); } catch { /* already released */ }
  }
}

/**
 * Answers one forwarded relay RPC against a local `createMcpHandler` face, preserving client headers when present
 * and bounding execution with an `AbortController` so timeouts and disconnects cancel streams and in-flight work.
 */
export async function answerRelayRpc(
  handler: { fetch(request: Request): Promise<Response> },
  message: RpcMessage,
  options: { stateDir?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ status: number; contentType: string; body: string }> {
  const headers: Record<string, string> = {
    'content-type': message.contentType ?? 'application/json',
    accept: 'application/json, text/event-stream',
  };
  if (message.protocolVersion && /^[0-9A-Za-z.-]{1,32}$/.test(message.protocolVersion)) headers['mcp-protocol-version'] = message.protocolVersion;
  const synthesized = standardMcpHeaders(message.body);
  if (message.mcpMethod !== undefined) headers['mcp-method'] = message.mcpMethod;
  else if (synthesized['mcp-method'] !== undefined) headers['mcp-method'] = synthesized['mcp-method'];
  if (message.mcpName !== undefined) headers['mcp-name'] = message.mcpName;
  else if (synthesized['mcp-name'] !== undefined) headers['mcp-name'] = synthesized['mcp-name'];

  const controller = new AbortController();
  const onAbort = () => controller.abort(options.signal?.reason ?? new Error('Relay connection closed'));
  if (options.signal?.aborted) onAbort();
  else options.signal?.addEventListener('abort', onAbort, { once: true });
  const timeoutMs = options.timeoutMs ?? 20_000;
  const timer = setTimeout(() => controller.abort(new Error('Local MCP response timed out')), timeoutMs);
  timer.unref();

  let reply: Response | undefined;
  try {
    reply = await handler.fetch(new Request('https://relay.invalid/mcp', {
      method: 'POST', headers, body: message.body, signal: controller.signal,
    }));
    const body = await readResponseText(reply, controller.signal);
    // A refused request is the only thing recorded: its protocol version header, its JSON-RPC method (never the arguments, which may hold
    // file contents) and the start of the refusal. The log stays in the private state directory and is never printed or sent anywhere;
    // it exists to see what a new MCP client actually sends when a request is rejected.
    if (reply.status >= 400 && options.stateDir) {
      let method: unknown;
      try { method = (JSON.parse(message.body) as { method?: unknown }).method; } catch { method = undefined; }
      recordRefused(options.stateDir, {
        at: new Date().toISOString(), status: reply.status,
        protocolVersionHeader: message.protocolVersion ?? null,
        method: typeof method === 'string' ? method.slice(0, 80) : null,
        response: body.slice(0, 200),
      });
    }
    return { status: reply.status, contentType: reply.headers.get('content-type') ?? 'application/json', body };
  } catch (error) {
    void reply?.body?.cancel().catch(() => undefined);
    throw error;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Keeps one outbound WebSocket to the relay. The relay forwards authenticated MCP requests over it;
 * each one is answered by a local MCP server bound to the remote policy. No inbound port is opened.
 */
export function startRelayClient(config: Config, ledger: Ledger, policy: ExecutionPolicy,
  log: (message: string) => void = () => undefined, onChange: (connected: boolean) => void = () => undefined,
  workbench?: Workbench, options: RelayClientOptions = {}): RelayClient {
  if (!config.remote) throw new Error('Remote control is not configured');
  const token = readDeviceToken(config.stateDir);
  const handler = createMcpHandler(() => createNasMcpServer(ledger, policy, { origin: 'remote', config, workbench }));
  const endpoint = new URL('/device', config.remote.relayUrl);
  endpoint.protocol = 'wss:';
  const WsCtor = options.WebSocketImpl ?? WebSocket;
  const pingIntervalMs = options.pingIntervalMs ?? 25_000;
  const pongTimeoutMs = options.pongTimeoutMs ?? 10_000;
  const rpcTimeoutMs = options.rpcTimeoutMs ?? 20_000;

  let socket: WebSocket | undefined;
  let socketAbort: AbortController | undefined;
  let closed = false;
  let open = false;
  let delay = 1_000;
  let retry: NodeJS.Timeout | undefined;
  let keepAlive: NodeJS.Timeout | undefined;
  let pongTimer: NodeJS.Timeout | undefined;

  const connect = (): void => {
    if (closed) return;
    const current = new WsCtor(endpoint, ['nas-agent.v1', `token.${token}`]);
    const currentAbort = new AbortController();
    socket = current;
    socketAbort = currentAbort;

    const clearTimers = (): void => {
      if (keepAlive) { clearInterval(keepAlive); keepAlive = undefined; }
      if (pongTimer) { clearTimeout(pongTimer); pongTimer = undefined; }
    };

    const dropped = (): void => {
      if (socket !== current) return;
      socket = undefined;
      socketAbort = undefined;
      clearTimers();
      currentAbort.abort(new Error('Relay connection closed'));
      try {
        if (current.readyState === WsCtor.OPEN || current.readyState === WsCtor.CONNECTING) current.close(1000, 'reconnecting');
      } catch { /* ignore close error on broken socket */ }
      if (open) onChange(false);
      open = false;
      if (closed) return;
      log(`relay disconnected; retrying in ${delay} ms`);
      retry = setTimeout(connect, delay);
      retry.unref();
      delay = Math.min(delay * 2, 30_000);
    };

    current.addEventListener('open', () => {
      if (socket !== current || closed) return;
      open = true; delay = 1_000; log('relay connected'); onChange(true);
      keepAlive = setInterval(() => {
        if (current.readyState !== WsCtor.OPEN || socket !== current) return;
        if (pongTimer) return;
        try { current.send('ping'); } catch { dropped(); return; }
        pongTimer = setTimeout(() => {
          pongTimer = undefined;
          log('relay heartbeat timed out; reconnecting');
          dropped();
        }, pongTimeoutMs);
        pongTimer.unref();
      }, pingIntervalMs);
      keepAlive.unref();
    });
    current.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return;
      if (event.data === 'pong') {
        if (pongTimer) { clearTimeout(pongTimer); pongTimer = undefined; }
        return;
      }
      let message: RpcMessage;
      try { message = JSON.parse(event.data) as RpcMessage; } catch { return; }
      if (message.type !== 'rpc' || typeof message.id !== 'string' || typeof message.body !== 'string') return;
      void answerRelayRpc(handler, message, { stateDir: config.stateDir, timeoutMs: rpcTimeoutMs, signal: currentAbort.signal })
        .catch((error: unknown) => ({ status: 500, contentType: 'application/json',
          body: JSON.stringify({ error: error instanceof Error ? error.message : String(error) }) }))
        .then((result) => {
          if (current.readyState === WsCtor.OPEN && !currentAbort.signal.aborted) {
            try { current.send(JSON.stringify({ type: 'rpc_result', id: message.id, ...result })); }
            catch { dropped(); }
          }
        })
        .catch(() => undefined);
    });
    current.addEventListener('close', dropped);
    current.addEventListener('error', dropped);
  };
  connect();

  return {
    connected: () => open,
    close: async () => {
      closed = true;
      if (retry) clearTimeout(retry);
      if (keepAlive) clearInterval(keepAlive);
      if (pongTimer) clearTimeout(pongTimer);
      socketAbort?.abort(new Error('Daemon stopping'));
      try { socket?.close(1000, 'daemon stopping'); } catch { /* ignore */ }
      await handler.close();
    },
  };
}
