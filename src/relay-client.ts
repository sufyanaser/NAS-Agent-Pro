import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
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
    const reply = await handler.fetch(new Request('https://relay.invalid/mcp', { method: 'POST', headers, body: message.body }));
    const body = await Promise.race([
      reply.text(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Local MCP response timed out')), 20_000).unref()),
    ]);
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
