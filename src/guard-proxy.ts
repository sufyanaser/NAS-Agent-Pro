import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import { connect, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { resolveVetted, type NetGuardOptions } from './netguard.js';

export interface GuardProxy { port: number; blocked: Set<string>; close(): Promise<void> }

const HOP_HEADERS = new Set(['proxy-connection', 'proxy-authorization', 'connection', 'keep-alive', 'te', 'trailer', 'upgrade']);

/**
 * Loopback forward proxy for one browser task. The browser sends every request here and resolves nothing itself;
 * this process resolves each host once, checks the answer, and connects to that exact address.
 */
export async function startGuardProxy(options: NetGuardOptions, port = 0): Promise<GuardProxy> {
  const blocked = new Set<string>();
  const sockets = new Set<Socket>();
  const server: Server = createServer((request, reply) => {
    void (async () => {
      let target: URL;
      try { target = new URL(request.url ?? ''); } catch { reply.writeHead(400).end(); return; }
      if (target.protocol !== 'http:') { reply.writeHead(400).end(); return; }
      let address: string;
      try { address = await resolveVetted(target.hostname, options); }
      catch { blocked.add(target.host); reply.writeHead(403, { 'content-type': 'text/plain' }).end('Blocked by NAS Agent network guard'); return; }
      const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !HOP_HEADERS.has(name)));
      const upstream = httpRequest({ host: address, port: Number(target.port || 80), method: request.method,
        path: `${target.pathname}${target.search}`, headers: { ...headers, host: target.host } }, (answer: IncomingMessage) => {
        reply.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(reply);
      });
      upstream.on('error', () => { if (!reply.headersSent) reply.writeHead(502); reply.end(); });
      request.pipe(upstream);
    })();
  });
  server.on('connect', (request, client: Socket, head: Buffer) => {
    // The HTTP server drops its own error handling for a CONNECT socket. Without a listener from the first moment, a reset from the browser
    // (Edge does this when a task ends) during the host lookup below is an uncaught exception.
    client.on('error', () => client.destroy());
    void (async () => {
      const match = /^(\[[0-9a-fA-F:.]+\]|[^:]+):(\d{1,5})$/.exec(request.url ?? '');
      const port = Number(match?.[2] ?? 0);
      if (!match || port < 1 || port > 65_535) { client.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
      let address: string;
      try { address = await resolveVetted(match[1]!, options); }
      catch { if (blocked.size < 500) blocked.add(`${match[1]}:${port}`); client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
      const upstream = connect(port, address, () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      sockets.add(upstream);
      upstream.on('close', () => sockets.delete(upstream));
      upstream.on('error', () => client.destroy());
      client.on('error', () => upstream.destroy());
    })();
  });
  server.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  return {
    port: (server.address() as AddressInfo).port, blocked,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
