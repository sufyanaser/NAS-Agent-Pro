import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DesktopHost } from '../src/desktop-host.js';
import { RoutedDesktopHost, laneOf } from '../src/host-lanes.js';
import { withBudget } from '../src/request-budget.js';
import { Failure } from '../src/resilience.js';

// A stand-in for scripts/desktop-host.ps1 (JSON lines in and out) that can hang, crash and be slow on request, and that says which process answered.
const FAKE_HOST = `
const readline = require('node:readline');
let served = 0;
const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { rid, action, args } = JSON.parse(line);
  if (action === 'ping') return out({ rid, ok: true, result: { pong: true, pid: process.pid } });
  served += 1;
  if (action === 'count') return out({ rid, ok: true, result: { served, pid: process.pid } });
  if (args.hang) return;
  if (action === 'die') process.exit(3);
  if (action === 'windows') return out({ rid, ok: true, result: { windows: [{ handle: 1, app: 'A.exe' }, { handle: 2, app: 'b.exe' }, { handle: 3, app: 'a.exe' }] } });
  if (action === 'fail') return out({ rid, ok: false, error: 'Element not found' });
  setTimeout(() => out({ rid, ok: true, result: { action, pid: process.pid, args } }), args.ms ?? 5);
});
`;

function fixture(breaker = {}, options: ConstructorParameters<typeof DesktopHost>[1] = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nas-lanes-'));
  const script = join(dir, 'host.cjs');
  writeFileSync(script, FAKE_HOST);
  const host = new RoutedDesktopHost({ command: process.execPath, args: [script] }, { startTimeoutMs: 10_000, defaultTimeoutMs: 600, ...options }, breaker);
  return { host, cleanup: () => { host.stop(true); rmSync(dir, { recursive: true, force: true }); } };
}

const timed = async <T>(work: Promise<T>): Promise<{ ms: number; value?: T; error?: unknown }> => {
  const started = Date.now();
  try { const value = await work; return { ms: Date.now() - started, value }; } catch (error) { return { ms: Date.now() - started, error }; }
};
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const isFailure = (error: unknown, code: string): error is Failure => error instanceof Failure && error.code === code;
const pidOf = (value: unknown): number => Number((value as { pid: number }).pid);

test('requests are routed: UI Automation and element input to one worker, everything else to the other', async () => {
  assert.equal(laneOf('uia_find', {}), 'uia');
  assert.equal(laneOf('uia_act', {}), 'uia');
  assert.equal(laneOf('input', { element: 'e0123456789' }), 'uia');
  assert.equal(laneOf('input', { toElement: 'e0123456789' }), 'uia');
  for (const action of ['input', 'capture', 'png', 'windows', 'launch', 'close_app', 'window_bounds', 'drop']) assert.equal(laneOf(action, { x: 1, y: 2 }), 'io', action);
  const { host, cleanup } = fixture();
  try {
    const find = await host.request<{ pid: number }>('uia_find', { window: 1 });
    const byElement = await host.request<{ pid: number }>('input', { window: 1, element: 'e0123456789' });
    const byPoint = await host.request<{ pid: number }>('input', { window: 1, x: 5, y: 5 });
    assert.equal(find.pid, byElement.pid, 'element ids live in the UI Automation worker, so input on an element goes there');
    assert.notEqual(find.pid, byPoint.pid, 'coordinate input does not depend on it');
    assert.equal(host.telemetry().starts, 2);
  } finally { cleanup(); }
});

test('a hung UI Automation call replaces only its own worker: pictures and input keep answering at once', async () => {
  const { host, cleanup } = fixture();
  try {
    const io = await host.request<{ pid: number }>('capture', { window: 2 });
    const hung = timed(host.request('uia_find', { window: 1, hang: true }));
    await sleep(100);
    const capture = await timed(host.request<{ pid: number }>('capture', { window: 2 }));
    assert.ok(!capture.error, 'the picture was taken');
    assert.ok(capture.ms < 250, `the picture did not wait for the hang (${capture.ms} ms)`);
    assert.equal(pidOf(capture.value), io.pid, 'the same io worker kept serving; it was not restarted');
    const result = await hung;
    assert.ok(isFailure(result.error, 'target_unresponsive'));
    assert.equal((result.error as Failure).recoverable, true);
    assert.equal(host.telemetry().lanes?.io?.restarts, 0);
  } finally { cleanup(); }
});

test('after a hang, calls to that application fail at once with a retry time and the permitted fallback; other applications are served', async () => {
  const { host, cleanup } = fixture({ cooldownMs: 5_000 });
  try {
    await host.request('windows'); // teaches the host that windows 1 and 3 belong to A.exe and 2 to b.exe
    const first = await timed(host.request('uia_find', { window: 1, hang: true }));
    assert.ok(isFailure(first.error, 'target_unresponsive') && first.ms >= 500);
    const again = await timed(host.request('uia_find', { window: 3 })); // another window of the same application
    assert.ok(isFailure(again.error, 'target_unresponsive'));
    assert.ok(again.ms < 100, `refused without waiting (${again.ms} ms)`);
    const refusal = again.error as Failure;
    assert.ok((refusal.retryAfterMs ?? 0) > 3_000);
    assert.match(refusal.fallback ?? '', /desktop_capture/);
    const other = await timed(host.request('uia_find', { window: 2 }));
    assert.ok(!other.error, 'a different application is not affected, and the UI Automation worker was replaced');
    const picture = await host.request('capture', { window: 1 });
    assert.ok(picture, 'a picture of the hung application is still possible');
    assert.equal(host.telemetry().breakers?.['uia:app:a.exe']?.state, 'open');
  } finally { cleanup(); }
});

test('the breaker lets one probe through after its cooldown: success closes it, another hang reopens it for longer', async () => {
  const { host, cleanup } = fixture({ cooldownMs: 300 });
  try {
    await host.request('windows');
    await host.request('uia_find', { window: 1, hang: true }).catch(() => undefined);
    assert.ok(isFailure((await timed(host.request('uia_find', { window: 1 }))).error, 'target_unresponsive'));
    await sleep(350);
    const failedProbe = await timed(host.request('uia_find', { window: 1, hang: true }));
    assert.ok(isFailure(failedProbe.error, 'target_unresponsive') && failedProbe.ms >= 500, 'the probe ran and hung');
    await sleep(350);
    assert.ok(isFailure((await timed(host.request('uia_find', { window: 1 }))).error, 'target_unresponsive'), 'the second cooldown is longer than the first');
    await sleep(350);
    const probe = await timed(host.request('uia_find', { window: 1 }));
    assert.ok(!probe.error, 'the probe succeeds once the application answers');
    assert.ok(!(await timed(host.request('uia_find', { window: 1 }))).error, 'and the breaker is closed again');
    assert.equal(host.telemetry().breakers?.['uia:app:a.exe'], undefined);
  } finally { cleanup(); }
});

test('an error answer from the worker is not a hang: the breaker stays closed', async () => {
  const { host, cleanup } = fixture();
  try {
    for (let i = 0; i < 3; i += 1) await assert.rejects(host.request('fail', { window: 1 }), /Element not found/);
    assert.ok(!(await timed(host.request('uia_find', { window: 1 }))).error);
    assert.deepEqual(host.telemetry().breakers, {});
  } finally { cleanup(); }
});

test('a crashed worker fails its call with a recoverable error, restarts on the next call, and repeated crashes back off', async () => {
  const { host, cleanup } = fixture();
  try {
    const crash = await timed(host.request('die'));
    assert.ok(isFailure(crash.error, 'host_unavailable') && (crash.error as Failure).recoverable);
    assert.ok(!(await timed(host.request('capture'))).error, 'the next call starts a new worker at once');
    await host.request('die').catch(() => undefined);
    await host.request('die').catch(() => undefined); // the first of these ended the streak that the capture above cleared
    await host.request('die').catch(() => undefined); // third failure in a row
    const refused = await timed(host.request('capture'));
    assert.ok(isFailure(refused.error, 'host_unavailable'), 'restarting is paused after repeated failures');
    assert.ok(refused.ms < 100);
    const wait = (refused.error as Failure).retryAfterMs ?? 0;
    assert.ok(wait > 0 && wait <= 15_000);
    await sleep(wait + 50);
    assert.ok(!(await timed(host.request('capture'))).error, 'and it starts again afterwards; one answer clears the streak');
    await host.request('die').catch(() => undefined);
    assert.ok(!(await timed(host.request('capture'))).error, 'the streak restarted from zero');
  } finally { cleanup(); }
});

test('an owner stop does not count as a failure: the next call restarts immediately', async () => {
  const { host, cleanup } = fixture();
  try {
    for (let i = 0; i < 4; i += 1) { await host.request('capture'); host.stop(); }
    assert.ok(!(await timed(host.request('capture'))).error);
  } finally { cleanup(); }
});

test('the request budget ends a slow call before the outer limit, without killing a healthy worker', async () => {
  const { host, cleanup } = fixture({}, { defaultTimeoutMs: 5_000 });
  try {
    const before = await host.request<{ pid: number }>('capture');
    const slow = await timed(withBudget(400, () => host.request('capture', { ms: 1_200 })));
    assert.ok(isFailure(slow.error, 'budget_exhausted'), 'handed back as a recoverable failure');
    assert.ok(slow.ms >= 350 && slow.ms < 700, `at the budget, not at the host limit (${slow.ms} ms)`);
    const next = await timed(host.request<{ pid: number }>('capture'));
    assert.ok(!next.error, 'the next call waits for the slow one and then runs');
    assert.equal(pidOf(next.value), before.pid, 'the worker was not killed or replaced');
    assert.ok(next.ms >= 700, 'it queued behind the work still in progress');
    assert.equal(host.telemetry().lanes?.io?.restarts, 0);
  } finally { cleanup(); }
});

test('a request with no budget left sends nothing to the host', async () => {
  const { host, cleanup } = fixture();
  try {
    await host.request('capture');
    const refused = await timed(withBudget(100, () => host.request('capture')));
    assert.ok(isFailure(refused.error, 'budget_exhausted'));
    assert.ok(refused.ms < 50);
    const counted = await host.request<{ served: number }>('count');
    assert.equal(counted.served, 2, 'one capture and this count: the refused call never arrived');
  } finally { cleanup(); }
});

test('a stopped host stays stopped for good when stopped permanently', async () => {
  const { host, cleanup } = fixture();
  try {
    await host.request('capture');
    host.stop(true);
    const refused = await timed(host.request('capture'));
    assert.ok(isFailure(refused.error, 'host_unavailable'));
    assert.equal((refused.error as Failure).recoverable, false);
  } finally { cleanup(); }
});
