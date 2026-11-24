import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { Ledger } from './ledger.js';
import { ExecutionPolicy } from './policy.js';
import type { Config } from './types.js';
import { createNasMcpServer } from './mcp-server.js';
import type { Workbench } from './workbench.js';

export const DEVICE_TOKEN_FILE = 'remote-device.token';

export function readDeviceToken(stateDir: string): string {
  const path = join(stateDir, DEVICE_TOKEN_FILE);
  if (!existsSync(path)) throw new Error('Remote device token is missing; run the remote-init command first');
  const token = readFileSync(path, 'utf8').trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid remote device token file');
  return token;
}

export const tokenFingerprint = (token: string): string => createHash('sha256').update(token).digest('hex');

// MCP revisions from 2026-07 on expect `Mcp-Method` (and `Mcp-Name` for tools/call, prompts/get, resources/read and tasks/*) to mirror the
// JSON-RPC body so intermediaries can route without parsing it. The relay forwards only the body and the protocol version, so the daemon, which
// is the origin server, rebuilds the mirrors from the very body it received. They therefore always agree with it; the relay has already
// authenticated the caller, and no tool declares `x-mcp-header`, so no `Mcp-Param-*` headers are needed.
const NAME_FIELD: Record<string, string> = { 'tools/call': 'name', 'prompts/get': 'name', 'resources/read': 'uri',
  'tasks/get': 'taskId', 'tasks/update': 'taskId', 'tasks/cancel': 'taskId' };

const headerSafe = (value: string): string =>
  /^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(value) ? value : `=?base64?${Buffer.from(value, 'utf8').toString('base64')}?=`;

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
interface RpcMessage { type: 'rpc'; id: string; body: string; protocolVersion?: string }

/**
 * Keeps one outbound WebSocket to the relay. The relay forwards authenticated MCP requests over it;
 * each one is answered by a local MCP server bound to the remote policy. No inbound port is opened.
 */
export function startRelayClient(config: Config, ledger: Ledger, policy: ExecutionPolicy,
  log: (message: string) => void = () => undefined, onChange: (connected: boolean) => void = () => undefined, workbench?: Workbench): RelayClient {
  if (!config.remote) throw new Error('Remote control is not configured');
  const token = readDeviceToken(config.stateDir);
  const handler = createMcpHandler(() => createNasMcpServer(ledger, policy, { origin: 'remote', config, workbench }));
  const endpoint = new URL('/device', config.remote.relayUrl);
  endpoint.protocol = 'wss:';
  let socket: WebSocket | undefined;
  let closed = false;
  let open = false;
  let delay = 1_000;
  let retry: NodeJS.Timeout | undefined;
  let keepAlive: NodeJS.Timeout | undefined;

  const answer = async (message: RpcMessage): Promise<{ status: number; contentType: string; body: string }> => {
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (message.protocolVersion && /^[0-9A-Za-z.-]{1,32}$/.test(message.protocolVersion)) headers['mcp-protocol-version'] = message.protocolVersion;
    Object.assign(headers, standardMcpHeaders(message.body));
    const reply = await handler.fetch(new Request('https://relay.invalid/mcp', { method: 'POST', headers, body: message.body }));
    const body = await Promise.race([
      reply.text(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Local MCP response timed out')), 20_000).unref()),
    ]);
    // A refused request is the only thing recorded: its protocol version header, its JSON-RPC method (never the arguments, which may hold
    // file contents) and the start of the refusal. The log stays in the private state directory and is never printed or sent anywhere;
    // it exists to see what a new MCP client actually sends when a request is rejected.
    if (reply.status >= 400) {
      try {
        const method = (JSON.parse(message.body) as { method?: unknown }).method;
        appendFileSync(join(config.stateDir, 'relay-refused.log'), `${JSON.stringify({ at: new Date().toISOString(), status: reply.status,
          protocolVersionHeader: message.protocolVersion ?? null, method: typeof method === 'string' ? method.slice(0, 80) : null,
          response: body.slice(0, 200) })}\n`, { mode: 0o600 });
      } catch { /* diagnostics must never break a reply */ }
    }
    return { status: reply.status, contentType: reply.headers.get('content-type') ?? 'application/json', body };
  };

  const connect = (): void => {
    if (closed) return;
    const current = new WebSocket(endpoint, ['nas-agent.v1', `token.${token}`]);
    socket = current;
    current.addEventListener('open', () => {
      open = true; delay = 1_000; log('relay connected'); onChange(true);
      keepAlive = setInterval(() => { if (current.readyState === WebSocket.OPEN) current.send('ping'); }, 25_000);
      keepAlive.unref();
    });
    current.addEventListener('message', (event) => {
      if (typeof event.data !== 'string' || event.data === 'pong') return;
      let message: RpcMessage;
      try { message = JSON.parse(event.data) as RpcMessage; } catch { return; }
      if (message.type !== 'rpc' || typeof message.id !== 'string' || typeof message.body !== 'string') return;
      void answer(message)
        .catch((error: unknown) => ({ status: 500, contentType: 'application/json',
          body: JSON.stringify({ error: error instanceof Error ? error.message : String(error) }) }))
        .then((result) => { if (current.readyState === WebSocket.OPEN) current.send(JSON.stringify({ type: 'rpc_result', id: message.id, ...result })); });
    });
    const dropped = (): void => {
      if (socket !== current) return;
      socket = undefined; if (open) onChange(false); open = false;
      if (keepAlive) clearInterval(keepAlive);
      if (closed) return;
      log(`relay disconnected; retrying in ${delay} ms`);
      retry = setTimeout(connect, delay);
      retry.unref();
      delay = Math.min(delay * 2, 30_000);
    };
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
      socket?.close(1000, 'daemon stopping');
      await handler.close();
    },
  };
}
