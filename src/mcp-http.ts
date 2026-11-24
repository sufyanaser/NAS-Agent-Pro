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

function localToken(stateDir: string): string {
  const path = join(stateDir, 'mcp-local.token');
  if (!existsSync(path)) {
    try { writeFileSync(path, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  const token = readFileSync(path, 'utf8').trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid local MCP token file');
  return token;
}

export async function startLocalMcpHttp(config: Config, ledger: Ledger, policy: ExecutionPolicy, hub?: McpHub): Promise<Server> {
  if (config.mcpHttpPort === undefined) throw new Error('mcpHttpPort is not configured');
  const token = Buffer.from(localToken(config.stateDir));
  const handler = createMcpHandler(() => createNasMcpServer(ledger, policy, { config, hub }));
  const nodeHandler = toNodeHandler(handler);
  let port = config.mcpHttpPort;
  const server = createServer((request, reply) => {
    const host = request.headers.host;
    const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
    if (!host || !allowedHosts.has(host.toLowerCase())) { reply.writeHead(403).end(); return; }
    const origin = request.headers.origin;
    if (origin && ![`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(origin)) {
      reply.writeHead(403).end(); return;
    }
    if (request.url !== '/mcp') { reply.writeHead(404).end(); return; }
    const authorization = request.headers.authorization;
    const supplied = authorization?.startsWith('Bearer ') ? Buffer.from(authorization.slice(7)) : Buffer.alloc(0);
    if (supplied.length !== token.length || !timingSafeEqual(supplied, token)) { reply.writeHead(401).end(); return; }
    void Promise.resolve(nodeHandler(request, reply)).catch(() => {
      if (!reply.headersSent) reply.writeHead(500);
      reply.end();
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.mcpHttpPort, '127.0.0.1', resolve);
    });
    port = (server.address() as AddressInfo).port;
    return server;
  } catch (error) { await handler.close(); throw error; }
}
