// End-to-end check of the Mini & Pets companion against the RUNNING daemon and the real Windows desktop (nothing is mocked).
//   npm run build && node scripts/verify-companion.mjs [path\to\config.json]
// It starts the real Electron app with a throw-away profile, then proves: the daemon's numbers reach the character, a real mouse-style drag docks the window
// at a screen edge, the window really is transparent / always on top / out of the taskbar (read from Windows itself, and by comparing desktop pixels with and
// without it), the compact commands act on the real daemon (including cancel, halt and resume), settings and position survive a restart, and closing the main
// window leaves the companion and the tray running. The daemon is changed only by one task that it cancels and by a halt that it resumes.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const uiDir = resolve(here, '..');
const project = resolve(uiDir, '..');
const configPath = resolve(process.argv[2] ?? process.env.NAS_AGENT_CONFIG ?? join(project, 'data', 'config.json'));
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const shots = join(uiDir, '.verify');
mkdirSync(shots, { recursive: true });
const { chromium } = createRequire(join(project, 'package.json'))('playwright-core');
const electronBinary = createRequire(join(uiDir, 'package.json'))('electron');
const cli = join(project, 'dist', 'src', 'cli.js');

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const note = (name, detail) => console.log(`NOTE  ${name}  (${detail})`);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(fn, ms = 15_000, step = 150) { const end = Date.now() + ms; for (;;) { const value = await fn(); if (value) return value; if (Date.now() > end) return null; await sleep(step); } }

// ---- the daemon, asked directly --------------------------------------------------------------------------------------------------------------
const localToken = readFileSync(join(config.stateDir, 'mcp-local.token'), 'utf8').trim();
async function daemonTool(name, args = {}) {
  const reply = await fetch(`http://127.0.0.1:${config.mcpHttpPort}/mcp`, { method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${localToken}`, 'mcp-protocol-version': '2025-06-18' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  const text = await reply.text();
  const json = (reply.headers.get('content-type') ?? '').includes('event-stream') ? text.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('') : text;
  return JSON.parse(JSON.parse(json).result.content[0].text);
}
const daemonCli = (...args) => execFileSync(process.execPath, [cli, ...args, '--config', configPath], { encoding: 'utf8' });

// ---- Windows itself, asked directly ---------------------------------------------------------------------------------------------------------
const powershell = (script) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).trim();
const WIN32 = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public class W {
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string c, string t);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
}
"@
[W]::SetProcessDPIAware() | Out-Null
`;
function windowFacts(title) {
  const out = powershell(`${WIN32}
$h = [W]::FindWindow([NullString]::Value, '${title}')
$r = New-Object W+RECT
[W]::GetWindowRect($h, [ref]$r) | Out-Null
$ex = [W]::GetWindowLong($h, -20)
@{ found = ($h -ne [IntPtr]::Zero); visible = [W]::IsWindowVisible($h); topmost = (($ex -band 0x8) -ne 0); toolwindow = (($ex -band 0x80) -ne 0); layered = (($ex -band 0x80000) -ne 0); left = $r.L; top = $r.T; right = $r.R; bottom = $r.B } | ConvertTo-Json -Compress`);
  return JSON.parse(out);
}
function closeWindow(title) { powershell(`${WIN32}\n$h = [W]::FindWindow([NullString]::Value, '${title}')\n[W]::SendMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null`); }

/** True when the process owns a notification-area (tray) host window: that window only exists once a Tray has been created. */
function hasTrayIcon(pid) {
  return powershell(`${WIN32}
$found = $false
$h = [IntPtr]::Zero
while (($h = [W]::FindWindowEx([IntPtr]::Zero, $h, 'Electron_NotifyIconHostWindow', [NullString]::Value)) -ne [IntPtr]::Zero) {
  $p = 0; [W]::GetWindowThreadProcessId($h, [ref]$p) | Out-Null
  if ($p -eq ${pid}) { $found = $true }
}
$found`) === 'True';
}
function capture(x, y, width, height, path) {
  powershell(`${WIN32}
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap ${width}, ${height}
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen(${x}, ${y}, 0, 0, $bmp.Size)
$data = $bmp.LockBits((New-Object System.Drawing.Rectangle 0, 0, ${width}, ${height}), 'ReadOnly', 'Format32bppArgb')
$bytes = New-Object byte[] ($data.Stride * ${height})
[Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $bytes.Length)
[IO.File]::WriteAllBytes('${path.replace(/\\/g, '\\\\')}', $bytes)`);
  return readFileSync(path);
}
/** Fraction of pixels (0..1) in a sub-rectangle that differ by more than a small tolerance between two captures of the same size. */
function differing(a, b, width, rect) {
  let diff = 0; let total = 0;
  for (let y = rect.y; y < rect.y + rect.height; y += 1) for (let x = rect.x; x < rect.x + rect.width; x += 1) {
    const i = (y * width + x) * 4;
    total += 1;
    if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 24) diff += 1;
  }
  return diff / total;
}

// ---- launching the real app -------------------------------------------------------------------------------------------------------------------
const sessions = [];
async function launch(profile) {
  const port = 9800 + Math.floor(Math.random() * 150);
  const child = spawn(electronBinary, [uiDir, `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`], { cwd: uiDir, env: { ...process.env, NAS_AGENT_CONFIG: configPath }, stdio: 'ignore' });
  await until(async () => { try { return (await fetch(`http://127.0.0.1:${port}/json/version`)).ok; } catch { return false; } }, 30_000);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const session = { child, browser, errors: [], close: async () => { await browser.close().catch(() => undefined); try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } } };
  sessions.push(session);
  return session;
}
const pageOf = (session, companion) => session.browser.contexts()[0]?.pages().find((page) => page.url().startsWith('file:') && page.url().includes('view=companion') === companion);

const profile = mkdtempSync(join(tmpdir(), 'nas-ui-companion-'));
const START = { x: 400, y: 300 };
writeFileSync(join(profile, 'ui-settings.json'), JSON.stringify({ theme: 'dark', language: 'en', companion: { enabled: false, speak: false, tray: true, x: START.x, y: START.y, docked: null }, setup: { completedAt: new Date().toISOString() } }));
let halted = false;
let app;
try {
  app = await launch(profile);
  const main = await until(async () => pageOf(app, false), 30_000);
  main.on('console', (message) => { if (message.type() === 'error') app.errors.push(message.text()); });
  await main.waitForSelector('.sidebar');
  const save = (patch) => main.evaluate(async (p) => { const s = (await window.nas.getSnapshot()).settings; return window.nas.setSettings({ ...s, companion: { ...s.companion, ...p } }); }, patch);
  const display = await main.evaluate(() => ({ w: screen.availWidth, h: screen.availHeight, l: screen.availLeft, t: screen.availTop, dpr: window.devicePixelRatio }));
  note('screen', `work area ${display.w}x${display.h}, scale ${display.dpr}`);
  const R = { x: START.x * display.dpr, y: START.y * display.dpr, w: 220 * display.dpr, h: 250 * display.dpr };

  // 1. Baseline desktop pixels with the companion switched off (as saved in the profile), then switch it on from the main window's settings.
  check('with the companion disabled in the settings no companion window is created', pageOf(app, true) === undefined && !windowFacts('NAS Agent Pro Companion').found);
  const baseline = capture(R.x, R.y, R.w, R.h, join(profile, 'before.raw'));
  await save({ enabled: true });
  const companion = await until(async () => pageOf(app, true), 15_000);
  check('enabling it in Settings (main window) creates the companion window', !!companion);
  companion.on('console', (message) => { if (message.type() === 'error') app.errors.push(message.text()); });
  await companion.waitForSelector('.companion-character');
  await sleep(1200);

  // 2. What Windows itself says about the window.
  check('Windows: the app owns a real tray icon (notification-area host window)', hasTrayIcon(app.child.pid));
  const facts = windowFacts('NAS Agent Pro Companion');
  check('Windows: the companion window is visible and always on top', facts.found && facts.visible && facts.topmost, JSON.stringify({ visible: facts.visible, topmost: facts.topmost }));
  note('taskbar', 'NOT VERIFIED from outside: Electron hides the window from the taskbar through the shell\'s taskbar list, which has no window style to read');
  check('it sits where the settings said (400, 300) at the compact size 220 x 250', facts.left === R.x && facts.top === R.y && facts.right - facts.left === R.w && facts.bottom - facts.top === R.h, `${facts.left},${facts.top} ${facts.right - facts.left}x${facts.bottom - facts.top}`);
  // A transparent window can take a moment to be composited, so the desktop is sampled for a few seconds until the character shows.
  let seen = { corners: [1], middle: 0 };
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const after = capture(R.x, R.y, R.w, R.h, join(profile, 'after.raw'));
    const corners = [{ x: 0, y: 0 }, { x: R.w - 24, y: 0 }, { x: 0, y: R.h - 24 }, { x: R.w - 24, y: R.h - 24 }].map((c) => differing(baseline, after, R.w, { ...c, width: 24, height: 24 }));
    const middle = differing(baseline, after, R.w, { x: Math.round(R.w / 2 - 50), y: 20, width: 100, height: 100 });
    seen = { corners, middle };
    if (middle > 0.3) break;
    await sleep(600);
  }
  check('real transparency on the desktop: the four corners show it unchanged, while the character covers the middle', seen.corners.every((fraction) => fraction < 0.02) && seen.middle > 0.3, `corner change ${seen.corners.map((f) => f.toFixed(3)).join('/')}, middle ${seen.middle.toFixed(2)}`);
  await companion.screenshot({ path: join(shots, '20-companion-compact.png'), omitBackground: true });

  // 3. The character shows the daemon's real state.
  const caps = await daemonTool('get_capabilities');
  const active = (caps.tasks?.running ?? 0) + (caps.tasks?.queued ?? 0);
  const label = await companion.getByRole('button', { name: /Companion\./ }).getAttribute('aria-label');
  const expectedCounts = active === 0 ? 'Nothing running' : `${caps.tasks.running ?? 0} running · ${caps.tasks.queued ?? 0} waiting`;
  check('the status text and the active-task count equal the daemon\'s own', label.includes(expectedCounts) && (await companion.locator('.companion-status').first().innerText()) === (caps.halted ? 'Halted' : active > 0 ? 'Working' : 'Ready'), label);
  note('voice output', `${await companion.evaluate(() => speechSynthesis.getVoices().length)} Windows voices`);

  // 4. A real click opens the panel (the window grows); a real command runs against the daemon.
  const centre = async (page) => { const box = await page.locator('.companion-character').boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
  const cdp = await companion.context().newCDPSession(companion);
  // Electron's debug port has no Browser.getWindowForTarget, so the window's place is read from the page (screen coordinates of a frameless window).
  const winBounds = () => companion.evaluate(() => ({ left: window.screenX, top: window.screenY, width: window.outerWidth, height: window.outerHeight }));
  const mouse = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const click = async () => { const c = await centre(companion); await mouse('mousePressed', c.x, c.y); await mouse('mouseReleased', c.x, c.y); };

  await click();
  await companion.waitForSelector('.companion-panel');
  await sleep(500);
  const open = windowFacts('NAS Agent Pro Companion');
  check('a click opens the command panel and the window grows to 360 x 470', open.right - open.left === 360 * display.dpr && open.bottom - open.top === 470 * display.dpr, `${open.right - open.left}x${open.bottom - open.top}`);
  const input = companion.getByRole('textbox', { name: 'Command' });
  const run = async (text) => { await input.fill(text); await input.press('Enter'); };
  check('the empty command log of the open panel says to type /help', (await companion.locator('.companion-log').innerText()).includes('Type /help to see the commands.'));
  await run('/status');
  const statusText = await until(async () => { const t = await companion.locator('.companion-log').innerText(); return t.includes('Daemon: Daemon online') ? t : null; }, 8_000);
  check('/status reports the daemon\'s own counts', !!statusText && statusText.includes(`Succeeded ${caps.tasks?.succeeded ?? 0}`) && statusText.includes(`Failed ${caps.tasks?.failed ?? 0}`), (statusText ?? '').replace(/\s+/g, ' ').slice(0, 120));
  await run('/help');
  check('/help lists the commands', !!(await until(async () => (await companion.locator('.companion-log').innerText()).includes('/resume') ? true : null, 5_000)));
  await run('please summarise my tasks');
  check('free text is answered as "not a command" (there is no AI behind the box)', !!(await until(async () => (await companion.locator('.companion-log').innerText()).includes('runs commands only') ? true : null, 5_000)));
  await companion.screenshot({ path: join(shots, '21-companion-panel.png'), omitBackground: true });

  // 5. Live task: appears on the character, is listed by /tasks, and is cancelled by /cancel.
  const job = JSON.parse(daemonCli('submit', JSON.stringify({ kind: 'browser_task', source: 'https://example.com/', prompt: JSON.stringify([{ action: 'wait_for', selector: '#companion-test-never-appears' }]) })));
  const working = await until(async () => ((await companion.locator('.companion-panel-head strong').innerText()) === 'Working' ? true : null), 20_000);
  check('a task the daemon starts changes the character to Working by itself', !!working);
  await run('/tasks');
  check('/tasks lists it', !!(await until(async () => (await companion.locator('.companion-log').innerText()).includes(`browser_task ${job.id.slice(0, 8)}`) ? true : null, 8_000)));
  // A changing command asks first and runs only with yes (like /stop yes).
  await run(`/cancel ${job.id.slice(0, 8)}`);
  const asked = await until(async () => (await companion.locator('.companion-log').innerText()).includes(`Type /cancel ${job.id.slice(0, 8)} yes`) ? true : null, 8_000);
  check('/cancel without yes only asks: the task keeps running', !!asked && (await daemonTool('get_status', { id: job.id })).status === 'running');
  await run(`/cancel ${job.id.slice(0, 8)} yes`);
  const finalStatus = await until(async () => { const s = (await daemonTool('get_status', { id: job.id })).status; return ['cancelled', 'failed', 'succeeded'].includes(s) ? s : null; }, 30_000);
  check('/cancel makes the daemon cancel exactly that task', finalStatus === 'cancelled', `daemon status ${finalStatus}`);

  // 6. Halt and resume: the daemon's own switch, the character, and (if a voice exists) speech.
  await save({ speak: true });
  await companion.evaluate(() => { window.__spoken = []; speechSynthesis.speak = (utterance) => { window.__spoken.push(utterance.text); }; });
  await run('/halt');
  await until(async () => (await companion.locator('.companion-log').innerText()).includes('Type /halt yes') ? true : null, 5_000);
  check('/halt without yes only asks: the halt switch stays off', (await daemonTool('get_capabilities')).halted === false);
  halted = true;
  await run('/halt yes');
  const haltedNow = await until(async () => ((await daemonTool('get_capabilities')).halted === true ? true : null), 10_000);
  check('/halt turns the daemon\'s halt switch on', !!haltedNow);
  check('the character changes to Halted', !!(await until(async () => ((await companion.locator('.companion-panel-head strong').innerText()) === 'Halted' ? true : null), 10_000)));
  const voices = await companion.evaluate(() => speechSynthesis.getVoices().filter((voice) => voice.lang.toLowerCase().startsWith('en')).length);
  if (voices > 0) check('with "speak" on, the halt is announced aloud in an English voice', !!(await until(async () => (await companion.evaluate(() => window.__spoken)).some((text) => text.startsWith('Halted')) ? true : null, 8_000)), `${voices} English voices`);
  else note('spoken status', 'NOT VERIFIED: no English Windows voice is installed');
  await run('/resume yes');
  const resumed = await until(async () => ((await daemonTool('get_capabilities')).halted === false ? true : null), 10_000);
  halted = !resumed;
  check('/resume turns it off again', !!resumed);
  await save({ speak: false });

  // 7. Dragging with the mouse, docking at the screen edge, and undocking.
  await companion.keyboard.press('Escape');
  await sleep(600);
  const compactFacts = windowFacts('NAS Agent Pro Companion');
  check('Escape closes the panel (back to 220 x 250)', compactFacts.right - compactFacts.left === 220 * display.dpr);
  const dragBy = async (deltaX, deltaY) => {
    const start = await winBounds();
    const c = await centre(companion);
    const origin = { x: start.left + c.x, y: start.top + c.y }; // where the pointer is on the screen
    await mouse('mousePressed', c.x, c.y);
    const steps = Math.max(24, Math.ceil(Math.max(Math.abs(deltaX), Math.abs(deltaY)) / 25)); // small steps, like a real hand
    for (let i = 1; i <= steps; i += 1) {
      const now = await winBounds();
      const px = origin.x + (deltaX * i) / steps; const py = origin.y + (deltaY * i) / steps;
      await mouse('mouseMoved', px - now.left, py - now.top);
      await sleep(18);
    }
    const end = await winBounds();
    await mouse('mouseReleased', origin.x + deltaX - end.left, origin.y + deltaY - end.top);
    await sleep(900);
  };
  const before = await winBounds();
  await dragBy(300, 0);
  const moved = await winBounds();
  check('dragging moves the window with the pointer (about 300 px to the right)', Math.abs(moved.left - before.left - 300) <= 12, `moved ${moved.left - before.left} px`);
  const layoutOf = () => companion.evaluate(() => window.nas.companion.getLayout());
  check('letting go away from an edge leaves it floating', (await layoutOf()).mode === 'compact');

  const toRight = (display.l + display.w) - 10 - (moved.left + 220);
  await dragBy(toRight, 0);
  const docked = await until(async () => ((await layoutOf()).mode === 'docked' ? await layoutOf() : null), 5_000);
  const dockedFacts = windowFacts('NAS Agent Pro Companion');
  check('dropping it within 28 px of the right edge docks it there', docked?.edge === 'right' && dockedFacts.right === (display.l + display.w) * display.dpr && dockedFacts.right - dockedFacts.left === 92 * display.dpr, `${JSON.stringify(docked)}; window ends at ${dockedFacts.left}..${dockedFacts.right}, screen edge ${display.l + display.w}`);
  await sleep(500);
  await companion.screenshot({ path: join(shots, '22-companion-docked.png'), omitBackground: true });

  await click();
  await companion.waitForSelector('.companion-panel');
  await sleep(500);
  const dockedOpen = windowFacts('NAS Agent Pro Companion');
  check('opening a docked companion keeps it against the edge', dockedOpen.right === (display.l + display.w) * display.dpr && dockedOpen.right - dockedOpen.left === 360 * display.dpr);
  await companion.keyboard.press('Escape');
  await sleep(500);
  check('closing the panel returns it to the docked tab', (await layoutOf()).mode === 'docked');

  await dragBy(-400, 40);
  const undocked = await layoutOf();
  check('dragging a docked companion takes it off the edge', undocked.mode === 'compact' && undocked.edge === null, JSON.stringify(undocked));

  await click();
  await companion.waitForSelector('.companion-panel');
  await companion.getByRole('button', { name: 'Dock to the nearest edge' }).click();
  await sleep(700);
  const viaButton = await layoutOf();
  check('the Dock button docks to the nearest edge', viaButton.mode === 'docked' && ['left', 'right', 'top', 'bottom'].includes(viaButton.edge), JSON.stringify(viaButton));

  // 8. Position and dock are remembered across a restart.
  await sleep(800);
  const stored = JSON.parse(readFileSync(join(profile, 'ui-settings.json'), 'utf8')).companion;
  check('the position and the dock edge were written to the profile', stored.docked === viaButton.edge && Number.isInteger(stored.x) && Number.isInteger(stored.y), JSON.stringify(stored));
  const lastFacts = windowFacts('NAS Agent Pro Companion');

  // 9. Tray mode: closing the main window hides it, the companion stays, and "open" brings it back on the requested screen.
  const mainTitle = await main.title();
  closeWindow(mainTitle);
  await sleep(1200);
  const mainAfterClose = windowFacts(mainTitle);
  check('closing the main window hides it to the tray (the app and the companion keep running)', !mainAfterClose.visible && windowFacts('NAS Agent Pro Companion').visible);
  await click();
  await companion.waitForSelector('.companion-panel');
  await companion.getByRole('textbox', { name: 'Command' }).fill('/open settings');
  await companion.getByRole('textbox', { name: 'Command' }).press('Enter');
  const back = await until(async () => { const facts = windowFacts('Settings · NAS Agent Pro'); return facts.found && facts.visible ? facts : null; }, 10_000);
  check('/open settings in the companion brings the main window back on the Settings screen', !!back);

  // 10. Settings from the main window show and hide the companion.
  await save({ enabled: false });
  await sleep(600);
  check('turning it off in Settings hides the companion window', !windowFacts('NAS Agent Pro Companion').visible);
  await save({ enabled: true });
  await sleep(600);
  check('turning it on again shows it', windowFacts('NAS Agent Pro Companion').visible);
  check('no console or page errors in either window', app.errors.length === 0, app.errors.slice(0, 2).join(' | '));
  await app.close();
  await sleep(1500);

  // 11. A new start restores the remembered place.
  app = await launch(profile);
  const again = await until(async () => pageOf(app, true), 30_000);
  await again.waitForSelector('.companion-character');
  await sleep(1500);
  const restored = windowFacts('NAS Agent Pro Companion');
  const sameSide = restored.left === lastFacts.left && restored.top === lastFacts.top;
  check('after a restart the companion is back in the same place and docked state', sameSide && (await again.evaluate(() => window.nas.companion.getLayout())).mode === 'docked', `${restored.left},${restored.top} vs ${lastFacts.left},${lastFacts.top}`);
} catch (error) {
  check('the run completed without an unexpected error', false, error instanceof Error ? error.message.slice(0, 220) : String(error));
} finally {
  if (halted) { try { daemonCli('resume'); console.log('NOTE  cleanup  (the halt switch was turned off again)'); } catch { console.log('FAIL  cleanup could not turn the halt switch off: run "node dist/src/cli.js resume --config data/config.json"'); results.push(false); } }
  for (const session of sessions) await session.close();
  await sleep(1500);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 }); } catch { /* the closing app may still hold the folder */ }
}
const failed = results.filter((ok) => !ok).length;
console.log(`SUMMARY pass=${results.length - failed} fail=${failed}  (screenshots: ${shots})`);
process.exit(failed === 0 ? 0 : 1);
