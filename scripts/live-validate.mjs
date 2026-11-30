// Live check of the desktop host against ONE real, permitted application, read-only by construction. Run `npm run build` first.
//   node scripts/live-validate.mjs --app "adobe premiere pro.exe" [--mode single|routed] [--timeout 8000] [--rounds 3] [--probe 1] [--out file.json]
// What it does: lists the application's windows, then issues UI Automation reads (uia_find, element tree) on one of them while, at the same time, independent
// calls go out on the same host: application discovery (windows), window_bounds and a tiny screen capture (kept in the host's memory and dropped at once,
// never read back). It records every call's latency and outcome. After a hung UIA call it repeats the UIA read to see whether the application is paused.
// What it never does: input, launch, close, move, focus or any UI Automation action (uia_act). `input` is deliberately absent: the host focuses a window
// before it types, which would change the owner's desktop. The host gets only this one application as allowedApps.
import { writeFileSync } from 'node:fs';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const app = String(arg('app', '')).toLowerCase();
if (!/^[a-z0-9][a-z0-9 ._-]{0,59}\.exe$/.test(app)) { console.error('--app must be a process name such as "adobe premiere pro.exe"'); process.exit(2); }
const mode = arg('mode', 'routed');
const timeoutMs = Number(arg('timeout', '8000'));
const rounds = Number(arg('rounds', '3'));
const dist = new URL('../dist/src/', import.meta.url);
const load = (file) => import(new URL(file, dist).href);
const { defaultHostSpec, DesktopHost } = await load('desktop-host.js');
const { createDesktopHost } = await load('host-lanes.js');

const spec = defaultHostSpec();
const options = { startTimeoutMs: 20_000, defaultTimeoutMs: timeoutMs };
const host = mode === 'single' ? new DesktopHost(spec, options) : createDesktopHost(spec, options, { cooldownMs: 10_000 });
const allowedApps = [app];

const calls = [];
async function timed(label, action, args, extraTimeout) {
  const started = Date.now();
  try {
    const value = await host.request(action, { allowedApps, ...args }, extraTimeout);
    calls.push({ label, ok: true, ms: Date.now() - started, at: started });
    return value;
  } catch (error) {
    calls.push({ label, ok: false, ms: Date.now() - started, at: started, code: error?.code ?? null, dispatched: error?.dispatched ?? null, error: String(error?.message ?? error).slice(0, 90) });
    return undefined;
  }
}
const independent = async () => {
  await timed('windows', 'windows', {});
  await timed('window_bounds', 'window_bounds', { window: handle });
  const pic = await timed('capture', 'capture', { x: 0, y: 0, width: 64, height: 64 });
  if (pic?.id) await timed('drop', 'drop', { id: pic.id });
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

let handle;
const report = { app, mode, timeoutMs, rounds, windows: 0 };
try {
  const listed = await timed('windows', 'windows', {});
  const windows = Array.isArray(listed?.windows) ? listed.windows.filter((item) => String(item.app).toLowerCase() === app) : [];
  report.windows = windows.length;
  if (windows.length === 0) { report.verdict = 'NO_WINDOW'; }
  else {
    handle = windows[0].handle;
    report.window = { handle, minimized: windows[0].minimized, titleChars: String(windows[0].title ?? '').length };
    // Baseline: the independent calls with nothing else in flight.
    for (let i = 0; i < 3; i++) await independent();
    report.baselineIndependentMs = calls.filter((c) => c.ok && c.label !== 'drop').map((c) => c.ms);
    calls.length = 0;
    report.uia = [];
    for (let round = 1; round <= rounds; round++) {
      const started = Date.now();
      const uia = timed('uia_find', 'uia_find', { window: handle, max: 200 }, timeoutMs);
      let during = 0;
      await sleep(150);
      let finished = false; uia.then(() => { finished = true; });
      while (!finished && during < 40) { await independent(); during += 1; await sleep(100); }
      await uia;
      const mine = calls.filter((c) => c.label === 'uia_find').at(-1);
      report.uia.push({ round, ok: mine.ok, ms: mine.ms, ...(mine.ok ? {} : { code: mine.code, error: mine.error, dispatched: mine.dispatched }), independentRoundsDuring: during, sinceMs: Date.now() - started });
      if (!mine.ok) break; // a hang is what is being measured; the repeats below show how the host behaves after it
    }
    if (report.uia.some((item) => !item.ok)) {
      report.afterHang = [];
      for (let i = 0; i < 3; i++) {
        await timed('uia_find', 'uia_find', { window: handle, max: 50 }, timeoutMs);
        const last = calls[calls.length - 1];
        report.afterHang.push({ ms: last.ms, ok: last.ok, ...(last.ok ? {} : { code: last.code, dispatched: last.dispatched, error: last.error }) });
        await independent();
      }
      if (arg('probe') !== undefined && mode === 'routed') {
        // After the pause the breaker lets one call through: does the application answer again, or is it still paused?
        await sleep(10_500);
        await timed('uia_find', 'uia_find', { window: handle, max: 50 }, timeoutMs);
        const last = calls[calls.length - 1];
        report.probeAfterPause = { ms: last.ms, ok: last.ok, ...(last.ok ? {} : { code: last.code, dispatched: last.dispatched, error: last.error }) };
      }
    }
    const summarize = (label) => {
      const items = calls.filter((c) => c.label === label);
      const ok = items.filter((c) => c.ok).map((c) => c.ms).sort((a, b) => a - b);
      return { calls: items.length, errors: items.length - ok.length, p50Ms: ok[Math.floor(ok.length / 2)] ?? null, maxMs: ok.at(-1) ?? null, errorSamples: [...new Set(items.filter((c) => !c.ok).map((c) => c.error))].slice(0, 2) };
    };
    report.duringUia = Object.fromEntries(['windows', 'window_bounds', 'capture', 'drop'].map((label) => [label, summarize(label)]));
    report.telemetry = host.telemetry();
    report.verdict = report.uia.some((item) => !item.ok) ? 'UIA_HANG_OBSERVED' : 'UIA_ANSWERED';
  }
} finally { host.stop(true); }

const text = JSON.stringify(report, null, 2);
if (arg('out')) writeFileSync(arg('out'), text);
console.log(text);
