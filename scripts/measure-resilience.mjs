// Before/after runtime measurements for the reliability work (docs/RELIABILITY.md). It drives the real DesktopHost client and the real relay RPC
// path against a stand-in desktop host that can hang, so it needs no Windows desktop. Run `npm run build` first.
//   node scripts/measure-resilience.mjs [--mode single|routed] [--timeout 3000]
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const mode = arg('mode', 'single');
const hardMs = Number(arg('timeout', '3000'));
const dist = new URL('../dist/src/', import.meta.url);
const load = (file) => import(new URL(file, dist).href);

const FAKE_HOST = `
const readline = require('node:readline');
const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { rid, action, args } = JSON.parse(line);
  if (action === 'ping') return out({ rid, ok: true, result: { pong: true } });
  if (action === 'uia_find' && args.hang) return;                       // a provider that never answers
  if (action === 'windows') return out({ rid, ok: true, result: { windows: [{ handle: 1, app: 'a.exe', title: 'A' }, { handle: 2, app: 'b.exe', title: 'B' }] } });
  setTimeout(() => out({ rid, ok: true, result: { action, window: args.window } }), 20);
});
`;

const dir = mkdtempSync(join(tmpdir(), 'nas-measure-'));
const script = join(dir, 'host.cjs');
writeFileSync(script, FAKE_HOST);
const spec = { command: process.execPath, args: [script] };
const options = { startTimeoutMs: 10_000, defaultTimeoutMs: hardMs };

async function makeHost() {
  if (mode === 'routed') {
    const { createDesktopHost } = await load('host-lanes.js');
    return createDesktopHost(spec, options);
  }
  const { DesktopHost } = await load('desktop-host.js');
  return new DesktopHost(spec, options);
}

const settle = async (promise) => { const started = Date.now(); try { await promise; return { ok: true, ms: Date.now() - started }; } catch (error) { return { ok: false, ms: Date.now() - started, code: error?.code, message: String(error?.message ?? error).slice(0, 70) }; } };
const result = { mode, hardTimeoutMs: hardMs };

// A. an unrelated capture issued 200 ms after a UI Automation call that never answers
{
  const host = await makeHost();
  await host.request('ping');
  const hung = settle(host.request('uia_find', { window: 1, hang: true }, hardMs));
  await new Promise((done) => setTimeout(done, 200));
  const started = Date.now();
  const capture = await settle(host.request('capture', { window: 2 }, hardMs * 2));
  result.unrelatedCaptureDuringHang = { ...capture, sinceIssuedMs: Date.now() - started };
  result.hungCall = await hung;
  host.stop(true);
}

// B. three consecutive UI Automation calls on the same hung window
{
  const host = await makeHost();
  await host.request('ping');
  const started = Date.now();
  const calls = [];
  for (let i = 0; i < 3; i += 1) calls.push(await settle(host.request('uia_find', { window: 1, hang: true }, hardMs)));
  result.repeatedHang = { totalMs: Date.now() - started, calls: calls.map((c) => ({ ok: c.ok, ms: c.ms, code: c.code })) };
  host.stop(true);
}

// C. a relay RPC whose tool outlasts the daemon's per-RPC budget (budget scaled down to 1000 ms; the tool takes 4000 ms)
{
  const { answerRelayRpc } = await load('relay-client.js');
  const slow = () => {
    const server = new McpServer({ name: 'measure', version: '1.0.0' });
    server.registerTool('slow', { description: 'slow tool', inputSchema: z.object({}) }, async () => {
      await new Promise((done) => setTimeout(done, 4000));
      return { content: [{ type: 'text', text: 'done' }] };
    });
    return server;
  };
  const handler = createMcpHandler(slow);
  const envelope = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}, 'io.modelcontextprotocol/clientInfo': { name: 'measure', version: '1.0' } };
  const body = JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'slow', arguments: {}, _meta: envelope } });
  const started = Date.now();
  try {
    const reply = await answerRelayRpc(handler, { type: 'rpc', id: 'm1', body, protocolVersion: '2026-07-28' }, { timeoutMs: 1000 });
    result.relayBudgetExceeded = { outcome: 'reply', status: reply.status, ms: Date.now() - started, body: reply.body.slice(0, 160) };
  } catch (error) {
    result.relayBudgetExceeded = { outcome: 'throws', ms: Date.now() - started, message: String(error?.message ?? error).slice(0, 80), note: 'the relay client turns this into HTTP 500 and the connector sees a failed call' };
  }
  await handler.close().catch(() => undefined);
}

rmSync(dir, { recursive: true, force: true });
console.log(JSON.stringify(result, null, 2));
process.exit(0);
