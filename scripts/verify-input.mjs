#!/usr/bin/env node
// Live check of UI Automation and input control on this PC (Windows), through the real MCP tools, the real desktop host, a real Notepad and
// the test window of scripts/input-test-window.ps1:
// - a scripted edit in Notepad read back exactly (type, Ctrl+A, Delete, Arabic and mixed retype), and the old computer_act ^a path;
// - in the test window: Unicode text read back, Ctrl+A / Delete / retype while the window's own keyboard layout is Arabic, a check box
//   toggled and a list item selected through UI Automation, click, double and right click, scroll, and a drag of a knob, each read back;
// - refusals: a window of an application that is not permitted, an observe-tier application, a point outside the window, disallowed key
//   combinations, the emergency stop before a call and in the middle of typing.
// It uses temporary configurations (powershell.exe is permitted only there, for the test window), never the owner's config, touches only
// the windows it opened, and leaves the keyboard layout of its test window as it found it. Run after `npm run build`.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = (path) => import(pathToFileURL(join(root, 'dist', path)).href);
const { Client, InMemoryTransport } = await import('@modelcontextprotocol/client');
const { McpServer } = await import('@modelcontextprotocol/server');
const { DesktopHost } = await load('src/desktop-host.js');
const { Vision } = await load('src/vision.js');
const { WindowManager } = await load('src/window-manager.js');
const { InputControl } = await load('src/input-control.js');
const { ComputerFacade } = await load('src/interactive.js');
const { hostDriver } = await load('src/host-driver.js');
const { openStore } = await load('src/store.js');
const { setStop, clearStop } = await load('src/desktop-guard.js');

const powershell = join(process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const results = [];
const notVerified = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).replace(/\s+/g, ' ').slice(0, 220)})` : ''}`); };
const skip = (name, why) => { notVerified.push(name); console.log(`NOT VERIFIED  ${name}  (${why})`); };
const work = mkdtempSync(join(tmpdir(), 'nas-input-verify-'));
const host = new DesktopHost();
const vision = new Vision(host);
const opened = [];

async function facadeFor(name, computerUse) {
  const config = { stateDir: join(work, name), readRoots: [work], writeRoots: [work], pollMs: 50, mcpServers: [], computerUse };
  const db = openStore(config.stateDir);
  const facade = new ComputerFacade(config, db, hostDriver(host, config), vision, new WindowManager(host, config), new InputControl(host, config));
  const server = new McpServer({ name: `verify-input-${name}`, version: '1.0.0' });
  facade.register(server, 'local');
  const client = new Client({ name: 'verify-input', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  const call = async (tool, args = {}) => {
    const reply = await client.callTool({ name: tool, arguments: args });
    const text = reply.content.find((block) => block.type === 'text')?.text ?? '{}';
    return { isError: reply.isError === true, value: JSON.parse(text) };
  };
  opened.push(async () => { await client.close(); db.close(); });
  return { call, config, db };
}

// A: Notepad managed (to launch and close it), the test window (powershell.exe) at interact. B: the test window at observe only. C: Notepad only.
const A = await facadeFor('a', { enabled: true, allowedApps: ['notepad.exe', 'powershell.exe'], manage: true, apps: { 'powershell.exe': 'interact' } });
const B = await facadeFor('b', { enabled: true, allowedApps: ['notepad.exe', 'powershell.exe'], apps: { 'powershell.exe': 'observe' } });
const C = await facadeFor('c', { enabled: true, allowedApps: ['notepad.exe'] });
const lines = (text) => String(text ?? '').replace(/\r\n?/g, '\n');
// An application shows typed text on its own time: read again for up to 3 s until the expected text is there.
const until = async (read, ok) => { let value; for (let i = 0; i < 15; i += 1) { value = await read(); if (ok(value)) break; await sleep(200); } return value; };
const field = (status, key) => new RegExp(`(?:^|;)${key}=([^;]*)`).exec(status ?? '')?.[1];

let testWindow; let child; let notepad;
const ARABIC = 'مرحبا بالعالم 123 NAS';
const MIXED = 'سطر عربي ثان: abc 456 — نهاية';

try {
  // ---- the test window --------------------------------------------------------------------------------------------------------------
  child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'input-test-window.ps1'), '-Seconds', '180'], { windowsHide: false });
  testWindow = await new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('the test window did not open')), 20_000); child.stdout.on('data', (c) => { const v = Number(String(c).trim()); if (v > 0) { clearTimeout(t); resolve(v); } }); });
  const T = testWindow;
  const find = async (query) => (await A.call('desktop_find', { window: T, ...query })).value.elements?.[0];
  const status = async () => (await A.call('desktop_element', { window: T, automationId: 'status', op: 'read' })).value.text ?? '';
  const editor = await find({ automationId: 'editor' });
  check('desktop_find finds the edit box with an id, bounds and a click point', Boolean(editor?.id) && editor.center.x > 0, editor ? `${editor.id} ${editor.controlType} center ${editor.center.x},${editor.center.y}` : 'not found');
  const before = await status();
  const originalLayout = field(before, 'layout');
  const arabicInstalled = field(before, 'arabicInstalled') === 'True';

  // Unicode text in the test window, read back exactly.
  await A.call('desktop_input', { window: T, action: 'click', element: editor.id });
  const typed = await A.call('desktop_input', { window: T, action: 'type', text: `${ARABIC} | ${MIXED}` });
  const readBack = await until(async () => (await A.call('desktop_element', { window: T, element: editor.id, op: 'read' })).value.text, (v) => v === `${ARABIC} | ${MIXED}`);
  check('Arabic and mixed text typed into the test window reads back exactly', !typed.isError && readBack === `${ARABIC} | ${MIXED}`, `${typed.value.error ?? `layout ${typed.value.layout}`}; read "${readBack}"`);

  // Ctrl+A / Delete / retype while the window's own layout is Arabic.
  // One edit cycle under the layout a button of the test window switches to (only that window's own input language changes).
  const cycle = async (button, label, wanted, retype) => {
    await A.call('desktop_element', { window: T, automationId: button, op: 'invoke' });
    await sleep(300);
    const layout = field(await status(), 'layout');
    const count = Number(field(await status(), 'ctrlA'));
    await A.call('desktop_input', { window: T, action: 'click', element: editor.id });
    const selectAll = await A.call('desktop_input', { window: T, action: 'key', keys: 'ctrl+a' });
    await sleep(200);
    const after = await status(); // the window's KeyDown handler records the key it received (Control+A) and counts select-all
    await A.call('desktop_input', { window: T, action: 'key', keys: 'delete' });
    const emptied = (await A.call('desktop_element', { window: T, element: editor.id, op: 'read' })).value.text;
    await A.call('desktop_input', { window: T, action: 'type', text: retype });
    const retyped = await until(async () => (await A.call('desktop_element', { window: T, element: editor.id, op: 'read' })).value.text, (v) => v === retype);
    check(`under the ${label} layout Ctrl+A arrives as Ctrl+A (VK_A), Delete empties the box, and the retyped text reads back exactly`,
      wanted.test(layout ?? '') && wanted.test(selectAll.value.layout ?? '') && emptied === '' && field(after, 'keys') === 'Control+A' && Number(field(after, 'ctrlA')) === count + 1 && retyped === retype,
      `window layout ${layout}, input saw ${selectAll.value.layout}, keys ${field(after, 'keys')}, emptied "${emptied}", retyped "${retyped}"`);
    return layout;
  };
  if (!arabicInstalled) skip('Ctrl+A under an Arabic keyboard layout', 'no Arabic layout is installed');
  else {
    const layout = await cycle('layoutArabic', 'Arabic', /0801$/, 'النص الجديد NAS 2');
    await cycle('layoutOther', 'non-Arabic (English)', /^(?!.*0801$)[0-9A-F]{8}$/, 'English layout مرحبا 3');
    await A.call('desktop_element', { window: T, automationId: 'layoutRestore', op: 'invoke' });
    await sleep(300);
    const restored = field(await status(), 'layout');
    check('the test window\'s keyboard layout is restored', restored === originalLayout, `${originalLayout} -> ${layout} -> ${restored}`);
  }

  // UI Automation patterns.
  const toggled = await A.call('desktop_element', { window: T, automationId: 'feature', op: 'toggle', value: 'on' });
  const beta = await find({ name: 'Beta', controlType: 'ListItem' });
  const selected = await A.call('desktop_element', { window: T, element: beta?.id ?? 'e0000000000', op: 'select' });
  await sleep(250);
  const s1 = await status();
  check('toggle and select through UI Automation are read back by the window', toggled.value.element?.toggle === 'On' && field(s1, 'check') === 'True' && selected.value.element?.selected === true && field(s1, 'sel') === 'Beta',
    `toggle ${toggled.value.element?.toggle ?? toggled.value.error}, select ${selected.value.element?.selected ?? selected.value.error}, status check=${field(s1, 'check')} sel=${field(s1, 'sel')}`);

  // Mouse.
  const target = await find({ automationId: 'clickTarget' });
  await A.call('desktop_input', { window: T, action: 'double_click', element: target.id });
  await sleep(600); // past the double-click time, so the right click is not read as part of it
  await A.call('desktop_input', { window: T, action: 'right_click', x: target.center.x, y: target.center.y });
  await sleep(250);
  const s2 = await status();
  check('double click and right click (element and window coordinates) are seen by the window', Number(field(s2, 'dbl')) === 1 && Number(field(s2, 'right')) === 1, s2);
  const list = await find({ automationId: 'longList' });
  const scrolled = await A.call('desktop_input', { window: T, action: 'scroll', element: list.id, amount: 5 });
  await sleep(250);
  const top = Number(field(await status(), 'top'));
  check('scroll over the long list moves it down', !scrolled.isError && top > 0, `top index ${top} ${scrolled.value.error ?? ''}`);
  const knob = await find({ automationId: 'knob' });
  const start = field(await status(), 'knob');
  const dragged = await A.call('desktop_input', { window: T, action: 'drag', element: knob.id, toX: knob.center.x + 150, toY: knob.center.y + 100 });
  await sleep(250);
  const [kx, ky] = (field(await status(), 'knob') ?? '').split(',').map(Number);
  const [sx, sy] = (start ?? '').split(',').map(Number);
  check('a drag moves the knob by the dragged distance, read back from the window', !dragged.isError && Math.abs(kx - sx - 150) <= 3 && Math.abs(ky - sy - 100) <= 3, `${start} -> ${kx},${ky} ${dragged.value.error ?? ''}`);

  // Refusals.
  const outside = await A.call('desktop_input', { window: T, action: 'click', x: 5000, y: 5000 });
  const negative = await A.call('desktop_input', { window: T, action: 'click', x: -20, y: 10 });
  check('a point outside the window is refused', outside.isError && negative.isError && /outside/.test(outside.value.error), outside.value.error);
  const combos = [];
  for (const keys of ['ctrl+alt+delete', 'win+r', 'alt+f4', 'alt+tab', 'ctrl+escape']) combos.push((await A.call('desktop_input', { window: T, action: 'key', keys })).isError);
  check('disallowed key combinations are refused (Ctrl+Alt+Del, Win+R, Alt+F4, Alt+Tab, Ctrl+Esc)', combos.every(Boolean), combos.join(','));
  const foreign = await C.call('desktop_input', { window: T, action: 'click', x: 20, y: 20 });
  const foreignFind = await C.call('desktop_find', { window: T });
  check('a window of an application that is not permitted is refused for input and search', foreign.isError && /not permitted/.test(foreign.value.error) && foreignFind.isError, foreign.value.error);
  const observeFind = await B.call('desktop_find', { window: T, automationId: 'editor' });
  const observeInput = await B.call('desktop_input', { window: T, action: 'type', text: 'x' });
  const observeToggle = await B.call('desktop_element', { window: T, automationId: 'feature', op: 'toggle' });
  check('an observe-tier application can be searched but not typed into or operated', !observeFind.isError && observeInput.isError && observeToggle.isError, `${observeInput.value.error}; ${observeToggle.value.error}`);

  setStop(A.config.stateDir, 'verify-input');
  const stopped = await A.call('desktop_input', { window: T, action: 'key', keys: 'ctrl+a' });
  clearStop(A.config.stateDir);
  check('the emergency stop refuses input before it is sent', stopped.isError && /emergency stop/.test(stopped.value.error), stopped.value.error);
  await A.call('desktop_input', { window: T, action: 'click', element: editor.id });
  await A.call('desktop_input', { window: T, action: 'key', keys: 'ctrl+a' });
  await A.call('desktop_input', { window: T, action: 'key', keys: 'delete' });
  const long = 'x'.repeat(6000);
  const typing = A.call('desktop_input', { window: T, action: 'type', text: long });
  await sleep(500);
  setStop(A.config.stateDir, 'verify-input during typing');
  const interrupted = await typing;
  clearStop(A.config.stateDir);
  const partial = (await A.call('desktop_element', { window: T, element: editor.id, op: 'read' })).value.text ?? '';
  check('the emergency stop thrown during typing stops it between parts', interrupted.isError && /emergency stop/.test(interrupted.value.error) && partial.length > 0 && partial.length < long.length, `${partial.length} of ${long.length} characters, ${interrupted.value.error}`);

  // ---- Notepad ------------------------------------------------------------------------------------------------------------------------
  const apps = await A.call('desktop_apps');
  if ((apps.value.windows ?? []).some((w) => w.app === 'notepad.exe')) skip('scripted edit in Notepad', 'a Notepad window is already open; it belongs to the owner, and a new launch could open as a tab in it');
  else {
    const launched = await A.call('desktop_launch', { app: 'notepad.exe' });
    notepad = launched.value.window?.handle;
    if (!notepad) skip('scripted edit in Notepad', `no new Notepad window appeared (${launched.value.error ?? 'it may have opened as a tab'})`);
    else {
      const N = notepad;
      await sleep(800);
      const doc = (await A.call('desktop_find', { window: N, controlType: 'Document' })).value.elements?.[0]
        ?? (await A.call('desktop_find', { window: N, controlType: 'Edit' })).value.elements?.[0];
      const readDoc = async () => (await A.call('desktop_element', { window: N, element: doc.id, op: 'read' })).value.text ?? '';
      const initial = doc ? await readDoc() : null;
      if (!doc || initial !== '') skip('scripted edit in Notepad', doc ? `the new window is not empty (a restored tab?); nothing was typed: ${initial.length} characters` : 'no editor control found');
      else {
        const first = await A.call('desktop_input', { window: N, action: 'type', text: 'first draft' });
        const a1 = await A.call('desktop_input', { window: N, action: 'key', keys: 'ctrl+a' });
        await A.call('desktop_input', { window: N, action: 'key', keys: 'delete' });
        const cleared = await readDoc();
        const retype = `${ARABIC}\n${MIXED}`;
        await A.call('desktop_input', { window: N, action: 'type', text: retype });
        const text = await until(readDoc, (v) => lines(v).replace(/\n$/, '') === retype);
        check('Notepad: type, Ctrl+A, Delete and an Arabic + mixed retype read back exactly through UI Automation', !first.isError && cleared === '' && lines(text).replace(/\n$/, '') === retype,
          `layout ${a1.value.layout}, cleared "${cleared}", read "${lines(text)}"`);
        // computer_act with its SendKeys notation, now on the persistent host (src/host-driver.ts), sends virtual keys.
        const steps = [];
        const act = async (step) => { const r = await A.call('computer_act', { step: { window: N, ...step } }); steps.push(r.isError ? `${step.action}:${r.value.error}` : 'ok'); return r; };
        await act({ action: 'press_key', key: '^a' });
        await act({ action: 'press_key', key: '{DELETE}' });
        const legacyCleared = await readDoc();
        await act({ action: 'type_text', text: 'legacy مرحبا 7' });
        const legacy = await until(readDoc, (v) => lines(v) === 'legacy مرحبا 7');
        await act({ action: 'press_key', key: '^a' });
        await act({ action: 'press_key', key: '{DELETE}' });
        const legacyEmpty = await readDoc();
        check('computer_act press_key ^a selects all (the phase 1 defect) and type_text keeps Arabic', legacyCleared === '' && lines(legacy) === 'legacy مرحبا 7' && legacyEmpty === '',
          `steps ${steps.join(',')}; cleared "${legacyCleared.length > 40 ? `${legacyCleared.length} characters` : legacyCleared}", typed "${legacy}", then "${legacyEmpty}"`);
      }
      const closed = await A.call('desktop_close_app', { app: 'notepad.exe', window: N });
      if ((closed.value.stillOpen ?? []).length > 0) {
        // Notepad asks about unsaved work inside its own window; answer it through UI Automation.
        const dontSave = (await A.call('desktop_find', { window: N, name: 't save', controlType: 'Button' })).value.elements?.[0];
        if (dontSave) await A.call('desktop_element', { window: N, element: dontSave.id, op: 'invoke' });
        await sleep(1000);
      }
      const left = ((await A.call('desktop_apps')).value.windows ?? []).some((w) => w.handle === N);
      check('the Notepad window opened by the check is closed again', !left);
      if (!left) notepad = undefined;
    }
  }

  const audit = A.db.prepare("SELECT tool, detail FROM interactive_audit WHERE tool LIKE 'desktop:%' ORDER BY rowid").all();
  check('every call is in the audit log with its outcome, typed text by length only', audit.length >= 30 && audit.some((row) => /refused or failed/.test(row.detail)) && !audit.some((row) => row.detail.includes('مرحبا')), `${audit.length} records`);
  const telemetry = host.telemetry().actions;
  console.log('host latency', JSON.stringify(Object.fromEntries(['uia_find', 'uia_act', 'input'].map((name) => [name, telemetry[name]]))));
} catch (error) {
  check('verification ran to the end', false, error instanceof Error ? error.stack : String(error));
} finally {
  if (notepad) console.log(`NOTE  the Notepad window ${notepad} opened by this check is still open`);
  if (child) child.kill();
  for (const close of opened) await close().catch(() => undefined);
  host.stop(true);
  rmSync(work, { recursive: true, force: true });
}
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed${notVerified.length ? `, not verified: ${notVerified.join('; ')}` : ''}`);
if (failed) process.exitCode = 1;
