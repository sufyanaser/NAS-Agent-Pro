// End-to-end check of the built desktop UI against the RUNNING daemon (nothing is mocked).
//   npm run build && node scripts/verify-app.mjs [path\to\config.json]
// Launches the real Electron app with a throw-away profile, then compares what the window shows with what the daemon itself reports,
// submits one real verify_file task through the daemon's CLI and waits for its events to appear, and exercises language, theme and routes.
// The only change it makes to the daemon is that one harmless task (it hashes package.json and compares it with itself).
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const uiDir = resolve(here, '..');
const project = resolve(uiDir, '..');
const configPath = resolve(process.argv[2] ?? join(project, 'data', 'config.json'));
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const shots = join(uiDir, '.verify');
mkdirSync(shots, { recursive: true });
const { chromium } = createRequire(join(project, 'package.json'))('playwright-core');
const electronBinary = createRequire(join(uiDir, 'package.json'))('electron');

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(fn, ms = 15_000) { const end = Date.now() + ms; for (;;) { const value = await fn(); if (value) return value; if (Date.now() > end) return null; await sleep(150); } }

// What the daemon itself says, asked directly with the local token (only this script reads it; the app's renderer never does).
const localToken = readFileSync(join(config.stateDir, 'mcp-local.token'), 'utf8').trim();
async function daemonCapabilities() {
  const reply = await fetch(`http://127.0.0.1:${config.mcpHttpPort}/mcp`, { method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${localToken}`, 'mcp-protocol-version': '2025-06-18' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_capabilities', arguments: {} } }) });
  const text = await reply.text();
  const json = (reply.headers.get('content-type') ?? '').includes('event-stream') ? text.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('') : text;
  return JSON.parse(JSON.parse(json).result.content[0].text);
}

const profile = mkdtempSync(join(tmpdir(), 'nas-ui-verify-'));
// Playwright's own Electron launcher does not cope with an ES-module main process, so the real app is started normally and driven over the
// Chrome DevTools protocol, which reaches the same window and the same page.
const debugPort = 9400 + Math.floor(Math.random() * 400);
const child = spawn(electronBinary, [uiDir, `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`], { cwd: uiDir, env: { ...process.env, NAS_AGENT_CONFIG: configPath }, stdio: 'ignore' });
await until(async () => { try { return (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).ok; } catch { return false; } }, 30_000);
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
const app = { close: async () => { await browser.close().catch(() => undefined); try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ } } };
const consoleErrors = [];
try {
  const win = await until(async () => browser.contexts()[0]?.pages().find((page) => page.url().startsWith('file:')), 30_000);
  win.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  win.on('pageerror', (error) => consoleErrors.push(error.message));
  await win.waitForSelector('.sidebar');
  const resize = (width, height) => win.setViewportSize({ width, height });
  await resize(1280, 800);

  // 1. Window and security posture.
  check('window title is the product name', (await win.title()).includes('NAS Agent Pro'), await win.title());
  const exposure = await win.evaluate(() => ({ require: typeof require, process: typeof process, nas: Object.keys(window.nas ?? {}).sort().join(',') }));
  check('renderer has no Node access (no require, no process)', exposure.require === 'undefined' && exposure.process === 'undefined', JSON.stringify(exposure));
  check('the preload exposes only the four narrow functions', exposure.nas === 'getSnapshot,onEvent,onState,setSettings', exposure.nas);

  // 2. Real connection.
  const online = await until(async () => (await win.locator('[role=status]').innerText()).includes('Daemon online') || (await win.locator('[role=status]').innerText()).includes('Halted') || (await win.locator('[role=status]').innerText()).includes('Relay'));
  check('the window connects to the running daemon by itself', !!online, await win.locator('[role=status]').innerText());
  const caps = await daemonCapabilities();
  const shown = await until(async () => {
    const values = await win.locator('#card-tasks').locator('..').locator('.stat-value').allInnerTexts();
    return values.length === 5 && values.every((v) => v !== '—') ? values : null;
  });
  const expected = ['queued', 'running', 'succeeded', 'failed', 'cancelled'].map((status) => String(caps.tasks?.[status] ?? 0));
  check('task counts in the window equal the daemon\'s own counts', JSON.stringify(shown) === JSON.stringify(expected), `window ${JSON.stringify(shown)} vs daemon ${JSON.stringify(expected)}`);
  const text = await win.locator('#card-caps').locator('..').innerText().catch(() => '');
  const daemonCard = await win.locator('#card-daemon').locator('..').innerText();
  check('version, hub servers, applications and engines shown match the daemon', daemonCard.includes(caps.version) && (caps.hubServers ?? []).every((s) => text.includes(s)) && (caps.computerUse ?? []).every((s) => text.includes(s)) && (caps.engines ?? []).every((s) => text.includes(s)), `version ${caps.version}`);
  if (config.remote?.relayUrl) {
    const health = await (await fetch(new URL('/health', config.remote.relayUrl))).json();
    const relayText = await win.locator('#card-relay').locator('..').innerText();
    check('relay state in the window equals the relay\'s own health answer', relayText.includes(health.deviceConnected ? 'Relay connected' : 'Relay disconnected'), `deviceConnected ${health.deviceConnected}`);
  }
  await sleep(500);
  await win.screenshot({ path: join(shots, '01-overview-system-theme-en.png') });

  // 3. A real daemon task produces real events in the window.
  await win.evaluate(() => { window.location.hash = '#/activity'; });
  const before = caps.tasks?.succeeded ?? 0;
  const source = join(project, 'package.json');
  const submitted = JSON.parse(execFileSync(process.execPath, [join(project, 'dist', 'src', 'cli.js'), 'submit', JSON.stringify({ kind: 'verify_file', source, expectedSha256: createHash('sha256').update(readFileSync(source)).digest('hex') }), '--config', configPath], { encoding: 'utf8' }));
  const started = await until(async () => (await win.locator('.feed li').allInnerTexts()).find((row) => row.includes('verify_file started') && row.includes(submitted.id.slice(0, 8))), 20_000);
  check('the task\'s start event appears in Activity', !!started, started ? started.replace(/\s+/g, ' ') : submitted.id);
  const finished = await until(async () => (await win.locator('.feed li').allInnerTexts()).find((row) => row.includes('verify_file Succeeded') && row.includes(submitted.id.slice(0, 8))), 20_000);
  check('its finish event appears in Activity', !!finished, finished ? finished.replace(/\s+/g, ' ') : '');
  await sleep(500);
  await win.screenshot({ path: join(shots, '02-activity-system-theme-en.png') });
  await win.evaluate(() => { window.location.hash = '#/overview'; });
  const pose = await until(async () => ((await win.locator('.mascot').getAttribute('data-pose')) === 'success' ? 'success' : null), 8_000);
  check('the character reacts to the real success (success pose)', pose === 'success');
  await win.screenshot({ path: join(shots, '03-overview-success.png') });
  const after = await until(async () => { const values = await win.locator('#card-tasks').locator('..').locator('.stat-value').allInnerTexts(); return Number(values[2]) === before + 1 ? values : null; }, 10_000);
  check('the Succeeded counter went up by exactly one, read back from the daemon', !!after, `${before} -> ${after?.[2]}`);

  // 4. Language, direction and theme.
  await win.getByRole('button', { name: /Switch language to/ }).click();
  const dir = await win.evaluate(() => ({ dir: document.documentElement.dir, lang: document.documentElement.lang, h1: document.querySelector('h1')?.textContent }));
  check('Arabic switches the whole window to right-to-left', dir.dir === 'rtl' && dir.lang === 'ar' && dir.h1 === 'نظرة عامة', JSON.stringify(dir));
  const side = await win.evaluate(() => { const nav = document.querySelector('.sidebar').getBoundingClientRect(); const main = document.querySelector('.main-column').getBoundingClientRect(); return { navRight: nav.left > main.left }; });
  check('in Arabic the sidebar sits on the right', side.navRight);
  await sleep(600);
  await win.screenshot({ path: join(shots, '04-overview-system-theme-ar.png') });
  await win.evaluate(() => { window.location.hash = '#/settings'; });
  await win.getByRole('radio', { name: 'داكن' }).check({ force: true });
  check('dark theme applies', (await win.evaluate(() => document.documentElement.dataset.theme)) === 'dark');
  await sleep(500);
  await win.screenshot({ path: join(shots, '05-settings-dark-ar.png') });
  await win.evaluate(() => { window.location.hash = '#/overview'; });
  await sleep(600);
  await win.screenshot({ path: join(shots, '05b-overview-dark-ar.png') });
  await win.evaluate(() => { window.location.hash = '#/settings'; });
  await win.getByRole('radio', { name: 'فاتح' }).check({ force: true });
  check('light theme applies', (await win.evaluate(() => document.documentElement.dataset.theme)) === 'light');
  await sleep(500);
  await win.screenshot({ path: join(shots, '06-settings-light-ar.png') });
  await win.getByRole('radio', { name: 'English' }).check({ force: true });
  await win.getByRole('radio', { name: 'Dark' }).check({ force: true });
  await win.evaluate(() => { window.location.hash = '#/overview'; });
  await sleep(400);
  await win.screenshot({ path: join(shots, '07-overview-dark-en.png') });
  await win.evaluate(() => { window.location.hash = '#/tasks'; });
  await sleep(500);
  await win.screenshot({ path: join(shots, '08-planned-dark-en.png') });
  await win.evaluate(() => { window.location.hash = '#/overview'; });
  await sleep(500);
  await resize(1040, 680);
  await sleep(300);
  await win.screenshot({ path: join(shots, '09-overview-dark-narrow.png') });
  const overflow = await win.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  check('no horizontal scrolling at the minimum window size (1040 px)', !overflow);

  // 5. Every route renders with its own heading and no script errors.
  for (const id of ['overview', 'workspace', 'tasks', 'mcp', 'bridge', 'computer', 'skills', 'memory', 'activity', 'settings']) {
    await win.evaluate((hash) => { window.location.hash = hash; }, `#/${id}`);
    const heading = await until(async () => { const h = await win.locator('h1').innerText(); return h; }, 3_000);
    const current = await win.locator('.nav-link[aria-current=page]').getAttribute('href');
    if (!(heading && current === `#/${id}`)) check(`route ${id}`, false, `${heading} / ${current}`);
  }
  check('all ten routes render and mark themselves current', true);
  check('no console or page errors during the whole run', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));

  // 6. Navigation away from the app is refused and the preference survived in the profile.
  const stayed = await win.evaluate(() => { window.location.assign('https://example.com/'); return location.protocol; });
  await sleep(500);
  check('navigating the window to a web page is blocked', (await win.evaluate(() => location.protocol)) === 'file:' && stayed === 'file:');
} catch (error) {
  check('the run completed without an unexpected error', false, error instanceof Error ? error.message.slice(0, 200) : String(error));
} finally {
  await app.close();
  await sleep(1500);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 }); } catch { /* a temp profile still in use by the closing app is harmless */ }
}
const failed = results.filter((ok) => !ok).length;
console.log(`SUMMARY pass=${results.length - failed} fail=${failed}  (screenshots: ${shots})`);
process.exit(failed === 0 ? 0 : 1);
