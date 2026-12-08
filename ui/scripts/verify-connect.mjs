// End-to-end check of the Connect screen in the REAL window against a REAL engine, both in a throwaway profile.
//   npm run build (repository root)  &&  npm --prefix ui run build  &&  node ui/scripts/verify-connect.mjs
// It starts its own engine (dist/src/cli.js) with temporary settings, state and instance record, so an engine already running on this
// PC is not touched, and a local port that only counts connections stands in for the relay. Then it launches the Electron app and
// checks what an owner sees before and after linking the PC, in English and Arabic, and writes screenshots to ui/.verify/.
// One thing it cannot do: answer the native "Link this PC" confirmation, which only a person can. The link is therefore switched on
// with the engine's own command line (what the dialog's "Link" button runs), and switched off with the real button.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const { console, fetch, setTimeout } = globalThis;
const here = dirname(fileURLToPath(import.meta.url));
const uiDir = resolve(here, '..');
const project = resolve(uiDir, '..');
const cli = join(project, 'dist', 'src', 'cli.js');
const shots = join(uiDir, '.verify');
mkdirSync(shots, { recursive: true });
for (const file of [cli, join(uiDir, 'dist', 'index.html'), join(uiDir, 'dist-electron', 'electron', 'main.js')]) if (!existsSync(file)) { console.log(`Build first: ${file} is missing`); process.exit(2); }
const { chromium } = createRequire(join(project, 'package.json'))('playwright-core');
const electronBinary = createRequire(join(uiDir, 'package.json'))('electron');

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).slice(0, 220)})` : ''}`); };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(fn, ms = 15_000) { const end = Date.now() + ms; for (;;) { const value = await fn(); if (value) return value; if (Date.now() > end) return null; await sleep(150); } }
const freePort = () => new Promise((done) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });

// ---- a throwaway engine with the installer's default settings ----
const work = mkdtempSync(join(tmpdir(), 'nas-verify-connect-'));
const state = join(work, 'state'); const input = join(work, 'Input'); const output = join(work, 'Output'); const instance = join(work, 'instance'); const profile = join(work, 'profile');
for (const dir of [state, input, output, instance, profile]) mkdirSync(dir);
const enginePort = await freePort(); const relayPort = await freePort();
const config = join(work, 'config.json');
writeFileSync(config, JSON.stringify({ stateDir: state, readRoots: [input], writeRoots: [output], mcpHttpPort: enginePort, pollMs: 250, maxAttempts: 5, mcpServers: [],
  shell: { enabled: false, timeoutMs: 120000 }, remote: { relayUrl: `https://127.0.0.1:${relayPort}`, readRoots: [input, output], writeRoots: [output], allowedKinds: ['verify_file', 'copy_file'],
    interactive: { sessions: true, memory: true, git: false, browser: false, computer: false, bridge: false } } }, null, 2));
let contacts = 0;
const relay = createServer((socket) => { contacts += 1; socket.destroy(); });
await new Promise((done) => relay.listen(relayPort, '127.0.0.1', done));
const env = { ...process.env, NAS_AGENT_INSTANCE_DIR: instance, NAS_AGENT_CONFIG: config, NAS_AGENT_NODE: process.execPath };
const engine = spawn(process.execPath, [cli, 'daemon', '--config', config], { env, windowsHide: true, stdio: 'ignore' });
const runCli = (...args) => spawnSync(process.execPath, [cli, ...args, '--config', config], { encoding: 'utf8', env, windowsHide: true, timeout: 60_000 });
const linkFile = () => { try { return JSON.parse(readFileSync(join(state, 'remote-link.json'), 'utf8')).enabled === true; } catch { return false; } };

let app;
const consoleErrors = [];
try {
  const up = await until(async () => { try { return (await fetch(`http://127.0.0.1:${enginePort}/health`)).ok; } catch { return false; } }, 45_000);
  const identityFile = join(state, 'device-identity.json');
  const made = await until(() => existsSync(identityFile), 30_000);
  check('the throwaway engine is up and has made its identity', !!up && !!made);
  const deviceId = made ? JSON.parse(readFileSync(identityFile, 'utf8')).deviceId : '';

  // A fresh profile opens what a new user sees first. With --first-run that screen is captured and reported, and nothing else is checked;
  // without it the checks start from a completed setup.
  const firstRun = process.argv.includes('--first-run');
  if (!firstRun) writeFileSync(join(profile, 'ui-settings.json'), JSON.stringify({ setup: { completedAt: new Date().toISOString() } }));
  const debugPort = 9400 + Math.floor(Math.random() * 400);
  const child = spawn(electronBinary, [uiDir, `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`], { cwd: uiDir, env, stdio: 'ignore' });
  await until(async () => { try { return (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).ok; } catch { return false; } }, 30_000);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
  app = { close: async () => { await browser.close().catch(() => undefined); try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ } } };
  const win = await until(async () => browser.contexts()[0]?.pages().find((page) => page.url().startsWith('file:') && !page.url().includes('view=')), 30_000);
  win.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  win.on('pageerror', (error) => consoleErrors.push(error.message));
  await win.waitForSelector('.sidebar');
  await win.setViewportSize({ width: 1280, height: 800 });
  const go = async (hash) => { await win.evaluate((h) => { window.location.hash = h; }, hash); await sleep(500); };
  const card = win.locator('section[aria-labelledby=connect-pc]');
  const overflow = () => win.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  const shot = (name) => win.screenshot({ path: join(shots, name) });

  if (firstRun) {
    await sleep(6000);
    const hash = await win.evaluate(() => window.location.hash);
    const DEVELOPER = /npm run [a-z]+|node\s+\S*cli\.js|wrangler\s+\S+|dist\\src\\cli\.js/gi;
    const seen = (await win.locator('main').innerText()).replace(/\s+/g, ' ');
    await shot('26-first-run-en.png');
    console.log(`FIRST RUN opens: ${hash || '(no hash)'}`);
    console.log(`FIRST RUN text: ${seen.slice(0, 900)}`);
    const developer = seen.match(DEVELOPER) ?? [];
    check('the first screen a new user sees shows no developer command', developer.length === 0, developer.slice(0, 4).join(' | '));
    check('the window did not contact the relay on its first run', contacts === 0, `contacts=${contacts}`);
    // The setup wizard is one click away (Settings), and is the first screen when the identity does not exist yet.
    await go('#/setup');
    await sleep(8000);
    const wizard = (await win.locator('main').innerText()).replace(/\s+/g, ' ');
    await shot('27-setup-wizard-en.png');
    console.log(`WIZARD text: ${wizard.slice(0, 2600)}`);
    const inWizard = wizard.match(DEVELOPER) ?? [];
    check('the setup wizard shows no developer command on a healthy new install', inWizard.length === 0, [...new Set(inWizard)].slice(0, 6).join(' | '));
    check('the wizard did not contact the relay while unlinked', contacts === 0, `contacts=${contacts}`);
    throw new Error('first-run capture finished');
  }

  // ---- 1. not linked ----
  await go('#/connect');
  const visible = await until(async () => (await card.count()) === 1 && (await card.innerText()).includes(deviceId.slice(0, 8)), 20_000);
  const text = visible ? await card.innerText() : '';
  check('the "This PC" card shows the engine running, the identity made by the engine, and the link off', !!visible && text.includes('This PC') && text.includes('Running') && text.includes(deviceId.slice(0, 8)) && /Remote link\s*Off/.test(text), text.replace(/\s+/g, ' ').slice(0, 200));
  check('only the first characters of the identity are shown', !text.includes(deviceId));
  check('the key line says it is protected by Windows', text.includes('protected by Windows for your user account'));
  check('while unlinked there is no connector link and no approval form', (await win.getByRole('button', { name: 'Approve' }).count()) === 0 && !(await win.locator('main').innerText()).includes('/mcp'));
  await sleep(3000);
  check('the window did not contact the relay while unlinked', contacts === 0, `contacts=${contacts}`);
  const linkButton = win.getByRole('button', { name: 'Link this PC' });
  check('"Link this PC" is offered and enabled', (await linkButton.count()) === 1 && await linkButton.isEnabled());
  // Keyboard: the button can be reached with Tab and shows where the focus is.
  await win.locator('h1').click();
  let reached = false;
  for (let i = 0; i < 60 && !reached; i += 1) { await win.keyboard.press('Tab'); reached = await win.evaluate(() => document.activeElement?.textContent?.trim() === 'Link this PC'); }
  const focus = reached ? await win.evaluate(() => { const s = getComputedStyle(document.activeElement); return { outline: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0, shadow: s.boxShadow !== 'none' }; }) : null;
  check('the button is reachable by keyboard and shows a visible focus', reached && (focus.outline || focus.shadow), JSON.stringify(focus));
  check('no horizontal scrolling at 1280 px', !(await overflow()));
  await shot('20-connect-unlinked-en.png');
  await win.setViewportSize({ width: 1040, height: 720 });
  await sleep(300);
  check('no horizontal scrolling at the minimum window size (1040 px)', !(await overflow()));
  await shot('21-connect-unlinked-en-1040.png');
  await win.setViewportSize({ width: 1280, height: 800 });

  // ---- 2. Arabic, right to left ----
  await win.getByRole('button', { name: /Switch language to/ }).click();
  await sleep(600);
  const ar = await card.innerText();
  const page = await win.evaluate(() => ({ dir: document.documentElement.dir, lang: document.documentElement.lang }));
  check('in Arabic the card is right-to-left with its Arabic strings', page.dir === 'rtl' && page.lang === 'ar' && ar.includes('هذا الحاسوب') && ar.includes('يعمل') && ar.includes('متوقف') && ar.includes('ربط هذا الحاسوب'), ar.replace(/\s+/g, ' ').slice(0, 160));
  const idDir = await card.locator('bdi.ltr').first().evaluate((el) => getComputedStyle(el).direction);
  check('the identity keeps left-to-right direction inside Arabic text', idDir === 'ltr', idDir);
  check('no horizontal scrolling in Arabic', !(await overflow()));
  await shot('22-connect-unlinked-ar.png');

  // ---- 3. linked (switched on with the engine's own command, which is what the confirmed dialog runs) ----
  const on = runCli('remote-link', 'on');
  check('the link is switched on', on.status === 0 && linkFile(), (on.stderr || on.stdout).slice(0, 120));
  await go('#/overview'); await go('#/connect');
  const linked = await until(async () => (await card.innerText()).includes('مفعّل'), 15_000);
  const main = await win.locator('main').innerText();
  check('when linked, the card says so and the connector link and the approval step appear', !!linked && main.includes(`https://127.0.0.1:${relayPort}/mcp`) && (await win.getByRole('button', { name: 'موافقة' }).count()) === 1);
  await shot('23-connect-linked-ar.png');
  await win.getByRole('button', { name: /غيّر اللغة إلى|Switch language to/ }).click();
  await sleep(600);
  await shot('24-connect-linked-en.png');
  const enMain = await win.locator('main').innerText();
  check('with the relay unreachable the status says so in words, not as a crash', /has not accepted this PC yet|not connected to the relay/.test(enMain));

  // ---- 4. unlink with the real button ----
  await win.getByRole('button', { name: 'Unlink this PC' }).click();
  const off = await until(async () => (await card.innerText()).match(/Remote link\s*Off/) && !linkFile(), 15_000);
  check('"Unlink this PC" switches the link off through the engine and the steps disappear', !!off && (await win.getByRole('button', { name: 'Approve' }).count()) === 0);
  await shot('25-connect-unlinked-again-en.png');
  const link = win.locator('section[aria-labelledby=connect-pc] a[href="#/permissions"]');
  await link.click(); await sleep(500);
  check('"Open Permissions" opens the Permissions screen', (await win.evaluate(() => window.location.hash)) === '#/permissions');
  check('no console or page errors during the run', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));
} catch (error) {
  if (!(error instanceof Error && error.message === 'first-run capture finished')) check('the run completed without an unexpected error', false, error instanceof Error ? error.message.slice(0, 220) : String(error));
} finally {
  if (app) await app.close();
  try { engine.kill(); } catch { /* already gone */ }
  await new Promise((done) => relay.close(done));
  await sleep(1500);
  try { rmSync(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 }); } catch { /* a temp profile still in use by the closing app is harmless */ }
}
const failed = results.filter((ok) => !ok).length;
console.log(`SUMMARY pass=${results.length - failed} fail=${failed}  (screenshots: ${shots})`);
process.exit(failed === 0 ? 0 : 1);
