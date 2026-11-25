import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import type { DesktopHost } from '../src/desktop-host.js';
import { clearStop, decideApproval, setStop, stopFile } from '../src/desktop-guard.js';
import { InputControl, parseKeyCombo } from '../src/input-control.js';
import { ComputerFacade } from '../src/interactive.js';
import { openStore } from '../src/store.js';
import type { Config, DesktopTier } from '../src/types.js';
import { Vision } from '../src/vision.js';
import { WindowManager } from '../src/window-manager.js';

const WINDOWS: Record<number, string> = { 4242: 'notepad.exe', 5151: 'mspaint.exe' };
const ELEMENT = { id: 'e0123456789', name: 'Text editor', automationId: 'RichEditD2DPT', controlType: 'Document', className: 'RichEditD2DPT', enabled: true, offscreen: false,
  bounds: [110, 260, 780, 500], patterns: ['value', 'text'], value: 'hello', readOnly: false };

/** A stand-in for the desktop host: it refuses a window whose application is not in the list it is given, like the real one. */
function fakeHost() {
  const calls: { action: string; args: Record<string, unknown> }[] = [];
  const host = {
    request: async (action: string, args: Record<string, unknown> = {}) => {
      calls.push({ action, args });
      const app = WINDOWS[Number(args.window)];
      if (!app) throw new Error('The window does not exist');
      if (!(args.allowedApps as string[]).includes(app)) throw new Error('The window belongs to an application that is not permitted');
      switch (action) {
        // One element, written by Windows PowerShell as the element itself rather than a one-element list.
        case 'uia_find': return { elements: ELEMENT, visited: 12, truncated: false, window: [100, 200, 800, 600] };
        case 'uia_act': return { op: args.op, done: true, element: { ...ELEMENT, toggle: args.op === 'toggle' ? 'On' : undefined }, ...(args.op === 'read' ? { text: 'hello' } : {}), window: [100, 200, 800, 600] };
        case 'input': return { op: args.op, window: args.window, foreground: true, layout: '04010801', ...(args.op === 'type' ? { typed: String(args.text).length } : {}) };
        default: throw new Error(`unexpected ${action}`);
      }
    },
  } as unknown as DesktopHost;
  return { host, calls };
}

type Reply = { error?: string; approvalId?: string; contentTrust?: string; elements?: { id: string; center: { x: number; y: number }; bounds: unknown }[]; truncated?: boolean;
  text?: string; done?: boolean; typed?: number; element?: { toggle?: string } };

function configFor(root: string, computerUse: Config['computerUse'], remoteDesktop?: Record<string, DesktopTier>): Config {
  return {
    stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [], computerUse,
    remote: { relayUrl: 'https://relay.example', readRoots: [root], writeRoots: [root], allowedKinds: [],
      interactive: { sessions: false, commands: [], git: false, memory: false, browser: false, computer: true, bridge: false, ...(remoteDesktop ? { desktop: remoteDesktop } : {}) } },
  };
}

async function connect(config: Config, origin: 'local' | 'remote' = 'local') {
  const db = openStore(config.stateDir);
  const { host, calls } = fakeHost();
  const facade = new ComputerFacade(config, db, { run: async () => ({ ok: true }) }, new Vision(host), new WindowManager(host, config), new InputControl(host, config));
  const server = new McpServer({ name: 'input-test', version: '1.0.0' });
  facade.register(server, origin);
  const client = new Client({ name: 'input-test-client', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await client.callTool({ name, arguments: args }) as { content: { type: string; text?: string }[]; isError?: boolean };
    return { isError: reply.isError === true, value: JSON.parse(reply.content.find((block) => block.type === 'text')?.text ?? '{}') as Reply };
  };
  const audit = () => db.prepare("SELECT tool, detail FROM interactive_audit WHERE tool LIKE 'desktop:%' ORDER BY rowid").all() as { tool: string; detail: string }[];
  const tools = async () => (await client.listTools()).tools;
  return { db, call, calls, audit, tools, close: async () => { await client.close(); db.close(); } };
}

const withRoot = async (run: (root: string) => Promise<void> | void) => {
  const root = mkdtempSync(join(tmpdir(), 'nas-input-test-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};

test('key combinations are an allowlist of virtual keys: Ctrl, Shift and Alt only, nothing that acts on the desktop', () => {
  assert.deepEqual(parseKeyCombo('ctrl+a'), { modifiers: ['ctrl'], key: 'a' });
  assert.deepEqual(parseKeyCombo('Shift + Ctrl + End'), { modifiers: ['ctrl', 'shift'], key: 'end' }, 'modifiers in a fixed order, case and spaces ignored');
  assert.deepEqual(parseKeyCombo('Esc'), { modifiers: [], key: 'escape' });
  assert.deepEqual(parseKeyCombo('alt+f'), { modifiers: ['alt'], key: 'f' });
  assert.deepEqual(parseKeyCombo('F12'), { modifiers: [], key: 'f12' });
  assert.deepEqual(parseKeyCombo('ctrl+ArrowLeft'), { modifiers: ['ctrl'], key: 'left' });
  for (const [combo, reason] of [['ctrl+alt+delete', /Ctrl\+Alt/], ['ctrl+alt+a', /Ctrl\+Alt/], ['win+r', /modifier win/], ['meta+l', /modifier meta/], ['alt+f4', /acts on windows/],
    ['alt+tab', /acts on windows/], ['alt+space', /acts on windows/], ['ctrl+escape', /Ctrl\+Escape/], ['ctrl+shift+escape', /Ctrl\+Escape/], ['f13', /not in the permitted set/],
    ['ctrl+printscreen', /not in the permitted set/], ['ctrl+', /not understood/], ['a+b', /modifier a/]] as const) {
    assert.throws(() => parseKeyCombo(combo), reason, combo);
  }
});

test('desktop_find searches at the observe tier and returns ids, bounds and a click point in window coordinates', () => withRoot(async (root) => {
  const fx = await connect(configFor(root, { enabled: true, allowedApps: ['notepad.exe', 'mspaint.exe'], apps: { 'mspaint.exe': 'observe' } }));
  try {
    const names = (await fx.tools()).map((tool) => tool.name);
    for (const name of ['desktop_find', 'desktop_element', 'desktop_input', 'computer_act']) assert.ok(names.includes(name), `${name} is offered`);
    const found = await fx.call('desktop_find', { window: 5151, controlType: 'Document' });
    assert.equal(found.isError, false, found.value.error);
    assert.equal(found.value.contentTrust, 'untrusted');
    assert.equal(found.value.elements?.length, 1, 'a lone element written as an object is read as a list');
    assert.deepEqual(found.value.elements![0]!.bounds, { x: 110, y: 260, width: 780, height: 500 });
    assert.deepEqual(found.value.elements![0]!.center, { x: 400, y: 310 }, 'centre relative to the window frame');
    assert.deepEqual(fx.calls[0]!.args.allowedApps, ['notepad.exe', 'mspaint.exe'], 'reading is allowed for an observe application');
    assert.equal(fx.calls[0]!.args.controlType, 'Document');
    const read = await fx.call('desktop_element', { window: 5151, element: 'e0123456789', op: 'read' });
    assert.equal(read.value.text, 'hello', 'read works at observe');
  } finally { await fx.close(); }
}));

test('input and element operations need the interact tier: an observe application is refused by the host, an observe-only connection before it', () => withRoot(async (root) => {
  const fx = await connect(configFor(root, { enabled: true, allowedApps: ['notepad.exe', 'mspaint.exe'], apps: { 'mspaint.exe': 'observe' } }));
  try {
    const refused = await fx.call('desktop_input', { window: 5151, action: 'click', x: 10, y: 10 });
    assert.equal(refused.isError, true);
    assert.match(refused.value.error ?? '', /not permitted/);
    assert.deepEqual(fx.calls.at(-1)!.args.allowedApps, ['notepad.exe'], 'only interact applications are handed to the host');
    const toggle = await fx.call('desktop_element', { window: 5151, element: 'e0123456789', op: 'toggle' });
    assert.match(toggle.value.error ?? '', /not permitted/);
    const ok = await fx.call('desktop_element', { window: 4242, element: 'e0123456789', op: 'toggle', value: 'on' });
    assert.equal(ok.value.element?.toggle, 'On');
  } finally { await fx.close(); }
  const observeOnly = await connect(configFor(root, { enabled: true, allowedApps: ['notepad.exe'], apps: { 'notepad.exe': 'observe' } }));
  try {
    const refused = await observeOnly.call('desktop_input', { window: 4242, action: 'type', text: 'x' });
    assert.match(refused.value.error ?? '', /No permitted application allows interact/);
    assert.equal(observeOnly.calls.length, 0, 'nothing reaches the host');
  } finally { await observeOnly.close(); }
}));

test('desktop_input sends exact Unicode text and virtual-key shortcuts, and refuses bad requests before the host', () => withRoot(async (root) => {
  const fx = await connect(configFor(root, { enabled: true, allowedApps: ['notepad.exe'] }));
  try {
    const arabic = 'مرحبا بالعالم 123 NAS\nسطر ثان 😀';
    const typed = await fx.call('desktop_input', { window: 4242, action: 'type', text: arabic });
    assert.equal(typed.isError, false, typed.value.error);
    assert.equal(fx.calls.at(-1)!.args.text, arabic, 'the text reaches the host unchanged');
    assert.equal(fx.calls.at(-1)!.args.stopFile, stopFile(join(root, 'state')), 'the host can check the stop between parts');
    await fx.call('desktop_input', { window: 4242, action: 'key', keys: 'Ctrl+A' });
    assert.deepEqual([fx.calls.at(-1)!.args.mods, fx.calls.at(-1)!.args.key, fx.calls.at(-1)!.args.repeat], [['ctrl'], 'a', 1]);
    await fx.call('desktop_input', { window: 4242, action: 'drag', x: 10, y: 20, toX: 200, toY: 220 });
    assert.deepEqual([fx.calls.at(-1)!.args.op, fx.calls.at(-1)!.args.toX, fx.calls.at(-1)!.args.coords], ['drag', 200, 'window']);
    await fx.call('desktop_input', { window: 4242, action: 'double_click', element: 'e0123456789' });
    assert.equal(fx.calls.at(-1)!.args.element, 'e0123456789');
    const before = fx.calls.length;
    for (const [args, reason] of [
      [{ action: 'key', keys: 'ctrl+alt+delete' }, /Ctrl\+Alt/], [{ action: 'key', keys: 'win+r' }, /not permitted/], [{ action: 'key', keys: 'alt+f4' }, /acts on windows/],
      [{ action: 'click' }, /needs x and y/], [{ action: 'drag', x: 1, y: 1 }, /needs a start/], [{ action: 'scroll' }, /needs an amount/], [{ action: 'type' }, /needs text/],
    ] as const) {
      const reply = await fx.call('desktop_input', { window: 4242, ...args });
      assert.equal(reply.isError, true);
      assert.match(reply.value.error ?? '', reason);
    }
    assert.equal(fx.calls.length, before, 'refused requests never reach the host');
    const audit = fx.audit();
    assert.ok(audit.some((row) => row.tool === 'desktop:input:type' && /\(\d+ characters\) ok/.test(row.detail) && !row.detail.includes('مرحبا')), 'typed text is audited by length only');
    assert.ok(audit.some((row) => row.tool === 'desktop:input:key' && /ctrl\+a ok/.test(row.detail)));
  } finally { await fx.close(); }
}));

test('the emergency stop refuses search, element operations and input before the host is reached', () => withRoot(async (root) => {
  const config = configFor(root, { enabled: true, allowedApps: ['notepad.exe'] });
  const fx = await connect(config);
  try {
    setStop(config.stateDir, 'test');
    for (const [tool, args] of [['desktop_find', { window: 4242 }], ['desktop_element', { window: 4242, element: 'e0123456789', op: 'read' }],
      ['desktop_input', { window: 4242, action: 'key', keys: 'ctrl+a' }]] as const) {
      const reply = await fx.call(tool, args);
      assert.match(reply.value.error ?? '', /emergency stop/, tool);
    }
    assert.equal(fx.calls.length, 0);
    assert.ok(fx.audit().some((row) => row.tool === 'desktop:input:key' && /refused or failed/.test(row.detail)), 'refusals are audited');
    clearStop(config.stateDir);
    assert.equal((await fx.call('desktop_input', { window: 4242, action: 'key', keys: 'ctrl+a' })).isError, false, 'works again after the owner resumes');
  } finally { await fx.close(); }
}));

test('remote input waits for the owner when act needs approval, runs once with the approval, and reading needs none', () => withRoot(async (root) => {
  const config = configFor(root, { enabled: true, allowedApps: ['notepad.exe'], approve: ['act'] }, { 'notepad.exe': 'interact' });
  const fx = await connect(config, 'remote');
  try {
    const args = { window: 4242, action: 'type', text: 'مرحبا' };
    const pending = await fx.call('desktop_input', args);
    assert.equal(pending.value.error, 'approval_required');
    assert.equal(fx.calls.length, 0, 'nothing is typed while waiting');
    const id = pending.value.approvalId!;
    decideApproval(fx.db, id, true);
    const changed = await fx.call('desktop_input', { ...args, text: 'other', approvalId: id });
    assert.match(changed.value.error ?? '', /different operation/, 'the approval covers exactly that text');
    const ran = await fx.call('desktop_input', { ...args, approvalId: id });
    assert.equal(ran.isError, false, ran.value.error);
    assert.equal(ran.value.typed, 5);
    assert.match((await fx.call('desktop_input', { ...args, approvalId: id })).value.error ?? '', /already used/);
    const element = await fx.call('desktop_element', { window: 4242, element: 'e0123456789', op: 'invoke' });
    assert.equal(element.value.error, 'approval_required', 'element operations are act too');
    assert.equal((await fx.call('desktop_find', { window: 4242 })).isError, false, 'search needs no approval');
    assert.equal((await fx.call('desktop_element', { window: 4242, element: 'e0123456789', op: 'read' })).isError, false, 'read needs no approval');
    assert.ok(fx.audit().some((row) => /waiting for approval/.test(row.detail)));
  } finally { await fx.close(); }
  const observe = await connect(configFor(root, { enabled: true, allowedApps: ['notepad.exe'] }), 'remote');
  try {
    assert.match((await observe.call('desktop_input', { window: 4242, action: 'click', x: 1, y: 1 })).value.error ?? '', /No permitted application allows interact/, 'remote without a grant is observe only');
  } finally { await observe.close(); }
}));
