import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setStop, clearStop } from '../src/desktop-guard.js';
import { TaskOrchestrator, type DesktopCaller, type ToolReply } from '../src/orchestrator.js';
import { effectOf } from '../src/resilience.js';
import { openStore } from '../src/store.js';

const reply = (value: unknown, isError = false): ToolReply => ({ isError, content: [{ type: 'text', text: JSON.stringify(value) }] });
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
type Handler = (args: Record<string, unknown>, call: number) => Promise<ToolReply> | ToolReply;
type Report = { status: string; taskId: string; error?: string; next?: string; steps: { status: string; attempts?: number; error?: string; effect?: string; errorCode?: string; recoverable?: boolean; operationId?: string; fallback?: string }[] };

function caller(handlers: Record<string, Handler>) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const counts = new Map<string, number>();
  const value: DesktopCaller & { calls: typeof calls } = {
    calls,
    tools: async () => Object.keys(handlers),
    call: async (name, args) => {
      calls.push({ name, args });
      const count = (counts.get(name) ?? 0) + 1; counts.set(name, count);
      const handler = handlers[name]; if (!handler) throw new Error(`no tool ${name}`);
      return handler(args, count);
    },
  };
  return value;
}

async function withFixture(run: (fx: { root: string; stateDir: string; make: (c: DesktopCaller, extra?: { retryBaseMs?: number }) => TaskOrchestrator }) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'nas-orch-res-'));
  const stateDir = join(root, 'state');
  const db = openStore(stateDir);
  const made: TaskOrchestrator[] = [];
  try {
    await run({ root, stateDir, make: (c, extra) => { const o = new TaskOrchestrator({ db, origin: 'local', stateDir, caller: c, pollMs: 10, ...(extra ?? {}) } as never); made.push(o); return o; } });
  } finally { for (const o of made) { await o.idle().catch(() => undefined); o.close(); } db.close(); rmSync(root, { recursive: true, force: true }); }
}

const hostDown = (retryAfterMs = 5) => reply({ error: 'The desktop host did not answer capture within 8000 ms', code: 'target_unresponsive', recoverable: true, retryAfterMs, fallback: 'computer_screenshot' }, true);

test('effectOf looks inside the step of computer_act, which is where the orchestrator puts the action', () => {
  assert.equal(effectOf('computer_act', { step: { action: 'read_text' } }), 'read_only');
  assert.equal(effectOf('computer_act', { step: { action: 'type_text' } }), 'state_changing');
  assert.equal(effectOf('computer_act', { step: { action: 'close_window' } }), 'destructive');
});

test('a duplicate start with the same idempotencyKey returns the first task and runs nothing twice', async () => withFixture(async ({ make }) => {
  const c = caller({ computer_windows: () => reply({ windows: [] }) });
  const o = make(c);
  const plan = { title: 'once', steps: [{ tool: 'computer_windows' }] };
  const first = (await o.start(plan, 5, { idempotencyKey: 'req-1' })).report as Report;
  const again = (await o.start(plan, 5, { idempotencyKey: 'req-1' })).report as Report;
  assert.equal(again.taskId, first.taskId);
  assert.equal(c.calls.length, 1, 'the retried request did not run the plan again');
  const other = (await o.start(plan, 5, { idempotencyKey: 'req-2' })).report as Report;
  assert.notEqual(other.taskId, first.taskId);
  assert.equal(c.calls.length, 2);
  await assert.rejects(o.start({ title: 'different', steps: [{ tool: 'computer_windows' }, { tool: 'computer_windows' }] }, 0, { idempotencyKey: 'req-1' }), /idempotencyKey.*different plan/i);
}));

test('every step records its effect class and a unique operation id per attempt', async () => withFixture(async ({ make }) => {
  const c = caller({ computer_windows: () => reply({ windows: [] }), computer_act: () => reply({ done: true }) });
  const o = make(c);
  const done = (await o.start({ steps: [{ tool: 'computer_windows' }, { tool: 'computer_act', args: { step: { action: 'type_text', text: 'x' } } }] }, 5)).report as Report;
  assert.equal(done.status, 'succeeded');
  assert.deepEqual(done.steps.map((s) => s.effect), ['read_only', 'state_changing']);
  const ids = done.steps.map((s) => s.operationId);
  assert.ok(ids.every((id) => typeof id === 'string' && id.startsWith(`${done.taskId}:`)));
  assert.equal(new Set(ids).size, 2);
}));

test('a read-only step that fails recoverably is retried by itself with backoff, and the task goes on', async () => withFixture(async ({ make }) => {
  const c = caller({ computer_windows: (_args, call) => (call < 3 ? hostDown() : reply({ windows: [{ handle: 1 }] })), desktop_capture: () => reply({ captureId: 'x' }) });
  const o = make(c, { retryBaseMs: 10 });
  const done = (await o.start({ steps: [{ tool: 'computer_windows', evidence: { capture: false } }] }, 8)).report as Report;
  assert.equal(done.status, 'succeeded', JSON.stringify(done));
  assert.equal(c.calls.filter((call) => call.name === 'computer_windows').length, 3, 'two failures, then the answer');
  assert.equal(done.steps[0]!.attempts, 3);
}));

test('auto retries are bounded: a read-only step that keeps failing interrupts the task, it does not fail it', async () => withFixture(async ({ make }) => {
  const c = caller({ computer_windows: () => hostDown(), desktop_capture: () => reply({ captureId: 'x' }) });
  const o = make(c, { retryBaseMs: 5 });
  const stopped = (await o.start({ steps: [{ tool: 'computer_windows' }] }, 8)).report as Report;
  assert.equal(stopped.status, 'interrupted', JSON.stringify(stopped));
  assert.ok(c.calls.filter((call) => call.name === 'computer_windows').length <= 4, 'bounded');
  assert.equal(stopped.steps[0]!.errorCode, 'target_unresponsive');
  assert.equal(stopped.steps[0]!.recoverable, true);
  assert.equal(stopped.steps[0]!.fallback, 'computer_screenshot');
}));

test('a state-changing step that fails recoverably is never retried automatically: the task is interrupted for the caller to decide', async () => withFixture(async ({ make }) => {
  const c = caller({ computer_act: () => hostDown(), computer_windows: () => reply({ windows: [] }) });
  const o = make(c, { retryBaseMs: 5 });
  const stopped = (await o.start({ steps: [{ tool: 'computer_act', args: { step: { action: 'type_text', text: 'x' } } }, { tool: 'computer_windows' }] }, 8)).report as Report;
  assert.equal(stopped.status, 'interrupted');
  assert.equal(c.calls.filter((call) => call.name === 'computer_act').length, 1, 'one attempt only');
  assert.equal(stopped.steps[0]!.status, 'interrupted');
  assert.match(stopped.error ?? '', /may already have taken effect/);
}));

test('retrying an interrupted state-changing step needs acknowledgeReplay; skipping and read-only retries do not', async () => withFixture(async ({ make }) => {
  let healthy = false;
  const c = caller({ computer_act: () => (healthy ? reply({ done: true }) : hostDown()), computer_windows: () => reply({ windows: [] }) });
  const o = make(c, { retryBaseMs: 5 });
  const stopped = (await o.start({ steps: [{ tool: 'computer_act', args: { step: { action: 'type_text', text: 'x' } } }, { tool: 'computer_windows' }] }, 8)).report as Report;
  assert.equal(stopped.status, 'interrupted');
  healthy = true;
  await assert.rejects(o.continue(stopped.taskId, { resume: 'retry' }, 0), /acknowledgeReplay/);
  assert.equal(c.calls.filter((call) => call.name === 'computer_act').length, 1, 'refused before anything ran');
  const resumed = (await o.continue(stopped.taskId, { resume: 'retry', acknowledgeReplay: true }, 8)).report as Report;
  assert.equal(resumed.status, 'succeeded', JSON.stringify(resumed));
  assert.equal(c.calls.filter((call) => call.name === 'computer_act').length, 2);
  assert.equal(resumed.steps[0]!.attempts, 2);
}));

test('skip never replays the step', async () => withFixture(async ({ make }) => {
  const c = caller({ computer_act: () => hostDown(), computer_windows: () => reply({ windows: [] }) });
  const o = make(c, { retryBaseMs: 5 });
  const stopped = (await o.start({ steps: [{ tool: 'computer_act', args: { step: { action: 'type_text', text: 'x' } } }, { tool: 'computer_windows' }] }, 8)).report as Report;
  const resumed = (await o.continue(stopped.taskId, { resume: 'skip' }, 8)).report as Report;
  assert.equal(resumed.status, 'succeeded');
  assert.equal(c.calls.filter((call) => call.name === 'computer_act').length, 1);
  assert.equal(resumed.steps[0]!.status, 'skipped');
}));

test('a non-recoverable failure still fails the task, as before', async () => withFixture(async ({ make }) => {
  const c = caller({ computer_windows: () => reply({ error: 'The window does not belong to a permitted application' }, true), desktop_capture: () => reply({ captureId: 'x' }) });
  const o = make(c, { retryBaseMs: 5 });
  const done = (await o.start({ steps: [{ tool: 'computer_windows' }] }, 5)).report as Report;
  assert.equal(done.status, 'failed');
  assert.equal(c.calls.filter((call) => call.name === 'computer_windows').length, 1, 'permission errors are never retried');
}));

test('an optional step that fails recoverably is recorded and the plan goes on', async () => withFixture(async ({ make }) => {
  const c = caller({ computer_act: () => hostDown(), computer_windows: () => reply({ windows: [] }) });
  const o = make(c, { retryBaseMs: 5 });
  const done = (await o.start({ steps: [{ tool: 'computer_act', optional: true, args: { step: { action: 'type_text', text: 'x' } } }, { tool: 'computer_windows' }] }, 8)).report as Report;
  assert.equal(done.status, 'succeeded', JSON.stringify(done));
  assert.equal(done.steps[0]!.status, 'failed');
}));

test('cancelling during an automatic retry wait ends the task at once', async () => withFixture(async ({ make }) => {
  const c = caller({ computer_windows: () => hostDown(5_000), desktop_capture: () => reply({ captureId: 'x' }) });
  const o = make(c, { retryBaseMs: 5_000 });
  const started = (await o.start({ steps: [{ tool: 'computer_windows' }] }, 0)).report as Report;
  await sleep(100);
  o.cancel(started.taskId);
  const t0 = Date.now();
  await o.idle(started.taskId);
  assert.ok(Date.now() - t0 < 1_000, 'the retry wait is interruptible');
  assert.equal(((await o.status(started.taskId)).report as Report).status, 'cancelled');
}));

test('the emergency stop beats the retry loop: the task ends stopped, nothing is retried', async () => withFixture(async ({ make, stateDir }) => {
  const c = caller({ computer_windows: () => hostDown(5_000), desktop_capture: () => reply({ captureId: 'x' }) });
  const o = make(c, { retryBaseMs: 5_000 });
  const started = (await o.start({ steps: [{ tool: 'computer_windows' }] }, 0)).report as Report;
  await sleep(100);
  setStop(stateDir, 'test', 'test');
  try {
    await o.idle(started.taskId);
    assert.equal(((await o.status(started.taskId)).report as Report).status, 'stopped');
    assert.equal(c.calls.filter((call) => call.name === 'computer_windows').length, 1);
  } finally { clearStop(stateDir); }
}));

test('the approval boundary is untouched by retries: approval_required still pauses the task', async () => withFixture(async ({ make }) => {
  const c = caller({ computer_act: () => reply({ error: 'approval_required', approvalId: '11111111-1111-4111-8111-111111111111' }, true) });
  const o = make(c);
  const paused = (await o.start({ steps: [{ tool: 'computer_act', args: { step: { action: 'type_text', text: 'x' } } }] }, 5)).report as Report;
  assert.equal(paused.status, 'waiting_approval');
  assert.equal(c.calls.length, 1);
}));

test('the app closing under a step is a normal failure with its evidence, not a hang: the task fails once, no retry loop', async () => withFixture(async ({ make }) => {
  const c = caller({ computer_act: () => reply({ error: 'The window does not exist any more' }, true), desktop_capture: () => reply({ captureId: 'x' }) });
  const o = make(c, { retryBaseMs: 5 });
  const done = (await o.start({ steps: [{ tool: 'computer_act', args: { step: { action: 'type_text', window: 5, text: 'x' } } }] }, 5)).report as Report;
  assert.equal(done.status, 'failed');
  assert.equal(c.calls.filter((call) => call.name === 'computer_act').length, 1);
}));

test('a database written before this version is migrated in place: old tasks stay readable, their steps count as effect-unknown, and a replay needs the acknowledgement', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nas-orch-mig-'));
  const stateDir = join(root, 'state');
  const db = openStore(stateDir);
  db.exec('DROP TABLE IF EXISTS desktop_task_steps; DROP TABLE IF EXISTS desktop_tasks;');
  db.exec(`CREATE TABLE desktop_tasks (id TEXT PRIMARY KEY, origin TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, plan TEXT NOT NULL, next_step INTEGER NOT NULL DEFAULT 0,
      approval_id TEXT, cancel_requested INTEGER NOT NULL DEFAULT 0, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, finished_at TEXT, runner TEXT);
    CREATE TABLE desktop_task_steps (task_id TEXT NOT NULL, idx INTEGER NOT NULL, step_id TEXT, tool TEXT NOT NULL, args TEXT, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      started_at TEXT, finished_at TEXT, duration_ms INTEGER, result TEXT, window TEXT, error TEXT, approval_id TEXT, expectations TEXT NOT NULL DEFAULT '[]',
      evidence TEXT NOT NULL DEFAULT '[]', audit_ids TEXT NOT NULL DEFAULT '[]', PRIMARY KEY (task_id, idx));`);
  const plan = JSON.stringify({ title: 'old', steps: [{ tool: 'computer_act', args: { step: { action: 'type_text', text: 'x' } } }] });
  const id = '22222222-2222-4222-8222-222222222222';
  db.prepare("INSERT INTO desktop_tasks (id, origin, title, status, plan, next_step, created_at, updated_at, runner) VALUES (?, 'local', 'old', 'running', ?, 0, 'a', 'a', '999999:dead')").run(id, plan);
  db.prepare("INSERT INTO desktop_task_steps (task_id, idx, tool, status, attempts) VALUES (?, 0, 'computer_act', 'running', 1)").run(id);
  const c = caller({ computer_act: () => reply({ done: true }) });
  const o = new TaskOrchestrator({ db, origin: 'local', stateDir, caller: c, pollMs: 10 });
  try {
    const seen = (await o.status(id)).report as Report;
    assert.equal(seen.status, 'interrupted');
    await assert.rejects(o.continue(id, { resume: 'retry' }, 0), /acknowledgeReplay/);
    const resumed = (await o.continue(id, { resume: 'retry', acknowledgeReplay: true }, 5)).report as Report;
    assert.equal(resumed.status, 'succeeded');
  } finally { await o.idle().catch(() => undefined); o.close(); db.close(); rmSync(root, { recursive: true, force: true }); }
});
