import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { Client } from '@modelcontextprotocol/client';
import { Ledger } from '../src/ledger.js';
import { ExecutionPolicy } from '../src/policy.js';
import { createNasMcpServer, memoizedShutdown } from '../src/mcp-server.js';
import { DEVICE_TOKEN_FILE, answerRelayRpc, standardMcpHeaders, startRelayClient } from '../src/relay-client.js';
import { HubHealth } from '../src/hub-health.js';
import { McpHub } from '../src/mcp-hub.js';
import { startLocalMcpHttp, UI_EVENTS_TOKEN_FILE } from '../src/mcp-http.js';
import { AgentEvents } from '../src/events.js';
import { createWorkbenches } from '../src/workbench.js';
import type { Config } from '../src/types.js';

function fixture(): { root: string; input: string; output: string; config: Config; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'nas-ws3-test-'));
  const input = join(root, 'input');
  const output = join(root, 'output');
  const state = join(root, 'state');
  mkdirSync(input); mkdirSync(output); mkdirSync(state, { recursive: true });
  return {
    root, input, output,
    config: { stateDir: state, readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [], mcpHttpPort: 0 },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('RelayClient answerRelayRpc supports 2026-07-28, preserves mismatches, aborts streams, and rotates log', async () => {
  const fx = fixture();
  const ledger = new Ledger(fx.config.stateDir);
  const policy = new ExecutionPolicy(fx.config);
  const handler = createMcpHandler(() => createNasMcpServer(ledger, policy, { config: fx.config }));
  try {
    // 1. Literal base64 sentinel string is re-encoded cleanly so SDK round-trips it.
    const literal = '=?base64?notb64?=';
    const sentinelHeaders = standardMcpHeaders(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: literal } }));
    assert.equal(sentinelHeaders['mcp-name'], `=?base64?${Buffer.from(literal, 'utf8').toString('base64')}?=`);

    // 2. 2026-07-28 server/discover without Mcp-Method succeeds (synthesized).
    const envelope = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}, 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0' } };
    const discover = await answerRelayRpc(handler, {
      type: 'rpc', id: '1', protocolVersion: '2026-07-28',
      body: JSON.stringify({ jsonrpc: '2.0', id: 'd1', method: 'server/discover', params: { _meta: envelope } }),
    }, { stateDir: fx.config.stateDir });
    assert.equal(discover.status, 200);
    assert.ok(JSON.parse(discover.body).result.supportedVersions.includes('2026-07-28'));

    // 3. Incoming mismatched Mcp-Method is preserved and rejected (-32020) rather than overwritten.
    const mismatch = await answerRelayRpc(handler, {
      type: 'rpc', id: '2', protocolVersion: '2026-07-28', mcpMethod: 'tools/list',
      body: JSON.stringify({ jsonrpc: '2.0', id: 'c1', method: 'tools/call', params: { name: 'get_capabilities', arguments: {}, _meta: envelope } }),
    }, { stateDir: fx.config.stateDir });
    assert.equal(mismatch.status, 400);
    assert.equal(JSON.parse(mismatch.body).error.code, -32020);

    // 4. Slow / streaming response (subscriptions/listen SSE) aborts & cancels cleanly at timeoutMs.
    let streamCancelled = false;
    let signalAborted = false;
    const hangingHandler = {
      fetch: async (req: Request) => {
        req.signal.addEventListener('abort', () => { signalAborted = true; }, { once: true });
        return new Response(new ReadableStream({
          start(controller) { controller.enqueue(new TextEncoder().encode(': keepalive\n\n')); },
          cancel() { streamCancelled = true; },
        }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
      },
    };
    const began = Date.now();
    await assert.rejects(
      answerRelayRpc(hangingHandler, { type: 'rpc', id: '3', body: '{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen"}' }, { timeoutMs: 40 }),
      /timed out/i,
    );
    assert.ok(Date.now() - began < 1_000);
    assert.equal(signalAborted, true);
    assert.equal(streamCancelled, true);

    // 5. Log rotation when relay-refused.log exceeds 1 MiB.
    const logPath = join(fx.config.stateDir, 'relay-refused.log');
    writeFileSync(logPath, 'x'.repeat(1_048_600));
    await answerRelayRpc(handler, { type: 'rpc', id: '4', body: '{bad json' }, { stateDir: fx.config.stateDir });
    assert.equal(existsSync(`${logPath}.1`), true);
    assert.ok(readFileSync(logPath, 'utf8').length < 1_000);
  } finally {
    await handler.close();
    ledger.close();
    fx.cleanup();
  }
});

test('startRelayClient detects half-open WebSocket via missed pong and reconnects', async () => {
  const fx = fixture();
  const ledger = new Ledger(fx.config.stateDir);
  const policy = new ExecutionPolicy(fx.config);
  writeFileSync(join(fx.config.stateDir, DEVICE_TOKEN_FILE), 'a'.repeat(64));
  fx.config.remote = {
    relayUrl: 'https://relay.example',
    readRoots: [fx.input], writeRoots: [fx.output], allowedKinds: ['verify_file'],
    interactive: { sessions: false, commands: [], git: false, memory: false, browser: false, computer: false, bridge: false },
  };

  const instances: FakeSocket[] = [];
  class FakeSocket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSING = 2;
    readonly CLOSED = 3;
    readyState = 0;
    sent: string[] = [];
    closedArgs?: { code?: number; reason?: string };
    autoPong = false;

    constructor() {
      super();
      instances.push(this);
      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.dispatchEvent(new Event('open'));
      }, 5);
    }

    send(data: string): void {
      this.sent.push(data);
      if (data === 'ping' && this.autoPong) {
        setTimeout(() => {
          if (this.readyState === 1) this.dispatchEvent(new MessageEvent('message', { data: 'pong' }));
        }, 2);
      }
    }

    close(code?: number, reason?: string): void {
      if (this.readyState >= 2) return;
      this.closedArgs = { code, reason };
      this.readyState = 3;
      this.dispatchEvent(new Event('close'));
    }
  }

  const states: boolean[] = [];
  const client = startRelayClient(fx.config, ledger, policy, () => undefined, (c) => states.push(c), undefined, {
    pingIntervalMs: 25,
    pongTimeoutMs: 20,
    WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
  });
  try {
    const deadline = Date.now() + 2_000;
    while (instances.length < 1 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    // First socket never responds with pong; watchdog must close it and transition connected() to false.
    while ((!instances[0]?.closedArgs || states.length < 2) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    assert.ok(instances[0]!.sent.includes('ping'));
    assert.ok(instances[0]!.closedArgs, 'half-open socket closed after missed pong');
    assert.deepEqual(states.slice(0, 2), [true, false]);

    // Second socket answers pongs and stays connected.
    while (instances.length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    instances[1]!.autoPong = true;
    while (states.length < 3 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(client.connected(), true);
  } finally {
    await client.close();
    ledger.close();
    fx.cleanup();
  }
});

test('HubHealth prevents unhandled rejection after timeout and refresh bypasses stale pending', async () => {
  let unhandled = 0;
  const onUnhandled = () => { unhandled += 1; };
  process.on('unhandledRejection', onUnhandled);
  try {
    let calls = 0;
    const health = new HubHealth({
      names: () => ['slow'],
      describe: () => [{ name: 'slow', transport: 'stdio', allowedTools: ['a'], connected: false }],
      advertisedTools: async () => {
        calls += 1;
        if (calls === 1) {
          await new Promise((r) => setTimeout(r, 70));
          throw new Error('late failure after timeout');
        }
        return ['a'];
      },
    }, { timeoutMs: 20, cacheMs: 10_000 });

    const firstPromise = health.check(false);
    // Immediate refresh=true must start a fresh probe rather than returning the stale pending one.
    const refreshed = await health.check(true);
    const first = await firstPromise;
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(calls, 2);
    assert.equal(first.servers[0]?.reachable, false);
    assert.equal(refreshed.servers[0]?.reachable, true);
    assert.equal(unhandled, 0);
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }
});

test('hub drops a terminated session without replaying a tool call', async () => {
  const hub = new McpHub([{ name: 'editor', transport: 'http', url: 'http://127.0.0.1:3333/mcp', allowedTools: ['edit'], }]);
  let invocations = 0;
  let closes = 0;
  const client = {
    listTools: async () => ({ tools: [{ name: 'edit' }] }),
    callTool: async () => { invocations += 1; throw new Error('Session terminated'); },
    close: async () => { closes += 1; },
  } as unknown as Client;
  (hub as unknown as { clients: Map<string, Promise<Client>> }).clients.set('editor', Promise.resolve(client));
  await assert.rejects(hub.callTool('editor', 'edit', { text: 'once' }), /Session terminated/);
  assert.equal(invocations, 1);
  assert.equal(closes, 1);
  assert.equal(hub.describe()[0]?.connected, false);
});

test('mcp-http accepts query params, reports onerror, and closes cleanly with open SSE streams', async () => {
  const fx = fixture();
  const ledger = new Ledger(fx.config.stateDir);
  const events = new AgentEvents();
  const seenErrors: Error[] = [];
  const server = await startLocalMcpHttp(fx.config, ledger, new ExecutionPolicy(fx.config), undefined, events, undefined, {
    onerror: (error) => seenErrors.push(error),
  });
  const port = (server.address() as { port: number }).port;
  const mcpToken = readFileSync(join(fx.config.stateDir, 'mcp-local.token'), 'utf8').trim();
  const uiToken = readFileSync(join(fx.config.stateDir, UI_EVENTS_TOKEN_FILE), 'utf8').trim();
  const sseAbort = new AbortController();
  const subAbort = new AbortController();
  try {
    // 1. Query params on /mcp?... are accepted.
    const queryReply = await fetch(`http://127.0.0.1:${port}/mcp?trace=1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${mcpToken}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(queryReply.status, 200);

    // 2. onerror captures SDK errors.
    const badReply = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', authorization: `Bearer ${mcpToken}` },
      body: '{}',
    });
    assert.equal(badReply.status, 415);
    assert.ok(seenErrors.length >= 1);

    // 3. Open /events SSE stream + 2026-07-28 subscriptions/listen SSE stream must not hang server.close().
    const eventsStream = await fetch(`http://127.0.0.1:${port}/events`, {
      headers: { authorization: `Bearer ${uiToken}` },
      signal: sseAbort.signal,
    });
    assert.equal(eventsStream.status, 200);

    const envelope = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
    const subStream = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${mcpToken}`,
        'mcp-protocol-version': '2026-07-28', 'mcp-method': 'subscriptions/listen',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'sub1', method: 'subscriptions/listen', params: { _meta: envelope } }),
      signal: subAbort.signal,
    });
    assert.equal(subStream.status, 200);

    const closed = await Promise.race([
      new Promise<boolean>((resolve) => server.close(() => resolve(true))),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2_000)),
    ]);
    assert.equal(closed, true, 'HTTP server closed without hanging on open SSE streams');
  } finally {
    sseAbort.abort();
    subAbort.abort();
    ledger.close();
    fx.cleanup();
  }
});

test('SessionService rollback pre-checks blobs and withLock normalizes win32 workspace keys', async () => {
  const fx = fixture();
  const policy = new ExecutionPolicy(fx.config);
  const benches = createWorkbenches(fx.config, policy);
  const sessions = benches.local.sessions!;
  try {
    const file = join(fx.input, 'tracked.txt');
    writeFileSync(file, 'initial');
    const session = sessions.open({ workspace: fx.input });
    await sessions.write(session.id, 'tracked.txt', 'first-edit');
    const cp = sessions.checkpoint(session.id, 'cp1');
    await sessions.write(session.id, 'tracked.txt', 'second-edit');
    await sessions.write(session.id, 'extra.txt', 'extra-edit');

    // Remove the blobs directory to simulate missing pre-image blob for second-edit.
    rmSync(join(fx.config.stateDir, 'sessions', session.id, 'blobs'), { recursive: true, force: true });
    await assert.rejects(sessions.rollback(session.id, { checkpointId: Number(cp.id) }), /missing pre-image blob/);
    // Neither disk files nor DB undone state were partially mutated.
    assert.equal(readFileSync(file, 'utf8'), 'second-edit');
    assert.equal(readFileSync(join(fx.input, 'extra.txt'), 'utf8'), 'extra-edit');

    // Case-insensitive lock key on win32 serializes writes across differing path casing.
    const lockMap = (sessions as unknown as { locks: Map<string, Promise<unknown>> }).locks;
    const upper = fx.input.toUpperCase();
    const lower = fx.input.toLowerCase();
    let active = 0; let overlap = false;
    const withLock = (sessions as unknown as { withLock<T>(ws: string, fn: () => Promise<T>): Promise<T> }).withLock.bind(sessions);
    await Promise.all([
      withLock(upper, async () => { active += 1; await new Promise((r) => setTimeout(r, 20)); overlap ||= active > 1; active -= 1; }),
      withLock(lower, async () => { active += 1; await new Promise((r) => setTimeout(r, 20)); overlap ||= active > 1; active -= 1; }),
    ]);
    if (process.platform === 'win32') assert.equal(overlap, false);
    assert.equal(lockMap.size, 0);
  } finally {
    await benches.close();
    fx.cleanup();
  }
});

test('mcp-server get_result handles non-JSON results, exposes skills/orchestrator flags, and workbench.close closes desktopCaller', async () => {
  const fx = fixture();
  fx.config.computerUse = { enabled: true, allowedApps: ['notepad.exe'] };
  const ledger = new Ledger(fx.config.stateDir);
  const policy = new ExecutionPolicy(fx.config);
  const benches = createWorkbenches(fx.config, policy);
  let benchesClosed = false;
  try {
    assert.ok(benches.local.orchestrator, 'orchestrator created when computerUse is enabled');
    // Force lazy creation of the desktopCaller in-process MCP client/server pair without launching DesktopHost.
    const caller = (benches.local.orchestrator as unknown as { options: { caller: { tools(): Promise<string[]>; close?: () => Promise<void> } } }).options.caller;
    let callerCloseCount = 0;
    const origClose = caller.close?.bind(caller);
    if (origClose) {
      caller.close = async () => {
        callerCloseCount += 1;
        await origClose();
      };
    }
    const offeredTools = await caller.tools();
    assert.ok(offeredTools.includes('computer_windows'));

    const handler = createMcpHandler(() => createNasMcpServer(ledger, policy, { config: fx.config, workbench: benches.local }));
    const id = ledger.submit({ kind: 'verify_file', source: join(fx.input, 'x.txt') });
    ledger.claim();
    ledger.finish(id, 'succeeded', 'not-valid-json{', null);

    const envelope = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
    const call = async (method: string, params: Record<string, unknown>) => {
      const res = await handler.fetch(new Request('http://127.0.0.1/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json', accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2026-07-28', 'mcp-method': method,
          ...(typeof params.name === 'string' ? { 'mcp-name': params.name } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: envelope } }),
      }));
      return JSON.parse(await res.text());
    };

    const badResult = await call('tools/call', { name: 'get_result', arguments: { id } });
    assert.equal(badResult.result.isError, true);

    const caps = await call('tools/call', { name: 'get_capabilities', arguments: {} });
    const parsedCaps = JSON.parse(caps.result.content[0].text);
    assert.equal(parsedCaps.interactive.skills, true);
    assert.equal(parsedCaps.interactive.orchestrator, true);
    await handler.close();

    await benches.close();
    benchesClosed = true;
    assert.equal(callerCloseCount, 1, 'workbench.close invoked desktopCaller.close()');
  } finally {
    if (!benchesClosed) await benches.close();
    ledger.close();
    fx.cleanup();
  }
});

test('memoizedShutdown awaits in-flight teardown on concurrent calls and startRelayClient catches rpc_result send errors', async () => {
  // (a) Concurrent shutdown() calls share the same in-flight promise instead of returning early.
  let runs = 0;
  let finished = false;
  let releaseTeardown: (() => void) | undefined;
  const shutdown = memoizedShutdown(async () => {
    runs += 1;
    await new Promise<void>((resolve) => { releaseTeardown = resolve; });
    finished = true;
  });
  const firstCall = shutdown();
  const secondCall = shutdown();
  assert.equal(runs, 1);
  assert.equal(finished, false);
  let secondSettledEarly = false;
  void secondCall.then(() => { secondSettledEarly = !finished; });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(secondSettledEarly, false, 'concurrent caller must wait for in-flight teardown');
  releaseTeardown?.();
  await Promise.all([firstCall, secondCall]);
  assert.equal(finished, true);
  assert.equal(secondSettledEarly, false);

  // (b) Throwing inside current.send() when delivering rpc_result triggers dropped() with zero unhandled rejections.
  let unhandled = 0;
  const onUnhandled = () => { unhandled += 1; };
  process.on('unhandledRejection', onUnhandled);
  const fx = fixture();
  const ledger = new Ledger(fx.config.stateDir);
  const policy = new ExecutionPolicy(fx.config);
  writeFileSync(join(fx.config.stateDir, DEVICE_TOKEN_FILE), 'b'.repeat(64));
  fx.config.remote = {
    relayUrl: 'https://relay.example',
    readRoots: [fx.input], writeRoots: [fx.output], allowedKinds: ['verify_file'],
    interactive: { sessions: false, commands: [], git: false, memory: false, browser: false, computer: false, bridge: false },
  };

  const sockets: ThrowingSocket[] = [];
  class ThrowingSocket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSING = 2;
    readonly CLOSED = 3;
    readyState = 0;
    throwOnResult = true;

    constructor() {
      super();
      if (sockets.length === 0) {
        sockets.push(this);
        setTimeout(() => {
          if (this.readyState !== 0) return;
          this.readyState = 1;
          this.dispatchEvent(new Event('open'));
        }, 5);
      }
    }

    send(data: string): void {
      if (this.throwOnResult && data.includes('"rpc_result"')) {
        throw new Error('WebSocket broken mid-send');
      }
    }

    close(): void {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      this.dispatchEvent(new Event('close'));
    }
  }

  const states: boolean[] = [];
  const client = startRelayClient(fx.config, ledger, policy, () => undefined, (c) => states.push(c), undefined, {
    pingIntervalMs: 60_000,
    WebSocketImpl: ThrowingSocket as unknown as typeof WebSocket,
  });
  try {
    const deadline = Date.now() + 2_000;
    while (!client.connected() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    sockets[0]!.dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify({ type: 'rpc', id: 'r1', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) }),
    }));
    while (client.connected() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(client.connected(), false, 'throwing send() transitioned socket to disconnected via dropped()');
    assert.deepEqual(states.slice(0, 2), [true, false]);
    assert.equal(unhandled, 0, 'no unhandled promise rejection on throwing send()');
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
    await client.close();
    ledger.close();
    fx.cleanup();
  }
});
