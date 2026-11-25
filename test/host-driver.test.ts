import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import type { ComputerAction } from '../src/computer-use.js';
import { Daemon } from '../src/daemon.js';
import type { DesktopHost } from '../src/desktop-host.js';
import { BUILT_IN_DENIED, clearStop, setStop, stopFile } from '../src/desktop-guard.js';
import { hostDriver, legacyKeyToCombo } from '../src/host-driver.js';
import { ComputerFacade } from '../src/interactive.js';
import { Ledger } from '../src/ledger.js';
import { execute, type JobServices } from '../src/operations.js';
import { ExecutionPolicy } from '../src/policy.js';
import { openStore } from '../src/store.js';
import type { Config, Job } from '../src/types.js';
import { createWorkbenches } from '../src/workbench.js';

const WINDOWS: Record<number, { app: string; title: string; bounds: number[]; minimized?: boolean }> = {
  4242: { app: 'notepad.exe', title: 'Untitled - Notepad', bounds: [300, 200, 900, 600] },
  5151: { app: 'mspaint.exe', title: 'Untitled - Paint', bounds: [0, 0, 800, 600] },
  6161: { app: 'notepad.exe', title: 'Minimised - Notepad', bounds: [-32000, -32000, 160, 28], minimized: true },
};
const ELEMENTS = [
  { id: 'e0000000001', name: 'Save as', automationId: 'SaveAs', controlType: 'Button', className: 'Button', enabled: true, offscreen: false, bounds: [310, 210, 80, 24], patterns: ['invoke'] },
  { id: 'e0000000002', name: 'Save', automationId: 'Save', controlType: 'Button', className: 'Button', enabled: false, offscreen: false, bounds: [400, 210, 80, 24], patterns: ['invoke'] },
  { id: 'e0000000003', name: 'Text editor', automationId: 'RichEditD2DPT', controlType: 'Document', className: 'RichEditD2DPT', enabled: true, offscreen: false, bounds: [310, 260, 880, 500], patterns: ['value', 'text'], value: 'hello' },
];

type Call = { action: string; args: Record<string, unknown> };

/** A stand-in for the desktop host with the real one's per-window check: a window of an application not in allowedApps is refused. */
function fakeHost(overrides: Record<string, (args: Record<string, unknown>) => unknown> = {}) {
  const calls: Call[] = [];
  const host = {
    request: async (action: string, args: Record<string, unknown> = {}) => {
      calls.push({ action, args });
      if (overrides[action]) return overrides[action](args);
      const allowed = (args.allowedApps as string[] | undefined) ?? [];
      const windowOf = () => {
        const window = WINDOWS[Number(args.window)];
        if (!window) throw new Error('The window does not exist');
        if (!allowed.includes(window.app)) throw new Error('The window belongs to an application that is not permitted');
        return window;
      };
      switch (action) {
        // One window, written by Windows PowerShell as the element itself rather than a one-element list.
        case 'windows': return { windows: { handle: 4242, title: 'Untitled - Notepad', app: 'notepad.exe', pid: 7, minimized: false, maximized: false, foreground: true, display: 0, bounds: [300, 200, 900, 600] } };
        case 'window_bounds': { const w = windowOf(); return { title: w.title, app: w.app, pid: 7, minimized: w.minimized === true, visible: true, bounds: w.bounds }; }
        case 'uia_find': {
          windowOf();
          const name = typeof args.name === 'string' ? args.name.toLowerCase() : '';
          const found = ELEMENTS.filter((e) => (!name || e.name.toLowerCase().includes(name)) && (!args.automationId || e.automationId === args.automationId) && (!args.controlType || e.controlType === args.controlType));
          return { elements: found, visited: 40, truncated: false, window: WINDOWS[Number(args.window)]!.bounds };
        }
        case 'uia_act': {
          windowOf();
          const element = ELEMENTS.find((e) => e.id === args.element)!;
          return { op: args.op, done: true, element, ...(args.op === 'read_text' ? { text: element.value ?? element.name } : {}), window: [300, 200, 900, 600] };
        }
        case 'input': { windowOf(); return { op: args.op, window: args.window, app: 'notepad.exe', foreground: true, layout: '04010801', ...(args.op === 'type' ? { typed: String(args.text).length } : {}) }; }
        case 'close_app': windowOf(); return { app: args.app, asked: 1, stillOpen: {} };
        case 'capture': return { id: 'abcdef012345', width: args.width, height: args.height, x: args.x, y: args.y, masked: 0 };
        case 'png': return { mime: 'image/png', width: 450, height: 300, data: Buffer.from('fake-png').toString('base64') };
        case 'drop': return { dropped: true };
        default: throw new Error(`unexpected ${action}`);
      }
    },
    telemetry: () => ({ running: false, starts: 0, restarts: 0, actions: {} }),
  } as unknown as DesktopHost;
  return { host, calls };
}

const withRoot = async (run: (root: string) => Promise<void> | void) => {
  const root = mkdtempSync(join(tmpdir(), 'nas-host-driver-test-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};
const configFor = (root: string): Config => ({ stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [],
  computerUse: { enabled: true, allowedApps: ['notepad.exe', 'mspaint.exe'] } });
const APPS = ['notepad.exe'];
const signal = () => new AbortController().signal;

test('host driver: list_windows, tree and screenshot keep the old result shapes', () => withRoot(async (root) => {
  const config = configFor(root);
  const { host, calls } = fakeHost();
  const driver = hostDriver(host, config);

  const listed = await driver.run({ action: 'list_windows' }, APPS, signal());
  assert.deepEqual(calls[0], { action: 'windows', args: { allowedApps: APPS } });
  const windows = listed.windows as Record<string, unknown>[];
  assert.equal(windows.length, 1, 'a single window written as an object is read as a list');
  assert.deepEqual({ handle: windows[0]!.handle, title: windows[0]!.title, app: windows[0]!.app, pid: windows[0]!.pid, bounds: windows[0]!.bounds },
    { handle: 4242, title: 'Untitled - Notepad', app: 'notepad.exe', pid: 7, bounds: [300, 200, 900, 600] }, 'bounds stay an [x, y, width, height] array');

  calls.length = 0;
  const tree = await driver.run({ action: 'tree', window: 4242 }, APPS, signal());
  assert.deepEqual(calls.map((c) => c.action), ['window_bounds', 'uia_find']);
  assert.equal(calls[1]!.args.max, 200, 'the same 200-element limit as before');
  assert.equal(tree.window, 'Untitled - Notepad');
  const elements = tree.elements as Record<string, unknown>[];
  assert.deepEqual(elements[2], { type: 'Document', name: 'Text editor', id: 'RichEditD2DPT', enabled: true, bounds: [310, 260, 880, 500], element: 'e0000000003' },
    'type is the control type, id the automationId (the verify scripts read them back), plus the host element id');

  calls.length = 0;
  const shot = await driver.run({ action: 'screenshot', window: 4242, maxWidth: 450 }, APPS, signal());
  assert.deepEqual(calls.map((c) => c.action), ['window_bounds', 'capture', 'png', 'drop']);
  assert.deepEqual([calls[1]!.args.x, calls[1]!.args.y, calls[1]!.args.width, calls[1]!.args.height], [300, 200, 900, 600], 'the capture is exactly the window');
  for (const app of BUILT_IN_DENIED) assert.ok((calls[1]!.args.maskApps as string[]).includes(app), `${app} is blacked out`);
  assert.equal(calls[2]!.args.maxWidth, 450);
  assert.equal(calls[3]!.args.id, 'abcdef012345', 'the stored capture is dropped afterwards');
  assert.deepEqual(shot, { width: 900, height: 600, imageWidth: 450, imageHeight: 300, pngBase64: Buffer.from('fake-png').toString('base64') });
  await assert.rejects(driver.run({ action: 'screenshot', window: 6161 }, APPS, signal()), /minimised/);
  await assert.rejects(driver.run({ action: 'tree', window: 5151 }, APPS, signal()), /not permitted/, 'the host refuses a window of an application outside the list');
}));

test('host driver: read_text, set_value and invoke find the control as before (exact name) and act through uia_act', () => withRoot(async (root) => {
  const config = configFor(root);
  const { host, calls } = fakeHost();
  const driver = hostDriver(host, config);

  const read = await driver.run({ action: 'read_text', window: 4242, automationId: 'RichEditD2DPT' }, APPS, signal());
  assert.deepEqual(read, { text: 'hello' });
  assert.deepEqual(calls.map((c) => c.action), ['uia_find', 'uia_act']);
  assert.equal(calls[1]!.args.op, 'read_text', 'the value-first read of the old driver');
  assert.equal(calls[1]!.args.element, 'e0000000003');
  assert.equal(calls[1]!.args.stopFile, stopFile(config.stateDir));

  calls.length = 0;
  assert.deepEqual(await driver.run({ action: 'invoke', window: 4242, name: 'save' }, APPS, signal()), { done: true });
  assert.equal(calls[1]!.args.element, 'e0000000002', '"save" matches Save exactly, not Save as (the host search matches parts)');
  await assert.rejects(driver.run({ action: 'invoke', window: 4242, name: 'Sav' }, APPS, signal()), /Element not found/);

  calls.length = 0;
  assert.deepEqual(await driver.run({ action: 'set_value', window: 4242, controlType: 'Document', text: 'مرحبا' }, APPS, signal()), { done: true });
  assert.deepEqual([calls[1]!.args.op, calls[1]!.args.value], ['set_value', 'مرحبا']);

  calls.length = 0;
  assert.deepEqual(await driver.run({ action: 'read_text', window: 4242 }, APPS, signal()), { text: 'Untitled - Notepad' }, 'without a control the window itself (its title) is read');
  await assert.rejects(driver.run({ action: 'invoke', window: 4242 }, APPS, signal()), /Name the control/);

  const pending = hostDriver(fakeHost({ uia_find: () => ({ elements: [ELEMENTS[0]] }), uia_act: () => ({ op: 'invoke', done: false, pending: 'The application has not returned yet' }) }).host, config);
  assert.deepEqual(await pending.run({ action: 'invoke', window: 4242, name: 'Save as' }, APPS, signal()), { done: false, pending: 'The application has not returned yet' });
}));

test('host driver: type_text is Unicode and exact, click is checked inside the window, close_window asks politely', () => withRoot(async (root) => {
  const config = configFor(root);
  const { host, calls } = fakeHost();
  const driver = hostDriver(host, config);
  const arabic = 'مرحبا بالعالم 123 — 👋\r\nسطر ثانٍ';
  assert.deepEqual(await driver.run({ action: 'type_text', window: 4242, text: arabic }, APPS, signal()), { done: true, typed: arabic.length });
  assert.equal(calls[0]!.action, 'input');
  assert.equal(calls[0]!.args.op, 'type');
  assert.equal(calls[0]!.args.text, arabic, 'the text reaches the host unchanged, character for character');
  assert.equal(calls[0]!.args.stopFile, stopFile(config.stateDir));
  await assert.rejects(driver.run({ action: 'type_text', window: 4242, text: '' }, APPS, signal()), /needs text/);

  calls.length = 0;
  assert.deepEqual(await driver.run({ action: 'click', window: 4242, x: 750, y: 500 }, APPS, signal()), { done: true });
  assert.deepEqual(calls.map((c) => c.action), ['window_bounds', 'input']);
  assert.deepEqual([calls[1]!.args.op, calls[1]!.args.x, calls[1]!.args.y, calls[1]!.args.coords], ['click', 750, 500, 'screen'], 'screen coordinates, as before');
  calls.length = 0;
  await assert.rejects(driver.run({ action: 'click', window: 4242, x: 250, y: 500 }, APPS, signal()), /outside the permitted window/);
  await assert.rejects(driver.run({ action: 'click', window: 4242, x: 1200, y: 500 }, APPS, signal()), /outside the permitted window/, 'the right edge is outside');
  assert.ok(!calls.some((c) => c.action === 'input'), 'no input for a point outside the window');

  calls.length = 0;
  assert.deepEqual(await driver.run({ action: 'close_window', window: 4242 }, APPS, signal()), { done: true, closed: true });
  assert.deepEqual(calls.map((c) => c.action), ['window_bounds', 'close_app']);
  assert.deepEqual([calls[1]!.args.app, calls[1]!.args.window], ['notepad.exe', 4242], 'only that window of its own application');
}));

test('host driver: press_key reads the SendKeys notation into the desktop_input allowlist and refuses the rest before the host', () => withRoot(async (root) => {
  const translations: [string, string][] = [
    ['^a', 'ctrl+a'], ['{DELETE}', 'delete'], ['%f', 'alt+f'], ['+{TAB}', 'shift+tab'], ['^+{END}', 'ctrl+shift+end'], ['{ENTER}', 'enter'], ['{ESC}', 'escape'],
    ['{F5}', 'f5'], ['{f12}', 'f12'], ['A', 'a'], ['^{HOME}', 'ctrl+home'], ['{PGDN}', 'pagedown'], ['{BS}', 'backspace'], ['^^s', 'ctrl+s'], ['+%x', 'shift+alt+x'],
  ];
  for (const [legacy, combo] of translations) {
    const parsed = legacyKeyToCombo(legacy);
    assert.equal([...parsed.modifiers, parsed.key].join('+'), combo, legacy);
  }
  const refused: [string, RegExp][] = [
    ['%{F4}', /Alt\+f4/], ['%{TAB}', /Alt\+tab/], ['%{ESC}', /Alt\+escape/], ['^{ESC}', /Ctrl\+Escape/], ['^%{DELETE}', /Ctrl\+Alt/], ['^%t', /Ctrl\+Alt/],
    ['{F13}', /permitted set/], ['{LWIN}', /permitted set/], ['#r', /permitted set/], ['ab', /permitted set/], ['{SPACE}x', /permitted set/], ['', /permitted set/],
    ['~', /permitted set/], ['^{F0}', /permitted set/], [' ^a', /permitted set/],
  ];
  for (const [legacy, why] of refused) assert.throws(() => legacyKeyToCombo(legacy), why, legacy);

  const config = configFor(root);
  const { host, calls } = fakeHost();
  const driver = hostDriver(host, config);
  assert.deepEqual(await driver.run({ action: 'press_key', window: 4242, key: '^a' }, APPS, signal()), { done: true });
  assert.deepEqual([calls[0]!.action, calls[0]!.args.op, calls[0]!.args.mods, calls[0]!.args.key, calls[0]!.args.repeat], ['input', 'key', ['ctrl'], 'a', 1]);
  calls.length = 0;
  for (const key of ['%{F4}', '%{TAB}', '^%{DELETE}']) await assert.rejects(driver.run({ action: 'press_key', window: 4242, key }, APPS, signal()), /not permitted/);
  assert.equal(calls.length, 0, 'a refused key never reaches the host');
}));

test('host driver: the emergency stop and a cancelled step refuse before anything reaches the host', () => withRoot(async (root) => {
  const config = configFor(root);
  const { host, calls } = fakeHost();
  const driver = hostDriver(host, config);
  setStop(config.stateDir, 'test', 'drill');
  for (const step of [{ action: 'list_windows' }, { action: 'type_text', window: 4242, text: 'x' }, { action: 'press_key', window: 4242, key: '^a' }, { action: 'click', window: 4242, x: 400, y: 400 }] as ComputerAction[]) {
    await assert.rejects(driver.run(step, APPS, signal()), /emergency stop/, step.action);
  }
  assert.equal(calls.length, 0);
  clearStop(config.stateDir);
  assert.equal(((await driver.run({ action: 'list_windows' }, APPS, signal())).windows as unknown[]).length, 1, 'after the owner resumes it, calls run again');

  const aborted = new AbortController(); aborted.abort();
  calls.length = 0;
  await assert.rejects(driver.run({ action: 'list_windows' }, APPS, aborted.signal));
  assert.equal(calls.length, 0, 'a cancelled step sends nothing');
  // A step cancelled while the host works ends at once; the host's own time limit takes care of the call.
  const slow = hostDriver(fakeHost({ windows: () => new Promise(() => undefined) }).host, config);
  const running = new AbortController();
  const pending = slow.run({ action: 'list_windows' }, APPS, running.signal);
  running.abort(new Error('cancelled by test'));
  await assert.rejects(pending, /cancelled by test/);
}));

test('computer_windows, computer_tree and computer_act through the facade on the host driver keep their tool results', () => withRoot(async (root) => {
  const config = configFor(root);
  const db = openStore(config.stateDir);
  const { host, calls } = fakeHost();
  const facade = new ComputerFacade(config, db, hostDriver(host, config));
  const server = new McpServer({ name: 'host-driver-test', version: '1.0.0' });
  facade.register(server, 'local');
  const client = new Client({ name: 'host-driver-test-client', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await client.callTool({ name, arguments: args }) as { content: { type: string; text?: string }[]; isError?: boolean };
    return { isError: reply.isError === true, value: JSON.parse(reply.content.find((block) => block.type === 'text')?.text ?? '{}') as Record<string, unknown> };
  };
  try {
    const windows = await call('computer_windows');
    assert.equal(windows.value.contentTrust, 'untrusted');
    assert.equal((windows.value.windows as { handle: number }[])[0]!.handle, 4242);
    const tree = await call('computer_tree', { window: 4242 });
    assert.ok((tree.value.elements as { type: string }[]).some((e) => e.type === 'Document'));
    const typed = await call('computer_act', { step: { action: 'type_text', window: 4242, text: 'مرحبا' } });
    assert.equal(typed.value.done, true);
    const key = await call('computer_act', { step: { action: 'press_key', window: 4242, key: '%{F4}' } });
    assert.equal(key.isError, true);
    assert.match(String(key.value.error), /Alt\+f4/);
    // computer_screenshot without screen Vision falls back to the driver's PNG.
    const shot = await client.callTool({ name: 'computer_screenshot', arguments: { window: 4242, maxWidth: 800 } }) as { content: { type: string; mimeType?: string }[] };
    assert.equal(shot.content.find((block) => block.type === 'image')?.mimeType, 'image/png');
    const missing = await call('computer_tree', { window: 9999 });
    assert.equal(missing.isError, true);
    assert.match(String(missing.value.error), /does not exist/);
    assert.ok(calls.every((c) => !('allowedApps' in c.args) || (c.args.allowedApps as string[]).every((app) => config.computerUse!.allowedApps.includes(app))));
  } finally { await client.close(); db.close(); }
}));

test('computer_task jobs run on the host driver: execute passes it to the steps and the daemon hands over the shared one', () => withRoot(async (root) => {
  const config = configFor(root);
  mkdirSync(join(root, 'out'));
  const { host, calls } = fakeHost();
  const job: Job = { id: 'j', kind: 'computer_task', source: 'desktop', status: 'running', createdAt: '', updatedAt: '', result: null, error: null, cancelRequested: false, attempts: 1, origin: 'local',
    prompt: JSON.stringify([{ action: 'list_windows' }, { action: 'press_key', window: 4242, key: '^a' }, { action: 'screenshot', window: 4242 }]), destination: join(root, 'out', 'shot.png') };
  const result = JSON.parse(await execute(job, new ExecutionPolicy(config), signal(), config, { computer: hostDriver(host, config) })) as { steps: Record<string, unknown>[] };
  assert.deepEqual(calls.map((c) => c.action), ['windows', 'input', 'window_bounds', 'capture', 'png', 'drop']);
  assert.deepEqual(result.steps.map((s) => s.action), ['list_windows', 'press_key', 'screenshot']);
  assert.equal(readFileSync(join(root, 'out', 'shot.png')).toString(), 'fake-png', 'the PNG is written to the destination');
  assert.equal(result.steps[2]!.pngBase64, undefined);

  // The stop between steps ends a job on the host driver too.
  setStop(config.stateDir, 'test');
  await assert.rejects(execute({ ...job, destination: undefined }, new ExecutionPolicy(config), signal(), config, { computer: hostDriver(host, config) }), /emergency stop/);
  clearStop(config.stateDir);

  // The workbenches create the host driver exactly when a desktop host exists (Windows, desktop control on); the daemon passes it to every job.
  const benches = createWorkbenches(config, new ExecutionPolicy(config));
  try { assert.equal(benches.computerDriver !== undefined, process.platform === 'win32'); } finally { await benches.close(); }
  const off = createWorkbenches({ ...config, computerUse: undefined }, new ExecutionPolicy(config));
  try { assert.equal(off.computerDriver, undefined, 'no desktop control, no driver'); } finally { await off.close(); }

  const seen: JobServices[] = [];
  const daemonConfig = { ...config, stateDir: join(root, 'daemon-state') };
  const ledger = new Ledger(daemonConfig.stateDir);
  try {
    const id = ledger.submit({ kind: 'computer_task', source: 'desktop', prompt: JSON.stringify([{ action: 'list_windows' }]) });
    const daemon = new Daemon(daemonConfig, { handleSignals: false, relay: false, execute: async (_job, _policy, _signal, _config, services) => { seen.push(services ?? {}); return '{"verified":true}'; } });
    const running = daemon.run();
    const deadline = Date.now() + 8_000;
    while (ledger.get(id)?.status !== 'succeeded') { if (Date.now() > deadline) throw new Error('job did not finish'); await new Promise((done) => setTimeout(done, 25)); }
    daemon.stop();
    await running;
    assert.equal(seen.length, 1);
    assert.equal(typeof seen[0]!.computer?.run === 'function', process.platform === 'win32', 'the computer_task executor receives the shared host driver');
  } finally { ledger.close(); }
}));
