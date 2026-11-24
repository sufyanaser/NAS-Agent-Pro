import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { loadConfig } from '../src/config.js';
import type { DesktopHost } from '../src/desktop-host.js';
import { ComputerFacade } from '../src/interactive.js';
import { openStore } from '../src/store.js';
import type { Config } from '../src/types.js';
import { Vision } from '../src/vision.js';
import { WindowManager, rectOnDisplay } from '../src/window-manager.js';

const DISPLAYS = { displays: [
  { index: 0, primary: true, name: 'D0', scale: 1, bounds: [0, 0, 3840, 1080], workArea: [0, 0, 3840, 1032] },
  { index: 1, primary: false, name: 'D1', scale: 1, bounds: [3840, 0, 2560, 1080], workArea: [3840, 0, 2560, 1080] },
], virtual: [0, 0, 6400, 1080] };
const WINDOW = { handle: 4242, title: 'Untitled - Notepad', app: 'notepad.exe', pid: 7, minimized: false, maximized: false, foreground: true, display: 0, bounds: [300, 300, 900, 600] };

/** A stand-in for the desktop host that records every request and answers like the real one (including PowerShell's {} for an empty list). */
function fakeHost() {
  const calls: { action: string; args: Record<string, unknown> }[] = [];
  const host = {
    request: async (action: string, args: Record<string, unknown> = {}) => {
      calls.push({ action, args });
      switch (action) {
        case 'displays': return DISPLAYS;
        case 'apps': return { apps: [{ app: 'notepad.exe', launchPath: 'C:\\Windows\\System32\\notepad.exe', running: 1, windows: 1 }], windows: [WINDOW] };
        case 'launch': return { app: args.app, path: 'C:\\Windows\\System32\\notepad.exe', pid: 7, window: WINDOW };
        case 'window': return args.op === 'place' ? { ...WINDOW, bounds: [args.x, args.y, args.width, args.height] } : { ...WINDOW, maximized: args.op === 'maximize' };
        case 'close_app': return { app: args.app, asked: 1, stillOpen: {} };
        default: throw new Error(`unexpected ${action}`);
      }
    },
  } as unknown as DesktopHost;
  return { host, calls };
}

type Reply = { error?: string; contentTrust?: string; windows?: { handle: number; bounds: unknown }[]; window?: { handle: number }; bounds?: unknown; maximized?: boolean; stillOpen?: unknown[] };

async function connect(computerUse: Config['computerUse']) {
  const root = mkdtempSync(join(tmpdir(), 'nas-windows-test-'));
  const config: Config = { stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [], computerUse };
  const db = openStore(config.stateDir);
  const { host, calls } = fakeHost();
  const facade = new ComputerFacade(config, db, { run: async () => ({ ok: true }) }, new Vision(host), new WindowManager(host, config));
  const server = new McpServer({ name: 'windows-test', version: '1.0.0' });
  facade.register(server, 'local');
  const client = new Client({ name: 'windows-test-client', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await client.callTool({ name, arguments: args }) as { content: { text: string }[]; isError?: boolean };
    return { isError: reply.isError === true, value: JSON.parse(reply.content[0]!.text) as Reply };
  };
  const audit = () => db.prepare('SELECT tool, detail FROM interactive_audit ORDER BY rowid').all() as { tool: string; detail: string }[];
  const tools = async () => (await client.listTools()).tools.map((tool) => tool.name);
  return { call, calls, audit, tools, close: async () => { await client.close(); db.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('without computerUse.manage only the read-only application list is offered', async () => {
  const fx = await connect({ enabled: true, allowedApps: ['notepad.exe'] });
  try {
    const names = await fx.tools();
    assert.ok(names.includes('desktop_apps'));
    for (const name of ['desktop_launch', 'desktop_window', 'desktop_close_app']) assert.ok(!names.includes(name), `${name} is not offered`);
    const apps = await fx.call('desktop_apps');
    assert.equal(apps.isError, false);
    assert.equal(apps.value.contentTrust, 'untrusted');
    assert.equal(apps.value.windows![0]!.handle, 4242);
    assert.deepEqual(apps.value.windows![0]!.bounds, { x: 300, y: 300, width: 900, height: 600 });
    assert.deepEqual(fx.calls[0]!.args.allowedApps, ['notepad.exe'], 'the host is always told which applications are permitted');
  } finally { await fx.close(); }
});

test('managed operations are limited to permitted applications, read back, and audited with their outcome', async () => {
  const fx = await connect({ enabled: true, allowedApps: ['notepad.exe'], manage: true, launchPaths: { 'notepad.exe': 'C:\\Windows\\System32\\notepad.exe' } });
  try {
    const refused = await fx.call('desktop_launch', { app: 'cmd.exe' });
    assert.equal(refused.isError, true);
    assert.match(refused.value.error ?? '', /not permitted/);
    assert.ok(!fx.calls.some((call) => call.action === 'launch'), 'a refused launch never reaches the host');

    const launched = await fx.call('desktop_launch', { app: 'Notepad.exe' });
    assert.equal(launched.value.window?.handle, 4242);
    const launch = fx.calls.find((call) => call.action === 'launch')!;
    assert.equal(launch.args.app, 'notepad.exe');
    assert.deepEqual(launch.args.launchPaths, { 'notepad.exe': 'C:\\Windows\\System32\\notepad.exe' });

    const placed = await fx.call('desktop_window', { window: 4242, op: 'place', x: 10, y: 20, width: 800, height: 500 });
    assert.deepEqual(placed.value.bounds, { x: 10, y: 20, width: 800, height: 500 });
    assert.match((await fx.call('desktop_window', { window: 4242, op: 'place', x: 10 })).value.error ?? '', /needs x, y, width and height/);
    assert.equal((await fx.call('desktop_window', { window: 4242, op: 'maximize' })).value.maximized, true);

    const moved = await fx.call('desktop_window', { window: 4242, op: 'display', index: 1 });
    assert.deepEqual(moved.value.bounds, { x: 3840 + 830, y: 240, width: 900, height: 600 }, 'centred on display 1 with its size kept');
    assert.match((await fx.call('desktop_window', { window: 4242, op: 'display', index: 7 })).value.error ?? '', /no display 7/);

    const closed = await fx.call('desktop_close_app', { app: 'notepad.exe', window: 4242 });
    assert.deepEqual(closed.value.stillOpen, [], 'an empty list written by PowerShell as {} is read as empty');

    const audit = fx.audit();
    assert.ok(audit.some((row) => row.tool === 'desktop:launch' && /refused or failed/.test(row.detail)), 'the refusal is audited');
    assert.ok(audit.some((row) => row.tool === 'desktop:launch' && /notepad\.exe ok \d+ ms/i.test(row.detail)));
    assert.ok(audit.some((row) => row.tool === 'desktop:window:place'));
    assert.ok(audit.some((row) => row.tool === 'desktop:close'));
  } finally { await fx.close(); }
});

test('a window moved to a smaller display is shrunk to its work area', () => {
  const small = { index: 2, primary: false, name: 'D2', scale: 1, bounds: { x: 1079, y: -1080, width: 1920, height: 1080 }, workArea: { x: 1079, y: -1080, width: 1920, height: 1040 } };
  assert.deepEqual(rectOnDisplay({ width: 2500, height: 1200 }, small), { x: 1079, y: -1080, width: 1920, height: 1040 });
  assert.deepEqual(rectOnDisplay({ width: 20, height: 20 }, small), { x: 1079 + 900, y: -1080 + 480, width: 120, height: 80 });
});

test('the configuration accepts manage and launch paths only for permitted applications', () => {
  const root = mkdtempSync(join(tmpdir(), 'nas-windows-config-'));
  const file = join(root, 'config.json');
  const load = (computerUse: unknown) => { writeFileSync(file, JSON.stringify({ stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], computerUse })); return loadConfig(file); };
  try {
    const ok = load({ enabled: true, allowedApps: ['Notepad.exe'], manage: true, launchPaths: { 'notepad.exe': 'C:\\Windows\\System32\\notepad.exe' } });
    assert.equal(ok.computerUse?.manage, true);
    assert.equal(ok.computerUse?.launchPaths?.['notepad.exe'], 'C:\\Windows\\System32\\notepad.exe');
    assert.equal(load({ enabled: true, allowedApps: ['notepad.exe'] }).computerUse?.manage, undefined, 'off unless set');
    assert.throws(() => load({ enabled: true, allowedApps: ['notepad.exe'], manage: 'yes' }), /manage must be true or false/);
    assert.throws(() => load({ enabled: true, allowedApps: ['notepad.exe'], launchPaths: { 'cmd.exe': 'C:\\Windows\\System32\\cmd.exe' } }), /must be in allowedApps/);
    assert.throws(() => load({ enabled: true, allowedApps: ['notepad.exe'], launchPaths: { 'notepad.exe': 'C:\\Windows\\System32\\cmd.exe' } }), /absolute path of notepad.exe/);
    assert.throws(() => load({ enabled: true, allowedApps: ['notepad.exe'], launchPaths: { 'notepad.exe': 'notepad.exe' } }), /absolute path/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
