import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { Ledger } from '../src/ledger.js';
import { ExecutionPolicy } from '../src/policy.js';
import { DEVICE_TOKEN_FILE, answerRelayRpc, describeRpc, startRelayClient, timeoutReply } from '../src/relay-client.js';
import { remainingBudgetMs, withoutBudget } from '../src/request-budget.js';
import { backoffDelay } from '../src/resilience.js';
import type { Config } from '../src/types.js';

const ENVELOPE = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}, 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' } };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

function call(tool: string, id: string | number = 'c1'): { type: 'rpc'; id: string; protocolVersion: string; body: string } {
  return { type: 'rpc', id: `relay-${id}`, protocolVersion: '2026-07-28', body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: tool, arguments: {}, _meta: ENVELOPE } }) };
}

function makeHandler() {
  let detached = 'unset';
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'relay-resilience', version: '1.0.0' });
    server.registerTool('slow', { description: 'outlives the budget', inputSchema: z.object({}) }, async () => { await sleep(1_500); return { content: [{ type: 'text', text: 'late' }] }; });
    server.registerTool('fast', { description: 'quick', inputSchema: z.object({}) }, async () => ({ content: [{ type: 'text', text: 'ok' }] }));
    server.registerTool('budget', { description: 'reports the budget', inputSchema: z.object({}) }, async () => {
      await sleep(5); // a real tool awaits something first
      const remaining = remainingBudgetMs();
      const background = await new Promise<number | undefined>((done) => { withoutBudget(() => { setTimeout(() => done(remainingBudgetMs()), 5); }); });
      detached = String(background);
      return { content: [{ type: 'text', text: JSON.stringify({ remaining: remaining ?? null, background: background ?? null }) }] };
    });
    return server;
  });
  return { handler, detached: () => detached };
}

const dirs: string[] = [];
const stateDir = () => { const dir = mkdtempSync(join(tmpdir(), 'nas-relay-res-')); dirs.push(dir); return dir; };
const lines = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>) : []);

test.after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

test('a tool call that outlives the RPC budget gets a structured, recoverable tool result, not an empty HTTP 499', async () => {
  const { handler } = makeHandler();
  const dir = stateDir();
  try {
    const started = Date.now();
    const reply = await answerRelayRpc(handler, call('slow', 'abc'), { timeoutMs: 400, stateDir: dir });
    assert.ok(Date.now() - started < 900, 'answered at the budget, not when the tool finished');
    assert.equal(reply.status, 200);
    assert.equal(reply.contentType, 'application/json');
    const body = JSON.parse(reply.body) as { jsonrpc: string; id: string; result: { isError: boolean; resultType?: string; content: { text: string }[] } };
    assert.equal(body.jsonrpc, '2.0');
    assert.equal(body.id, 'abc', 'the answer belongs to the request');
    assert.equal(body.result.isError, true);
    assert.equal(body.result.resultType, 'complete', 'same shape as the SDK gives a 2026-07-28 client');
    const detail = JSON.parse(body.result.content[0]!.text) as { code: string; recoverable: boolean; retryAfterMs: number; next: string };
    assert.deepEqual([detail.code, detail.recoverable], ['transport_timeout', true]);
    assert.match(detail.next, /state-changing/);
    // every aborted call is now traceable: which call, how long, why
    const refused = lines(join(dir, 'relay-refused.log'));
    assert.equal(refused.length, 1);
    assert.equal(refused[0]!.status, 499);
    assert.equal(refused[0]!.cause, 'rpc_timeout');
    assert.equal(refused[0]!.tool, 'slow');
    assert.equal(refused[0]!.rpc, 'relay-abc');
    const rpc = lines(join(dir, 'relay-rpc.log'));
    assert.equal(rpc[0]!.outcome, 'timeout_structured');
    assert.equal(JSON.stringify(rpc).includes('arguments'), false, 'arguments are never logged');
  } finally { await handler.close().catch(() => undefined); }
});

test('the timeout result has the same shape as a real tool error for each protocol generation', () => {
  const modern = JSON.parse(timeoutReply(5, true, 20_000).body) as { result: Record<string, unknown> };
  assert.deepEqual(Object.keys(modern.result).sort(), ['content', 'isError', 'resultType']);
  const legacy = JSON.parse(timeoutReply(5, false, 20_000).body) as { result: Record<string, unknown> };
  assert.deepEqual(Object.keys(legacy.result).sort(), ['content', 'isError']);
  assert.equal((JSON.parse(timeoutReply(null, true, 1).body) as { id: unknown }).id, null);
});

test('a call within the budget is untouched, and fast calls leave no log line', async () => {
  const { handler } = makeHandler();
  const dir = stateDir();
  try {
    const reply = await answerRelayRpc(handler, call('fast'), { timeoutMs: 2_000, stateDir: dir });
    assert.equal(reply.status, 200);
    assert.equal((JSON.parse(reply.body) as { result: { isError?: boolean } }).result.isError, undefined);
    assert.equal(existsSync(join(dir, 'relay-rpc.log')), false);
    assert.equal(existsSync(join(dir, 'relay-refused.log')), false);
  } finally { await handler.close().catch(() => undefined); }
});

test('the budget reaches the tool through its awaits, and background work started inside a call is outside it', async () => {
  const { handler, detached } = makeHandler();
  try {
    const reply = await answerRelayRpc(handler, call('budget'), { timeoutMs: 2_000, stateDir: stateDir() });
    const text = ((JSON.parse(reply.body) as { result: { content: { text: string }[] } }).result.content[0]!.text);
    const seen = JSON.parse(text) as { remaining: number | null; background: number | null };
    assert.ok(seen.remaining !== null && seen.remaining > 1_000 && seen.remaining < 2_000 - 250, `remaining ${seen.remaining}: the budget is the RPC time minus the margin for the answer`);
    assert.equal(seen.background, null, 'withoutBudget: a task started by a call must not inherit the end of that call');
    assert.equal(detached(), 'undefined');
  } finally { await handler.close().catch(() => undefined); }
});

test('describeRpc names the call without keeping its arguments', () => {
  assert.deepEqual(describeRpc('{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"shell_run","arguments":{"script":"secret"}}}'), { id: 7, method: 'tools/call', tool: 'shell_run' });
  assert.deepEqual(describeRpc('not json'), { id: null });
  assert.deepEqual(describeRpc('{"id":"x","method":"tools/list"}'), { id: 'x', method: 'tools/list' });
});

test('backoff doubles up to its cap and always carries jitter, so clients do not return together', () => {
  const low = (attempt: number) => backoffDelay(attempt, { baseMs: 1_000, capMs: 30_000, random: () => 0 });
  const high = (attempt: number) => backoffDelay(attempt, { baseMs: 1_000, capMs: 30_000, random: () => 0.999999 });
  assert.deepEqual([0, 1, 2, 3].map(low), [500, 1_000, 2_000, 4_000]);
  assert.deepEqual([0, 1, 2, 3].map(high), [1_000, 2_000, 4_000, 8_000]);
  assert.equal(low(20), 15_000);
  assert.equal(high(20), 30_000, 'capped');
  for (let attempt = 0; attempt < 8; attempt += 1) assert.ok(backoffDelay(attempt) > 0, 'never zero');
  const spread = new Set(Array.from({ length: 50 }, () => backoffDelay(5)));
  assert.ok(spread.size > 10, 'real randomness spreads the delays');
});

test('relay reconnects back off exponentially with jitter, and a connection resets the delay', async () => {
  const dir = stateDir();
  const state = join(dir, 'state'); mkdirSync(state, { recursive: true });
  writeFileSync(join(state, DEVICE_TOKEN_FILE), 'a'.repeat(64));
  const config = { stateDir: state, readRoots: [dir], writeRoots: [dir], pollMs: 50, mcpServers: [], mcpHttpPort: 0,
    remote: { relayUrl: 'https://relay.example', readRoots: [dir], writeRoots: [dir], allowedKinds: ['verify_file'], interactive: { sessions: false, commands: [], git: false, memory: false, browser: false, computer: false, bridge: false } } } as unknown as Config;
  const ledger = new Ledger(state);
  let sockets = 0;
  let opening = false;
  class FailingSocket extends EventTarget {
    static readonly CONNECTING = 0; static readonly OPEN = 1; static readonly CLOSING = 2; static readonly CLOSED = 3;
    readonly CONNECTING = 0; readonly OPEN = 1; readonly CLOSING = 2; readonly CLOSED = 3;
    readyState = 0;
    constructor() {
      super();
      sockets += 1;
      const succeed = opening;
      setTimeout(() => { if (succeed) { this.readyState = 1; this.dispatchEvent(new Event('open')); setTimeout(() => { this.readyState = 3; this.dispatchEvent(new Event('close')); }, 5); } else this.dispatchEvent(new Event('error')); }, 1);
    }
    send(): void { /* nothing is expected */ }
    close(): void { this.readyState = 3; }
  }
  const delays: number[] = [];
  const client = startRelayClient(config, ledger, new ExecutionPolicy(config), (message) => { const found = /retrying in (\d+) ms/.exec(message); if (found) delays.push(Number(found[1])); }, undefined, undefined, {
    WebSocketImpl: FailingSocket as unknown as typeof WebSocket, reconnect: { baseMs: 20, capMs: 100, random: () => 0.5 },
  });
  try {
    const until = Date.now() + 3_000;
    while (delays.length < 5 && Date.now() < until) await sleep(10);
    assert.deepEqual(delays.slice(0, 5), [15, 30, 60, 75, 75], 'each failure doubles the ceiling up to the cap; half of each delay is jitter');
    opening = true;
    const mark = delays.length;
    while (delays.length < mark + 2 && Date.now() < until + 2_000) await sleep(10);
    assert.equal(delays[mark], 15, 'after a successful connection the delay starts again from the base');
  } finally { await client.close(); ledger.close(); }
  assert.ok(sockets >= 6);
});
