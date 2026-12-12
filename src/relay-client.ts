import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { withBudget } from './request-budget.js';
import { backoffDelay, type BackoffOptions } from './resilience.js';
import { readDeviceId } from './enroll.js';
import { signRequest, signedProtocols, type DeviceIdentity } from './device-identity.js';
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
  /** Reconnect delays: exponential with jitter. */
  reconnect?: BackoffOptions;
  /** The install's own key pair. With it every connection is signed afresh (nas-agent.v2) and no token is read or sent. */
  identity?: DeviceIdentity;
  /** Live configuration accessor so forwarded /mcp calls always see hot-reloaded permissions. */
  getConfig?: () => Config;
}

function appendRotating(stateDir: string, file: string, entry: Record<string, unknown>): void {
  try {
    const logPath = join(stateDir, file);
    if (existsSync(logPath) && statSync(logPath).size >= REFUSED_LOG_MAX_BYTES) {
      renameSync(logPath, `${logPath}.1`);
    }
    appendFileSync(logPath, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch { /* diagnostics must never break a reply */ }
}

function recordRefused(stateDir: string, entry: Record<string, unknown>): void { appendRotating(stateDir, 'relay-refused.log', entry); }

/** One line per RPC that was slow, refused or cut short: which call (relay id, JSON-RPC id, method, tool), how long, and how it ended. Never arguments. */
function recordRpc(stateDir: string, entry: Record<string, unknown>): void { appendRotating(stateDir, 'relay-rpc.log', entry); }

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

/** What an RPC is, read from its body without keeping any argument: the JSON-RPC id, the method and (for tools/call) the tool's name. */
export function describeRpc(body: string): { id: string | number | null; method?: string; tool?: string } {
  try {
    const message = JSON.parse(body) as { id?: unknown; method?: unknown; params?: { name?: unknown } };
    const id = typeof message.id === 'string' || typeof message.id === 'number' ? message.id : null;
    const method = typeof message.method === 'string' ? message.method.slice(0, 80) : undefined;
    const tool = method === 'tools/call' && typeof message.params?.name === 'string' ? message.params.name.slice(0, 80) : undefined;
    return { id, ...(method ? { method } : {}), ...(tool ? { tool } : {}) };
  } catch { return { id: null }; }
}

/**
 * The answer to a tools/call that outlived the daemon's budget for one RPC: a tool result that says so (HTTP 200, `isError`), not an empty HTTP 499.
 * An empty 499 is all the connector used to get, and it ended the whole conversation's work; this one names the cause, says the call may still have
 * taken effect, and says what to do. The shape follows the SDK's own tool results for the protocol revision the client speaks.
 */
export function timeoutReply(id: string | number | null, modern: boolean, elapsedMs: number, detail: { operationId?: string; tool?: string } = {}): { status: number; contentType: string; body: string } {
  const payload = {
    error: `The call did not finish within ${Math.round(elapsedMs / 1_000)} s, the time the relay allows for one request. Whatever it started may still be running or may have completed.`,
    code: 'transport_timeout', recoverable: true, retryAfterMs: 2_000,
    ...(detail.operationId ? { operationId: detail.operationId } : {}), ...(detail.tool ? { tool: detail.tool } : {}),
    next: 'Do not repeat a state-changing call blindly: read the state first. Start long work as a task (desktop_task_start, a session run) and follow it with its status tool.'
      + (detail.tool?.startsWith('desktop_task_')
        ? ' The task itself keeps running without this request: list your recent tasks with desktop_task_status (no taskId), read the one you meant and continue it with desktop_task_continue. '
          + 'Repeating desktop_task_start with the same idempotencyKey returns that task instead of starting a second one.'
        : ''),
  };
  const result = { content: [{ type: 'text', text: JSON.stringify(payload) }], isError: true, ...(modern ? { resultType: 'complete' } : {}) };
  return { status: 200, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id, result }) };
}

/** Keeps the remote budget for the work itself and leaves this much to build and send the answer before the abort. */
const answerMarginMs = (timeoutMs: number): number => Math.min(3_000, Math.max(250, Math.round(timeoutMs * 0.15)));

/**
 * Answers one forwarded relay RPC against a local `createMcpHandler` face, preserving client headers when present
 * and bounding execution with an `AbortController` so timeouts and disconnects cancel streams and in-flight work.
 * The request runs with a budget (src/request-budget.ts) a little shorter than the abort, so work below can answer or give up first; a tools/call
 * that is still aborted gets a structured timeout result instead of an empty 499, and every refusal, abort or slow call is logged with its id.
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
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(new Error('Local MCP response timed out')); }, timeoutMs);
  timer.unref();

  const what = describeRpc(message.body);
  const started = Date.now();
  const note = (outcome: string, status?: number): void => {
    const ms = Date.now() - started;
    if (!options.stateDir || (outcome === 'ok' && ms < 5_000)) return;
    recordRpc(options.stateDir, { at: new Date().toISOString(), rpc: message.id, jsonrpcId: what.id, method: what.method ?? null, tool: what.tool ?? null, outcome, status: status ?? null, ms, budgetMs: timeoutMs });
  };

  let reply: Response | undefined;
  try {
    const answered = await withBudget(timeoutMs - answerMarginMs(timeoutMs), async () => {
      reply = await handler.fetch(new Request('https://relay.invalid/mcp', {
        method: 'POST', headers, body: message.body, signal: controller.signal,
      }));
      return { reply, body: await readResponseText(reply, controller.signal) };
    });
    const body = answered.body;
    // A refused request is the only thing recorded: its protocol version header, its JSON-RPC method (never the arguments, which may hold
    // file contents) and the start of the refusal. The log stays in the private state directory and is never printed or sent anywhere;
    // it exists to see what a new MCP client actually sends when a request is rejected.
    if (answered.reply.status >= 400 && options.stateDir) {
      recordRefused(options.stateDir, {
        at: new Date().toISOString(), status: answered.reply.status,
        protocolVersionHeader: message.protocolVersion ?? null,
        method: what.method ?? null,
        ...(what.tool ? { tool: what.tool } : {}), rpc: message.id, ms: Date.now() - started, cause: timedOut ? 'rpc_timeout' : options.signal?.aborted ? 'relay_closed' : 'handler_closed',
        response: body.slice(0, 200),
      });
    }
    if (answered.reply.status === 499 && timedOut && what.method === 'tools/call') {
      note('timeout_structured', 499);
      return timeoutReply(what.id, /^2026-/.test(message.protocolVersion ?? ''), Date.now() - started, { operationId: message.id, ...(what.tool ? { tool: what.tool } : {}) });
    }
    note(answered.reply.status >= 400 ? 'refused' : 'ok', answered.reply.status);
    return { status: answered.reply.status, contentType: answered.reply.headers.get('content-type') ?? 'application/json', body };
  } catch (error) {
    void (reply as Response | undefined)?.body?.cancel().catch(() => undefined);
    if (timedOut && what.method === 'tools/call') {
      note('timeout_structured');
      return timeoutReply(what.id, /^2026-/.test(message.protocolVersion ?? ''), Date.now() - started, { operationId: message.id, ...(what.tool ? { tool: what.tool } : {}) });
    }
    note(options.signal?.aborted ? 'relay_closed' : timedOut ? 'timeout' : 'error');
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
  const identity = options.identity;
  const token = identity ? '' : readDeviceToken(config.stateDir);
  const currentConfig = (): Config => options.getConfig?.() ?? config;
  const handler = createMcpHandler(() => {
    const live = currentConfig();
    return createNasMcpServer(ledger, policy, { origin: 'remote', config: live, getConfig: currentConfig, workbench });
  });
  const endpoint = new URL('/device', config.remote.relayUrl);
  endpoint.protocol = 'wss:';
  const deviceId = identity ? undefined : readDeviceId(config.stateDir);
  if (deviceId) endpoint.searchParams.set('d', deviceId);
  const relayOrigin = new URL(config.remote.relayUrl).origin;
  // A signature is good for one connection: each attempt gets its own timestamp and nonce.
  const protocols = (): string[] => (identity ? signedProtocols(signRequest(identity, relayOrigin, 'GET', '/device')) : ['nas-agent.v1', `token.${token}`]);
  const WsCtor = options.WebSocketImpl ?? WebSocket;
  const pingIntervalMs = options.pingIntervalMs ?? 25_000;
  const pongTimeoutMs = options.pongTimeoutMs ?? 10_000;
  const rpcTimeoutMs = options.rpcTimeoutMs ?? 20_000;

  let socket: WebSocket | undefined;
  let socketAbort: AbortController | undefined;
  let closed = false;
  let open = false;
  let attempt = 0;
  let retry: NodeJS.Timeout | undefined;
  let keepAlive: NodeJS.Timeout | undefined;
  let pongTimer: NodeJS.Timeout | undefined;

  const connect = (): void => {
    if (closed) return;
    const current = new WsCtor(endpoint, protocols());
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
      const delay = backoffDelay(attempt, options.reconnect);
      attempt += 1;
      log(`relay disconnected; retrying in ${delay} ms`);
      retry = setTimeout(connect, delay);
      retry.unref();
    };

    current.addEventListener('open', () => {
      if (socket !== current || closed) return;
      open = true; attempt = 0; log('relay connected'); onChange(true);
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
