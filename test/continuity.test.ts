import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { RoutedDesktopHost } from '../src/host-lanes.js';
import { ExpectationSchema, TaskOrchestrator, type DesktopCaller, type ToolReply } from '../src/orchestrator.js';
import { answerRelayRpc } from '../src/relay-client.js';
import { clearStop, setStop } from '../src/desktop-guard.js';
import { Failure, describeFailure } from '../src/resilience.js';
import { openStore } from '../src/store.js';

const reply = (value: unknown, isError = false): ToolReply => ({ isError, content: [{ type: 'text', text: JSON.stringify(value) }] });
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
type Step = { index: number; status: string; attempts?: number; via?: string; dispatched?: boolean; error?: string; errorCode?: string; operationId?: string };
type Report = { taskId: string; status: string; error?: string; steps: Step[] };

// A stand-in for scripts/desktop-host.ps1 plus the application it drives. The "application" is a JSON file shared by both workers, so what a step did survives
// the death of the worker that did it. Flags in that file make the next call hang, die, or apply its effect and then hang (an ambiguous completion).
const FAKE_HOST = `
const readline = require('node:readline');
const fs = require('node:fs');
const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const load = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (file, state) => {
  const next = file + '.' + process.pid + '.next';
  fs.writeFileSync(next, JSON.stringify(state));
  fs.renameSync(next, file);
};
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { rid, action, args } = JSON.parse(line);
  if (action === 'ping') return out({ rid, ok: true, result: { pong: true, pid: process.pid } });
  const state = args.file ? load(args.file) : { text: '', applied: [], flags: {} };
  const consume = (flag) => { const on = state.flags[flag]; if (on === 'once') { delete state.flags[flag]; save(args.file, state); } return Boolean(on); };
  const ok = (result) => out({ rid, ok: true, result: { pid: process.pid, ...result } });
  if (action === 'uia_find') { if (consume('hangFind')) return; return setTimeout(() => ok({ found: true }), args.ms ?? 1); }
  if (action === 'uia_act') {
    if (consume('dieAct')) process.exit(3);
    if (consume('hangAct')) return;
    state.text += args.text; state.applied.push('uia:' + args.text); save(args.file, state);
    if (consume('hangAfterApply')) return;
    return ok({ done: true });
  }
  if (action === 'input') { state.text += args.text; state.applied.push('io:' + args.text); save(args.file, state); return ok({ done: true }); }
  if (action === 'windows') return ok({ windows: [{ handle: 1, app: 'Premiere.exe', title: 'Doc: ' + state.text }] });
  if (action === 'capture') return ok({ captureId: 'cap' + Date.now() });
  return out({ rid, ok: false, error: 'unexpected ' + action });
});
`;

const dirs: string[] = [];
test.after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

function world(flags: Record<string, unknown> = {}, cooldownMs = 300) {
  const dir = mkdtempSync(join(tmpdir(), 'nas-continuity-')); dirs.push(dir);
  const script = join(dir, 'host.cjs'); writeFileSync(script, FAKE_HOST);
  const file = join(dir, 'app.json'); writeFileSync(file, JSON.stringify({ text: '', applied: [], flags }));
  const host = new RoutedDesktopHost({ command: process.execPath, args: [script] }, { startTimeoutMs: 10_000, defaultTimeoutMs: 300 }, { cooldownMs, maxCooldownMs: cooldownMs * 2 });
  const stateDir = join(dir, 'state');
  const db = openStore(stateDir);
  const setFlags = (next: Record<string, unknown>) => {
    const s = JSON.parse(readFileSync(file, 'utf8')); s.flags = next;
    const staged = file + '.flags.next'; writeFileSync(staged, JSON.stringify(s)); renameSync(staged, file);
  };
  const app = () => JSON.parse(readFileSync(file, 'utf8')) as { text: string; applied: string[] };
  const calls: string[] = [];
  const caller: DesktopCaller = {
    tools: async () => ['desktop_find', 'desktop_element', 'desktop_input', 'desktop_apps', 'desktop_capture'],
    call: async (name, args) => {
      calls.push(name);
      try {
        switch (name) {
          case 'desktop_find': return reply(await host.request('uia_find', { file, ...args }));
          case 'desktop_element': return reply(await host.request('uia_act', { file, ...args }));
          case 'desktop_input': return reply(await host.request('input', { file, ...args }));
          case 'desktop_apps': return reply(await host.request('windows', { file }));
          case 'desktop_capture': return reply(await host.request('capture', { file }));
          default: throw new Error(`no tool ${name}`);
        }
      } catch (error) { return reply(describeFailure(error), true); }
    },
  };
  const made: TaskOrchestrator[] = [];
  const orchestrator = (c: DesktopCaller = caller) => { const o = new TaskOrchestrator({ db, origin: 'local', stateDir, caller: c, pollMs: 10, retryBaseMs: 20 }); made.push(o); return o; };
  const cleanup = async () => { for (const o of made) { await Promise.race([o.idle().catch(() => undefined), sleep(2_000)]); o.close(); } host.stop(true); db.close(); };
  return { host, file, db, stateDir, caller, calls, setFlags, app, orchestrator, cleanup };
}

const typeStep = (extra: Record<string, unknown> = {}) => ({ id: 'type', tool: 'desktop_element', args: { op: 'type', text: 'abc', window: 1 }, ...extra });
const titleHas = { type: 'window', app: 'Premiere.exe', title: 'abc' };

test('a failure says whether anything reached the target, and tells the caller what to do next', () => {
  const body = describeFailure(new Failure('target_unresponsive', 'paused', { retryAfterMs: 500, dispatched: false }));
  assert.equal(body.dispatched, false);
  assert.match(body.recovery ?? '', /retry/i);
  assert.equal(describeFailure(new Failure('target_unresponsive', 'did not answer')).dispatched, undefined, 'unknown stays unknown');
  assert.equal(describeFailure(new Failure('cancelled', 'stopped', { recoverable: false })).recovery, undefined, 'nothing to recover from a cancellation');
  assert.equal(describeFailure(new Error('plain')).recovery, undefined);
});

test('a read-only step on a hung UIA worker is retried by itself on a fresh worker; the other lane keeps answering', async () => {
  const w = world();
  try {
    await w.host.request('uia_find', { file: w.file }); await w.host.request('capture', { file: w.file }); // both workers are running, so only the hang is measured
    w.setFlags({ hangFind: 'once' });
    const o = w.orchestrator();
    const started = o.start({ steps: [{ tool: 'desktop_find', args: { window: 1 } }] }, 8);
    await sleep(100);
    const t0 = Date.now(); await w.host.request('capture', { file: w.file });
    assert.ok(Date.now() - t0 < 200, 'a picture did not wait for the hung UIA call');
    const done = (await started).report as Report;
    assert.equal(done.status, 'succeeded', JSON.stringify(done));
    assert.equal(done.steps[0]!.attempts, 2);
  } finally { await w.cleanup(); }
});

test('an ambiguous completion is reconciled against the application: it did happen, so nothing is replayed and the task goes on', async () => {
  const w = world({ hangAfterApply: 'once' });
  try {
    const o = w.orchestrator();
    const done = (await o.start({ steps: [typeStep({ expect: [titleHas] }), { tool: 'desktop_capture' }] }, 8)).report as Report;
    assert.equal(done.status, 'succeeded', JSON.stringify(done));
    assert.deepEqual(w.app().applied, ['uia:abc'], 'applied exactly once');
    assert.equal(done.steps[0]!.via, 'reconciled');
    assert.equal(done.steps[0]!.attempts, 1);
  } finally { await w.cleanup(); }
});

test('when the declared fallback engine can do it and the UIA engine did not, the task completes through the fallback, once', async () => {
  const w = world({ hangAct: 'always' });
  try {
    const o = w.orchestrator();
    const done = (await o.start({ steps: [typeStep({ expect: [titleHas], fallback: { tool: 'desktop_input', args: { text: 'abc' } } })] }, 8)).report as Report;
    assert.equal(done.status, 'succeeded', JSON.stringify(done));
    assert.deepEqual(w.app().applied, ['io:abc']);
    assert.equal(done.steps[0]!.via, 'fallback');
  } finally { await w.cleanup(); }
});

test('without a way to check, an ambiguous state-changing step is interrupted: retry is refused until acknowledged, skip never replays', async () => {
  const w = world({ hangAfterApply: 'once' });
  try {
    const o = w.orchestrator();
    const stopped = (await o.start({ steps: [typeStep(), { tool: 'desktop_capture' }] }, 8)).report as Report;
    assert.equal(stopped.status, 'interrupted', JSON.stringify(stopped));
    assert.match(stopped.error ?? '', /could not be reconciled|may already have taken effect/);
    await assert.rejects(o.continue(stopped.taskId, { resume: 'retry' }, 0), /acknowledgeReplay/);
    const done = (await o.continue(stopped.taskId, { resume: 'skip' }, 8)).report as Report;
    assert.equal(done.status, 'succeeded');
    assert.deepEqual(w.app().applied, ['uia:abc'], 'never replayed');
  } finally { await w.cleanup(); }
});

test('a call refused before it was sent (open breaker) is safe to repeat even for a state-changing step, and is repeated by itself', async () => {
  const w = world({ hangFind: 'once' }, 2500); // long enough that a loaded machine still finds the breaker open at the first attempt
  try {
    await w.host.request('uia_find', { file: w.file, window: 1 }).catch(() => undefined); // the hang opens the breaker of that window's application on the UIA lane
    const o = w.orchestrator();
    const done = (await o.start({ steps: [typeStep()] }, 8)).report as Report;
    assert.equal(done.status, 'succeeded', JSON.stringify(done));
    assert.deepEqual(w.app().applied, ['uia:abc'], 'applied once, after the pause');
    assert.ok((done.steps[0]!.attempts ?? 0) >= 2);
  } finally { await w.cleanup(); }
});

test('a worker that dies in the middle of a plan: the task is interrupted, found again after a reconnect, and finished from where it stopped', async () => {
  const w = world({ dieAct: 'once' });
  try {
    const first = w.orchestrator();
    const stopped = (await first.start({ steps: [{ tool: 'desktop_find', args: { window: 1 } }, typeStep({ expect: [titleHas] }), { tool: 'desktop_capture' }] }, 8)).report as Report;
    assert.equal(stopped.status, 'interrupted', JSON.stringify(stopped));
    assert.equal(stopped.steps[0]!.status, 'succeeded');
    assert.match(stopped.steps[1]!.error ?? '', /./);
    // a new connection (a new orchestrator over the same database) finds the task
    const second = w.orchestrator();
    const listed = second.list().find((task) => task.taskId === stopped.taskId);
    assert.ok(listed, 'discoverable after reconnecting');
    assert.equal(listed!.status, 'interrupted');
    assert.equal(listed!.needsAction, true);
    assert.match(String(listed!.error ?? ''), /resume|acknowledgeReplay/);
    const done = (await second.continue(stopped.taskId, { resume: 'retry', acknowledgeReplay: true }, 8)).report as Report;
    assert.equal(done.status, 'succeeded', JSON.stringify(done));
    assert.deepEqual(w.app().applied, ['uia:abc'], 'the step that died before applying ran once');
    assert.equal(done.steps[0]!.attempts, 1, 'finished steps were not run again');
  } finally { await w.cleanup(); }
});

test('after a daemon restart a task that only observes resumes by itself; one that could change something waits for the client', async () => {
  const w = world();
  try {
    const hangs: (() => void)[] = [];
    const dying: DesktopCaller = { tools: w.caller.tools, call: (name, args) => (name === 'desktop_apps' && hangs.length === 0 ? new Promise<ToolReply>(() => hangs.push(() => undefined)) : w.caller.call(name, args)) };
    const before = w.orchestrator(dying);
    const observe = (await before.start({ steps: [{ tool: 'desktop_capture' }, { tool: 'desktop_apps' }, { tool: 'desktop_capture' }] }, 0)).report as Report;
    while (hangs.length === 0) await sleep(10);
    // the daemon dies: no close(); a new process opens the same database
    const after = w.orchestrator();
    await after.idle();
    const resumed = (await after.status(observe.taskId)).report as Report;
    assert.equal(resumed.status, 'succeeded', JSON.stringify(resumed));
    assert.equal(resumed.steps[0]!.attempts, 1);
    assert.equal(resumed.steps[1]!.attempts, 2);
  } finally { await w.cleanup(); }
});

test('a duplicate of a running start (same idempotencyKey, even at the same instant) is one task and one effect', async () => {
  const w = world();
  try {
    const o = w.orchestrator();
    const plan = { steps: [typeStep()] };
    const [a, b] = await Promise.all([o.start(plan, 8, { idempotencyKey: 'dup-1' }), o.start(plan, 8, { idempotencyKey: 'dup-1' })]);
    const id = (a.report as Report).taskId;
    assert.equal(id, (b.report as Report).taskId);
    await o.idle();
    const final = (await o.status(id)).report as Report;
    assert.equal(final.status, 'succeeded', JSON.stringify(final));
    assert.deepEqual(w.app().applied, ['uia:abc']);
  } finally { await w.cleanup(); }
});

test('the relay giving up on a request does not stop the task: the client gets the ids to find it again, and it finishes exactly once', async () => {
  const w = world();
  const o = w.orchestrator();
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'continuity', version: '1.0.0' });
    server.registerTool('desktop_task_start', { description: 'start', inputSchema: z.object({}) }, async () => {
      const out = await o.start({ steps: [{ tool: 'desktop_find', args: { window: 1 }, waitMs: 700 }, typeStep()] }, 5, { idempotencyKey: 'relay-1' });
      return { content: [{ type: 'text', text: JSON.stringify(out.report) }] };
    });
    return server;
  });
  const envelope = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}, 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' } };
  try {
    const answer = await answerRelayRpc(handler, { type: 'rpc', id: 'relay-77', protocolVersion: '2026-07-28',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'desktop_task_start', arguments: {}, _meta: envelope } }) }, { timeoutMs: 300, stateDir: w.stateDir });
    const detail = JSON.parse((JSON.parse(answer.body) as { result: { content: { text: string }[] } }).result.content[0]!.text) as { code: string; operationId: string; next: string };
    assert.equal(detail.code, 'transport_timeout');
    assert.equal(detail.operationId, 'relay-77');
    assert.match(detail.next, /desktop_task_status/);
    assert.match(detail.next, /idempotencyKey/);
    // the "reconnected" client finds the task by listing, and it is running or done, never lost
    const task = o.list()[0]!;
    assert.ok(['running', 'succeeded'].includes(String(task.status)), String(task.status));
    await o.idle();
    assert.equal(((await o.status(String(task.taskId))).report as Report).status, 'succeeded');
    assert.deepEqual(w.app().applied, ['uia:abc'], 'the abandoned request did not run the plan twice, nor kill it');
    // and the client's retry of the same request returns that task instead of a second one
    const again = (await o.start({ steps: [{ tool: 'desktop_find', args: { window: 1 }, waitMs: 700 }, typeStep()] }, 0, { idempotencyKey: 'relay-1' })).report as Report;
    assert.equal(again.taskId, String(task.taskId));
  } finally { await handler.close().catch(() => undefined); await w.cleanup(); }
});

test('the fallback is under the same rules: an approval requested by the fallback pauses the task, and continuing with it runs the fallback once', async () => {
  const calls: string[] = [];
  const caller: DesktopCaller = { tools: async () => ['desktop_element', 'desktop_input'], call: async (name, args) => {
    calls.push(name);
    if (name === 'desktop_element') return reply({ error: 'The application is paused', code: 'target_unresponsive', recoverable: true, dispatched: false, retryAfterMs: 5 }, true);
    return args.approvalId ? reply({ done: true }) : reply({ error: 'approval_required', approvalId: '11111111-1111-4111-8111-111111111111' }, true);
  } };
  const w = world();
  try {
    const o = w.orchestrator(caller);
    const paused = (await o.start({ steps: [{ tool: 'desktop_element', args: { op: 'type', text: 'x' }, fallback: { tool: 'desktop_input', args: { text: 'x' } } }] }, 8)).report as Report;
    assert.equal(paused.status, 'waiting_approval', JSON.stringify(paused));
    const done = (await o.continue(paused.taskId, { approvalId: '11111111-1111-4111-8111-111111111111' }, 8)).report as Report;
    assert.equal(done.status, 'succeeded', JSON.stringify(done));
    assert.deepEqual(calls.filter((c) => c === 'desktop_input').length, 2, 'asked, then approved and run');
    assert.equal(done.steps[0]!.via, 'fallback');
  } finally { await w.cleanup(); }
});

test('a plan may declare a fallback only with a desktop tool of the connection, and never with the orchestrator or the stop', async () => {
  const w = world();
  try {
    const o = w.orchestrator();
    await assert.rejects(o.start({ steps: [{ tool: 'desktop_find', fallback: { tool: 'desktop_task_cancel' } }] }, 0), /fallback/);
    await assert.rejects(o.start({ steps: [{ tool: 'desktop_find', fallback: { tool: 'shell_run' } }] }, 0), /fallback/);
    await assert.rejects(o.start({ steps: [{ tool: 'desktop_find', fallback: { tool: 'desktop_input', args: { approvalId: '11111111-1111-4111-8111-111111111111' } } }] }, 0), /approvalId/);
  } finally { await w.cleanup(); }
});


test('a window expectation can name an application whose executable has spaces in its name (Adobe Premiere Pro.exe), and still refuses path-like names', () => {
  assert.equal(ExpectationSchema.safeParse({ type: 'window', app: 'Adobe Premiere Pro.exe' }).success, true);
  assert.equal(ExpectationSchema.safeParse({ type: 'window', app: 'Figma.exe' }).success, true);
  for (const app of ['..\\evil.exe', 'C:\\Windows\\x.exe', ' leading.exe', 'a/b.exe']) assert.equal(ExpectationSchema.safeParse({ type: 'window', app }).success, false, app);
});

test('the emergency stop beats salvage: with the stop set, neither a reconcile result nor a declared fallback lets the task go on', async () => {
  const w = world();
  const calls: string[] = [];
  const caller: DesktopCaller = { tools: async () => ['desktop_element', 'desktop_input', 'desktop_apps'], call: async (name) => {
    calls.push(name);
    if (name === 'desktop_element') { setStop(w.stateDir, 'test', 'test'); return reply({ error: 'did not answer', code: 'target_unresponsive', recoverable: true }, true); }
    if (name === 'desktop_apps') return reply({ windows: [] });
    return reply({ done: true });
  } };
  try {
    const o = w.orchestrator(caller);
    const done = (await o.start({ steps: [typeStep({ expect: [titleHas], fallback: { tool: 'desktop_input', args: { text: 'abc' } } })] }, 8)).report as Report;
    assert.equal(done.status, 'stopped', JSON.stringify(done));
    assert.equal(calls.includes('desktop_input'), false, 'the fallback never ran');
  } finally { clearStop(w.stateDir); await w.cleanup(); }
});

test('a step that declares replayIfAbsent is reconciled and, when the application shows the change is absent, replayed once by itself: the task completes with no client round trip', async () => {
  const w = world({ dieAct: 'once' });
  try {
    const o = w.orchestrator();
    const done = (await o.start({ steps: [typeStep({ expect: [titleHas], replayIfAbsent: true }), { tool: 'desktop_capture' }] }, 8)).report as Report;
    assert.equal(done.status, 'succeeded', JSON.stringify(done));
    assert.deepEqual(w.app().applied, ['uia:abc'], 'applied exactly once');
    assert.equal(done.steps[0]!.attempts, 2);
  } finally { await w.cleanup(); }
});

test('replayIfAbsent replays at most once: a step that dies again is interrupted for the client, never looped', async () => {
  const w = world({ dieAct: 'always' });
  try {
    const o = w.orchestrator();
    const stopped = (await o.start({ steps: [typeStep({ expect: [titleHas], replayIfAbsent: true })] }, 8)).report as Report;
    assert.equal(stopped.status, 'interrupted', JSON.stringify(stopped));
    assert.equal(stopped.steps[0]!.attempts, 2);
    assert.deepEqual(w.app().applied, []);
  } finally { await w.cleanup(); }
});

test('replayIfAbsent is refused unless the state can be checked again: it needs window or text expectations and no expectation on the result', async () => {
  const w = world();
  try {
    const o = w.orchestrator();
    await assert.rejects(o.start({ steps: [typeStep({ replayIfAbsent: true })] }, 0), /replayIfAbsent/);
    await assert.rejects(o.start({ steps: [typeStep({ replayIfAbsent: true, expect: [{ type: 'result', path: 'done', equals: true }] })] }, 0), /replayIfAbsent/);
  } finally { await w.cleanup(); }
});
