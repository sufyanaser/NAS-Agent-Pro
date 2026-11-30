// Sustained test of the reliability layer. Run `npm run build` first.
//   node scripts/soak.mjs --mode standin --seconds 300 [--out file.json]   state-changing plans against a stand-in host with injected faults (no desktop touched)
//   node scripts/soak.mjs --mode live --seconds 600 [--out file.json]      read-only plans against the real desktop host and permitted applications
// Live mode only reads: window listing, UI Automation reads, a 64x64 screen capture dropped at once. No input, launch, close or focus.
// It reports error rates, recovery times, memory, worker restarts, task continuity and duplicate execution.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const mode = arg('mode', 'standin');
const seconds = Number(arg('seconds', '300'));
const dist = new URL('../dist/src/', import.meta.url);
const load = (file) => import(new URL(file, dist).href);
const { RoutedDesktopHost } = await load('host-lanes.js');
const { defaultHostSpec } = await load('desktop-host.js');
const { TaskOrchestrator } = await load('orchestrator.js');
const { describeFailure } = await load('resilience.js');
const { openStore } = await load('store.js');

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const reply = (value, isError = false) => ({ isError, content: [{ type: 'text', text: JSON.stringify(value) }] });
const pct = (values, p) => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null; };
const dir = mkdtempSync(join(tmpdir(), 'nas-soak-'));
const stateDir = join(dir, 'state');
const db = openStore(stateDir);
const deadline = Date.now() + seconds * 1000;
const startedAt = new Date().toISOString();

const FAKE_HOST = `
const readline = require('node:readline'); const fs = require('node:fs');
const out = (v) => process.stdout.write(JSON.stringify(v) + '\\n');
const load = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return { text: '', applied: [], flags: {} }; } };
const save = (f, s) => fs.writeFileSync(f, JSON.stringify(s));
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { rid, action, args } = JSON.parse(line);
  if (action === 'ping') return out({ rid, ok: true, result: { pong: true, pid: process.pid } });
  const state = args.file ? load(args.file) : { text: '', applied: [], flags: {} };
  const consume = (flag) => { const on = state.flags[flag]; if (on === 'once') { delete state.flags[flag]; save(args.file, state); } return Boolean(on); };
  const ok = (result) => out({ rid, ok: true, result });
  if (action === 'uia_find') { if (consume('hangFind')) return; return setTimeout(() => ok({ found: true }), 2); }
  if (action === 'uia_act') {
    if (consume('dieAct')) process.exit(3);
    if (consume('hangAct')) return;
    state.text += args.text; state.applied.push(args.text); save(args.file, state);
    if (consume('hangAfterApply')) return;
    return ok({ done: true });
  }
  if (action === 'windows') return ok({ windows: [{ handle: 1, app: 'Premiere.exe', title: 'Doc: ' + state.text }] });
  if (action === 'capture') return ok({ id: 'c' + Date.now() });
  return out({ rid, ok: false, error: 'unexpected ' + action });
});
`;

const memory = [];
const workerMb = (host) => {
  const t = host.telemetry();
  const pids = [t.lanes?.uia?.pid, t.lanes?.io?.pid].filter(Boolean);
  let mb = 0;
  for (const pid of pids) {
    const out = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true }).stdout ?? '';
    const kb = Number((/"([\d,. ]+) K"\s*$/m.exec(out.trim())?.[1] ?? '0').replace(/[^\d]/g, ''));
    mb += kb / 1024;
  }
  return Math.round(mb);
};
const sampleMemory = (host) => memory.push({ t: Math.round((Date.now() - (deadline - seconds * 1000)) / 1000), rssMb: Math.round(process.memoryUsage().rss / 1048576), workersMb: workerMb(host) });

async function drive(o, started, onInterrupted) {
  // A client that follows the task: waits, and when it was interrupted lets the policy decide how to continue.
  let report = started.report; let continuations = 0;
  for (let guard = 0; guard < 40; guard++) {
    if (['succeeded', 'failed', 'cancelled', 'stopped'].includes(report.status)) break;
    if (report.status === 'running') { report = (await o.status(report.taskId, 5)).report; continue; }
    if (report.status === 'interrupted') {
      continuations += 1;
      const how = await onInterrupted(report, continuations);
      report = (await o.continue(report.taskId, how, 8)).report;
      continue;
    }
    break;
  }
  return { report, continuations };
}

const result = { mode, seconds, startedAt };

if (mode === 'standin') {
  const script = join(dir, 'host.cjs'); writeFileSync(script, FAKE_HOST);
  const file = join(dir, 'app.json'); writeFileSync(file, JSON.stringify({ text: '', applied: [], flags: {} }));
  const host = new RoutedDesktopHost({ command: process.execPath, args: [script] }, { startTimeoutMs: 10_000, defaultTimeoutMs: 400 }, { cooldownMs: 400, maxCooldownMs: 800 });
  const app = () => JSON.parse(readFileSync(file, 'utf8'));
  const setFlags = (flags) => { const s = app(); s.flags = flags; writeFileSync(file, JSON.stringify(s)); };
  const caller = {
    tools: async () => ['desktop_find', 'desktop_element', 'desktop_apps', 'desktop_capture'],
    call: async (name, args) => {
      try {
        if (name === 'desktop_find') return reply(await host.request('uia_find', { file, ...args }));
        if (name === 'desktop_element') return reply(await host.request('uia_act', { file, ...args }));
        if (name === 'desktop_apps') return reply(await host.request('windows', { file }));
        if (name === 'desktop_capture') return reply(await host.request('capture', { file }));
      } catch (error) { return reply(describeFailure(error), true); }
      return reply({ error: `no tool ${name}` }, true);
    },
  };
  const o = new TaskOrchestrator({ db, origin: 'local', stateDir, caller, pollMs: 20, retryBaseMs: 100 });
  const faults = ['none', 'dieAct', 'hangAct', 'hangAfterApply', 'hangFind'];
  const tally = { tasks: 0, succeeded: 0, other: 0, interrupted: 0, interruptedWithReplayIfAbsent: 0, interruptedDefault: 0, tasksWithReplayIfAbsent: 0, reconciled: 0, retriedAfterCheck: 0, skippedBecauseApplied: 0, duplicatedEffects: 0, claimedButMissing: 0, lostEffects: 0, duplicateSubmissions: 0, duplicateSubmissionsSameTask: 0, byFault: {} };
  const durations = [];
  for (let n = 1; Date.now() < deadline; n++) {
    const fault = faults[Math.floor(Math.random() * faults.length)];
    const token = `t${n}x`;
    setFlags(fault === 'none' ? {} : { [fault]: 'once' });
    const plan = { steps: [{ id: 'f', tool: 'desktop_find', args: { window: 1 } }, { id: 'w', tool: 'desktop_element', args: { op: 'type', text: token, window: 1 }, expect: [{ type: 'window', app: 'Premiere.exe', title: token }], ...(n % 2 === 0 ? { replayIfAbsent: true } : {}) }, { tool: 'desktop_capture' }] };
    const t0 = Date.now();
    const first = await o.start(plan, 8, { idempotencyKey: `soak-${n}` });
    const again = await o.start(plan, 0, { idempotencyKey: `soak-${n}` }); // the client's duplicate of the same request
    tally.duplicateSubmissions += 1;
    if (again.report.taskId === first.report.taskId) tally.duplicateSubmissionsSameTask += 1;
    const { report, continuations } = await drive(o, first, async () => {
      // a careful client: look at the application first; replay only when the change is absent
      const there = app().applied.includes(token);
      if (there) { tally.skippedBecauseApplied += 1; return { resume: 'skip' }; }
      tally.retriedAfterCheck += 1; return { resume: 'retry', acknowledgeReplay: true };
    });
    durations.push(Date.now() - t0);
    const count = app().applied.filter((item) => item === token).length;
    tally.tasks += 1; tally.byFault[fault] = (tally.byFault[fault] ?? 0) + 1;
    if (n % 2 === 0) tally.tasksWithReplayIfAbsent += 1;
    if (continuations > 0) { tally.interrupted += 1; if (n % 2 === 0) tally.interruptedWithReplayIfAbsent += 1; else tally.interruptedDefault += 1; }
    if (report.status === 'succeeded') tally.succeeded += 1; else tally.other += 1;
    if (report.steps?.some((step) => step.via === 'reconciled')) tally.reconciled += 1;
    if (count > 1) tally.duplicatedEffects += 1;
    if (report.status === 'succeeded' && count === 0 && !report.steps.some((step) => step.status === 'skipped')) tally.claimedButMissing += 1;
    if (count === 0 && report.status !== 'succeeded') tally.lostEffects += 1;
    if (n % 25 === 0) sampleMemory(host);
  }
  sampleMemory(host);
  result.tally = tally; result.taskMs = { p50: pct(durations, 0.5), p95: pct(durations, 0.95), max: Math.max(...durations) };
  result.telemetry = host.telemetry();
  await o.idle(); o.close(); host.stop(true);
} else {
  const apps = ['chrome.exe', 'figma.exe', 'adobe premiere pro.exe'];
  const host = new RoutedDesktopHost(defaultHostSpec(), { startTimeoutMs: 20_000, defaultTimeoutMs: 6_000 }, { cooldownMs: 10_000 });
  const handles = new Map();
  const refresh = async () => { const r = await host.request('windows', { allowedApps: apps }); for (const w of r.windows ?? []) if (!handles.has(String(w.app).toLowerCase())) handles.set(String(w.app).toLowerCase(), w.handle); return r; };
  const premiere = { failedAt: null, recoveries: [], hangs: 0, ok: 0 };
  const caller = {
    tools: async () => ['desktop_apps', 'desktop_find', 'desktop_capture'],
    call: async (name, args) => {
      try {
        if (name === 'desktop_apps') return reply(await refresh());
        if (name === 'desktop_find') {
          const app = String(args.app); if (!handles.has(app)) await refresh();
          try {
            const value = await host.request('uia_find', { allowedApps: [app], window: handles.get(app), max: 20 });
            if (app === 'adobe premiere pro.exe') { premiere.ok += 1; if (premiere.failedAt) { premiere.recoveries.push(Date.now() - premiere.failedAt); premiere.failedAt = null; } }
            return reply({ found: Array.isArray(value.elements) ? value.elements.length : 0 });
          } catch (error) {
            if (app === 'adobe premiere pro.exe' && error?.dispatched === true) { premiere.hangs += 1; premiere.failedAt ??= Date.now(); }
            throw error;
          }
        }
        if (name === 'desktop_capture') { const pic = await host.request('capture', { x: 0, y: 0, width: 64, height: 64 }); await host.request('drop', { id: pic.id }); return reply({ captureId: pic.id }); }
      } catch (error) { return reply(describeFailure(error), true); }
      return reply({ error: `no tool ${name}` }, true);
    },
  };
  const o = new TaskOrchestrator({ db, origin: 'local', stateDir, caller, pollMs: 50, retryBaseMs: 500 });
  const direct = []; let stopDirect = false;
  const directLoop = (async () => {
    // independent calls straight on the host, once a second, the whole time: what an unrelated tool call experiences
    while (!stopDirect) {
      for (const [label, action, args] of [['windows', 'windows', { allowedApps: apps }], ['capture', 'capture', { x: 0, y: 0, width: 64, height: 64 }]]) {
        const t0 = Date.now();
        try { const v = await host.request(action, args); if (label === 'capture' && v?.id) await host.request('drop', { id: v.id }); direct.push({ label, ok: true, ms: Date.now() - t0 }); }
        catch (error) { direct.push({ label, ok: false, ms: Date.now() - t0, code: error?.code }); }
      }
      await sleep(1000);
    }
  })();
  const tally = { tasks: 0, succeeded: 0, failed: 0, other: 0, tasksInterrupted: 0, recoveredByClient: 0, skippedByClient: 0, stepRetries: 0, duplicateSubmissions: 0, duplicateSubmissionsSameTask: 0, listedNeedsAction: 0 };
  const durations = [];
  for (let n = 1; Date.now() < deadline; n++) {
    const withPremiere = n % 3 === 0;
    const plan = { steps: [{ tool: 'desktop_apps' }, { tool: 'desktop_find', args: { app: 'chrome.exe' } }, { tool: 'desktop_capture' }, { tool: 'desktop_find', args: { app: 'figma.exe' } },
      ...(withPremiere ? [{ tool: 'desktop_find', args: { app: 'adobe premiere pro.exe' } }] : []), { tool: 'desktop_apps' }] };
    const t0 = Date.now();
    const first = await o.start(plan, 8, { idempotencyKey: `soak-live-${n}` });
    const again = await o.start(plan, 0, { idempotencyKey: `soak-live-${n}` });
    tally.duplicateSubmissions += 1; if (again.report.taskId === first.report.taskId) tally.duplicateSubmissionsSameTask += 1;
    const { report, continuations } = await drive(o, first, async (rep, count) => {
      if (o.list().some((task) => task.taskId === rep.taskId && task.needsAction)) tally.listedNeedsAction += 1;
      await sleep(Math.min(15_000, Math.max(1_000, Number(rep.steps?.find((s) => s.status === 'interrupted')?.retryAfterMs ?? 1_000) + 500)));
      if (count > 3) { tally.skippedByClient += 1; return { resume: 'skip' }; }
      return { resume: 'retry' };
    });
    durations.push(Date.now() - t0);
    tally.tasks += 1;
    if (!['succeeded', 'failed', 'cancelled', 'stopped'].includes(String(report.status))) {
      // the client gave up while the task was still live: record it, end it, so the next task is not refused
      tally.nonTerminal = (tally.nonTerminal ?? 0) + 1; (tally.nonTerminalStatuses ??= {})[String(report.status)] = (tally.nonTerminalStatuses[String(report.status)] ?? 0) + 1;
      try { o.cancel(String(report.taskId)); } catch { /* already ended */ }
      await o.idle(String(report.taskId));
    }
    if (continuations > 0) { tally.tasksInterrupted += 1; if (report.status === 'succeeded') tally.recoveredByClient += 1; }
    tally.stepRetries += (report.steps ?? []).reduce((sum, step) => sum + Math.max(0, Number(step.attempts ?? 1) - 1), 0);
    if (report.status === 'succeeded') tally.succeeded += 1; else if (report.status === 'failed') tally.failed += 1; else tally.other += 1;
    if (n % 5 === 0) sampleMemory(host);
    await sleep(2000);
  }
  stopDirect = true; await directLoop;
  sampleMemory(host);
  const summarize = (label) => { const items = direct.filter((c) => c.label === label); const ok = items.filter((c) => c.ok).map((c) => c.ms); return { calls: items.length, errors: items.length - ok.length, errorRatePct: items.length ? Math.round((1000 * (items.length - ok.length)) / items.length) / 10 : 0, p50Ms: pct(ok, 0.5), p95Ms: pct(ok, 0.95), maxMs: ok.length ? Math.max(...ok) : null }; };
  result.tally = tally; result.taskMs = { p50: pct(durations, 0.5), p95: pct(durations, 0.95), max: durations.length ? Math.max(...durations) : null };
  result.independentCalls = { windows: summarize('windows'), capture: summarize('capture') };
  result.premiereUia = { ok: premiere.ok, hangs: premiere.hangs, recoveryMs: { n: premiere.recoveries.length, p50: pct(premiere.recoveries, 0.5), max: premiere.recoveries.length ? Math.max(...premiere.recoveries) : null } };
  result.telemetry = host.telemetry();
  await o.idle(); o.close(); host.stop(true);
}

{
  result.memory = { samples: memory.length, first: memory[0] ?? null, last: memory.at(-1) ?? null, maxRssMb: Math.max(...memory.map((m) => m.rssMb)), maxWorkersMb: Math.max(...memory.map((m) => m.workersMb)) };
  result.workers = { restarts: result.telemetry.restarts, starts: result.telemetry.starts, breakers: result.telemetry.breakers };
  delete result.telemetry;
  result.finishedAt = new Date().toISOString();
}
db.close();
rmSync(dir, { recursive: true, force: true });
const text = JSON.stringify(result, null, 2);
if (arg('out')) writeFileSync(arg('out'), text);
console.log(text);
process.exit(0);
