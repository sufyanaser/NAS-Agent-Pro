import assert from 'node:assert/strict';
import { createServer as createHttpServer, request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { createServer as createTcpServer, connect as tcpConnect, type AddressInfo } from 'node:net';
import { test } from 'node:test';
import { startGuardProxy } from '../src/guard-proxy.js';

function rawHttpViaProxy(proxyPort: number, path: string, headers: Record<string, string> = {}, body = ''): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port: proxyPort, method: body ? 'POST' : 'GET', path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function sendConnect(proxyPort: number, target: string, payload = ''): Promise<{ head: string; rest: string }> {
  return new Promise((resolve, reject) => {
    const socket = tcpConnect(proxyPort, '127.0.0.1', () => {
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n${payload}`);
    });
    let buffer = '';
    let established = false;
    let statusHead = '';
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('CONNECT timed out')); }, 5_000);
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (!established) {
        const end = buffer.indexOf('\r\n\r\n');
        if (end < 0) return;
        statusHead = buffer.slice(0, end);
        established = true;
        const remainder = buffer.slice(end + 4);
        if (!statusHead.startsWith('HTTP/1.1 200')) {
          clearTimeout(timer);
          socket.destroy();
          resolve({ head: statusHead, rest: remainder });
          return;
        }
        if (payload === '' || remainder.length > 0) {
          if (payload === '') { clearTimeout(timer); socket.destroy(); resolve({ head: statusHead, rest: remainder }); }
        }
      }
      if (established && payload !== '' && buffer.slice(statusHead.length + 4).includes(payload)) {
        clearTimeout(timer);
        const rest = buffer.slice(statusHead.length + 4);
        socket.destroy();
        resolve({ head: statusHead, rest });
      }
    });
    socket.on('end', () => { clearTimeout(timer); resolve({ head: statusHead || buffer.trim(), rest: '' }); });
    socket.on('error', (error) => { clearTimeout(timer); reject(error); });
  });
}

test('HTTP forward proxy blocks private/loopback targets, strips hop headers, and forwards permitted targets', async () => {
  let receivedHeaders: IncomingHttpHeaders = {};
  let receivedBody = '';
  const upstream = createHttpServer((req, res) => {
    receivedHeaders = req.headers;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      receivedBody = Buffer.concat(chunks).toString('utf8');
      res.writeHead(200, { 'content-type': 'text/plain' }).end('proxied-ok');
    });
  });
  await new Promise<void>((done) => upstream.listen(0, '127.0.0.1', done));
  const upstreamPort = (upstream.address() as AddressInfo).port;

  const proxy = await startGuardProxy({
    allowPrivate: false,
    allowedHosts: ['public.test'],
    resolve: async (host) => (host === 'public.test' ? ['127.0.0.1'] : ['192.168.1.10']),
  });
  try {
    // Non-HTTP or malformed target URL gets 400.
    const badUrl = await rawHttpViaProxy(proxy.port, '/relative-path');
    assert.equal(badUrl.status, 400);
    const ftpUrl = await rawHttpViaProxy(proxy.port, 'ftp://public.test/file');
    assert.equal(ftpUrl.status, 400);

    // Loopback / private IP / non-public host are refused with 403 and tracked in proxy.blocked.
    const loopback = await rawHttpViaProxy(proxy.port, `http://127.0.0.1:${upstreamPort}/`);
    assert.equal(loopback.status, 403);
    assert.match(loopback.body, /Blocked by NAS Agent network guard/);
    assert.ok(proxy.blocked.has(`127.0.0.1:${upstreamPort}`));

    const internal = await rawHttpViaProxy(proxy.port, 'http://router.local/admin');
    assert.equal(internal.status, 403);
    assert.ok(proxy.blocked.has('router.local'));

    // Permitted host is forwarded to the vetted IP with hop-by-hop headers stripped.
    const allowed = await rawHttpViaProxy(
      proxy.port,
      `http://public.test:${upstreamPort}/hello?x=1`,
      {
        'proxy-connection': 'keep-alive',
        'proxy-authorization': 'Basic secret',
        'connection': 'x-custom-hop',
        'keep-alive': 'timeout=5',
        'te': 'trailers',
        'trailer': 'x-checksum',
        'upgrade': 'websocket',
        'x-safe': 'keep-me',
      },
      'payload-body',
    );
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body, 'proxied-ok');
    assert.equal(receivedBody, 'payload-body');
    assert.equal(receivedHeaders.host, `public.test:${upstreamPort}`);
    assert.equal(receivedHeaders['x-safe'], 'keep-me');
    for (const hop of ['proxy-connection', 'proxy-authorization', 'keep-alive', 'te', 'trailer', 'upgrade']) {
      assert.equal(hop in receivedHeaders, false, `${hop} should be stripped`);
    }
    assert.notEqual(receivedHeaders.connection, 'x-custom-hop');
  } finally {
    await proxy.close();
    await new Promise<void>((done) => upstream.close(() => done()));
  }
});

test('CONNECT tunnel validates target, refuses private hosts, caps blocked set, and tunnels allowed hosts', async () => {
  const echo = createTcpServer((socket) => {
    socket.on('data', (data) => socket.write(data));
  });
  await new Promise<void>((done) => echo.listen(0, '127.0.0.1', done));
  const echoPort = (echo.address() as AddressInfo).port;

  const proxy = await startGuardProxy({
    allowPrivate: false,
    allowedHosts: ['tunnel.test'],
    resolve: async (host) => (host === 'tunnel.test' ? ['127.0.0.1'] : ['10.0.0.5']),
  });
  try {
    // Malformed targets return 400 Bad Request.
    const malformed = await sendConnect(proxy.port, 'not-a-host-port');
    assert.match(malformed.head, /^HTTP\/1\.1 400 Bad Request/);
    const badPort = await sendConnect(proxy.port, 'tunnel.test:99999');
    assert.match(badPort.head, /^HTTP\/1\.1 400 Bad Request/);

    // Loopback / internal CONNECT returns 403 Forbidden and populates blocked set.
    const refusedLoopback = await sendConnect(proxy.port, `127.0.0.1:${echoPort}`);
    assert.match(refusedLoopback.head, /^HTTP\/1\.1 403 Forbidden/);
    assert.ok(proxy.blocked.has(`127.0.0.1:${echoPort}`));

    // Allowed host gets 200 Connection Established and pipes initial head + data.
    const tunneled = await sendConnect(proxy.port, `tunnel.test:${echoPort}`, 'HELLO-TUNNEL');
    assert.match(tunneled.head, /^HTTP\/1\.1 200 Connection Established/);
    assert.equal(tunneled.rest, 'HELLO-TUNNEL');

    // Blocked set on CONNECT stops growing at 500 entries.
    for (let i = 0; i < 510; i += 1) {
      const reply = await sendConnect(proxy.port, `blocked-${i}.local:443`);
      assert.match(reply.head, /^HTTP\/1\.1 403 Forbidden/);
    }
    assert.equal(proxy.blocked.size, 500);
  } finally {
    await proxy.close();
    await new Promise<void>((done) => echo.close(() => done()));
  }
});
