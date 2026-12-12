import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { runComputerTask } from '../src/computer-use.js';
import { loadConfig } from '../src/config.js';
import { DesktopHost } from '../src/desktop-host.js';
import { appsAt, clearStop, decideApproval, ensureApprovalTable, listApprovals, readStop, stopFile, tierFor } from '../src/desktop-guard.js';
import { ComputerFacade, VisionFacade } from '../src/interactive.js';
import { ExecutionPolicy } from '../src/policy.js';
import { openStore } from '../src/store.js';
import type { Config, DesktopTier } from '../src/types.js';
import { Vision } from '../src/vision.js';
import { WindowManager } from '../src/window-manager.js';

type Reply = { error?: string; approvalId?: string; windows?: unknown[]; tiers?: Record<string, string>; window?: { handle: number }; stopped?: boolean };
const WINDOW = { handle: 4242, title: 'Untitled - Notepad', app: 'notepad.exe', pid: 7, minimized: false, maximized: false, foreground: true, display: 0, bounds: [300, 300, 900, 600] };

function configFor(root: string, computerUse: Config['computerUse'], remoteDesktop?: Record<string, DesktopTier>, remoteComputer = true): Config {
  return {
    stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [], computerUse,
    remote: { relayUrl: 'https://relay.example', readRoots: [root], writeRoots: [root], allowedKinds: [],
      interactive: { sessions: false, commands: [], git: false, memory: false, browser: false, computer: remoteComputer, bridge: false, ...(remoteDesktop ? { desktop: remoteDesktop } : {}) } },
  };
}

async function connect(config: Config, origin: 'local' | 'remote') {
  const db = openStore(config.stateDir);
  const hostCalls: string[] = []; const driverCalls: { action: string; apps: string[] }[] = [];
  const host = {
    request: async (action: string, args: Record<string, unknown> = {}) => {
      hostCalls.push(action);
      if (action === 'apps') return { apps: [{ app: 'notepad.exe', launchPath: 'C:\\Windows\\System32\\notepad.exe', running: 1, windows: 1 }], windows: [WINDOW] };
      if (action === 'launch') return { app: args.app, path: 'C:\\Windows\\System32\\notepad.exe', pid: 7, window: WINDOW };
      if (action === 'displays') return { displays: [{ index: 0, primary: true, name: 'D0', scale: 1, bounds: [0, 0, 1920, 1080], workArea: [0, 0, 1920, 1040] }], virtual: [0, 0, 1920, 1080] };
      if (action === 'capture') return { id: 'abcdef012345', width: 1920, height: 1080, x: 0, y: 0, masked: 1 };
      if (action === 'fit') return { mime: 'image/png', data: 'AAAA', width: 10, height: 10, scale: 1, quality: 100, chars: 4, overBudget: false, region: [] };
      throw new Error(`unexpected ${action}`);
    },
    telemetry: () => ({ running: false, starts: 0, restarts: 0, actions: {} }),
  } as unknown as DesktopHost;
  const driver = { run: async (step: { action: string }, apps: string[]) => { driverCalls.push({ action: step.action, apps }); return { ok: true, windows: [] }; } };
  const vision = new Vision(host);
  const facade = new ComputerFacade(config, db, driver, vision, new WindowManager(host, config));
  const server = new McpServer({ name: 'guard-test', version: '1.0.0' });
  facade.register(server, origin);
  new VisionFacade(vision, host, db, config).register(server, origin);
  const client = new Client({ name: 'guard-test-client', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await client.callTool({ name, arguments: args }) as { content: { type: string; text?: string }[]; isError?: boolean };
    const text = reply.content.find((block) => block.type === 'text')?.text ?? '{}';
    return { isError: reply.isError === true, value: JSON.parse(text) as Reply };
  };
  const audit = () => (db.prepare("SELECT tool, detail FROM interactive_audit WHERE tool LIKE 'desktop:%' OR tool LIKE 'computer:%' ORDER BY rowid").all() as { tool: string; detail: string }[]);
  const tools = async () => (await client.listTools()).tools.map((tool) => tool.name);
  return { db, call, audit, tools, hostCalls, driverCalls, close: async () => { await client.close(); db.close(); } };
}

const withRoot = async (run: (root: string) => Promise<void> | void) => {
  const root = mkdtempSync(join(tmpdir(), 'nas-guard-test-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};

test('pending approvals remain visible behind recent decided history; a second decision cannot replace the first', () => withRoot((root) => {
  const db = openStore(join(root, 'state'));
  try {
    ensureApprovalTable(db);
    const insert = db.prepare('INSERT INTO desktop_approvals (id, origin, action, detail, args_sha, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const now = Date.now();
    insert.run('old-pending', 'remote', 'test', 'test', 'hash', 'pending', new Date(now - 120_000).toISOString());
    for (let i = 0; i < 60; i++) insert.run(`decided-${i}`, 'remote', 'test', 'test', 'hash', 'denied', new Date(now - 60_000 + i).toISOString());
    insert.run('expired-pending', 'remote', 'test', 'test', 'hash', 'pending', new Date(now - 20 * 60_000).toISOString());
    assert.deepEqual(listApprovals(db, true).map((entry) => entry.id), ['old-pending']);
    assert.equal(decideApproval(db, 'old-pending', false).status, 'denied');
    assert.throws(() => decideApproval(db, 'old-pending', true), /already denied/);
    assert.deepEqual(listApprovals(db, true), []);
  } finally { db.close(); }
}));

test('tiers: the PC keeps today\'s rights by default, a remote client gets observe unless granted more, and never above the PC', () => withRoot((root) => {
  const local = configFor(root, { enabled: true, allowedApps: ['notepad.exe', 'mspaint.exe'], apps: { 'mspaint.exe': 'observe' } }, { 'notepad.exe': 'manage', 'mspaint.exe': 'manage' });
  assert.equal(tierFor(local, 'local', 'notepad.exe'), 'interact', 'unchanged default on the PC');
  assert.equal(tierFor(local, 'local', 'mspaint.exe'), 'observe');
  assert.equal(tierFor(local, 'remote', 'notepad.exe'), 'interact', 'remote is capped at the PC tier');
  assert.equal(tierFor(local, 'remote', 'mspaint.exe'), 'observe');
  assert.deepEqual(appsAt(local, 'local', 'interact'), ['notepad.exe']);
  const noGrant = configFor(root, { enabled: true, allowedApps: ['notepad.exe'], manage: true });
  assert.equal(tierFor(noGrant, 'remote', 'notepad.exe'), 'observe', 'remote without a grant is observe only');
  assert.equal(tierFor(configFor(root, { enabled: true, allowedApps: ['notepad.exe'] }, undefined, false), 'remote', 'notepad.exe'), undefined, 'remote computer off: nothing');
  assert.equal(tierFor(noGrant, 'local', 'cmd.exe'), undefined, 'not permitted: nothing');
}));

test('denied applications can never be permitted, and tiers are validated', () => withRoot((root) => {
  const file = join(root, 'config.json');
  const load = (extra: Record<string, unknown>) => { writeFileSync(file, JSON.stringify({ stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], ...extra })); return loadConfig(file); };
  assert.throws(() => load({ computerUse: { enabled: true, allowedApps: ['notepad.exe', 'KeePass.exe'] } }), /keepass\.exe, which is a denied application/);
  assert.throws(() => load({ computerUse: { enabled: true, allowedApps: ['notepad.exe', 'vault.exe'], deniedApps: ['vault.exe'] } }), /vault\.exe, which is a denied/);
  assert.throws(() => load({ computerUse: { enabled: true, allowedApps: ['notepad.exe'], apps: { 'notepad.exe': 'admin' } } }), /must be observe, interact or manage/);
  assert.throws(() => load({ computerUse: { enabled: true, allowedApps: ['notepad.exe'], apps: { 'mspaint.exe': 'observe' } } }), /not in allowedApps/);
  assert.throws(() => load({ computerUse: { enabled: true, allowedApps: ['notepad.exe'], approve: ['format'] } }), /approve may list/);
  const ok = load({ computerUse: { enabled: true, allowedApps: ['notepad.exe'], apps: { 'Notepad.exe': 'observe' }, approve: ['launch', 'act'] },
    remote: { relayUrl: 'https://relay.example', readRoots: [root], writeRoots: [root], interactive: { computer: true, desktop: { 'notepad.exe': 'interact' } } } });
  assert.equal(ok.computerUse?.apps?.['notepad.exe'], 'observe');
  assert.equal(ok.remote?.interactive.desktop?.['notepad.exe'], 'interact');
}));

test('an application at observe can be looked at but not acted on, and the refusal is audited before anything runs', async () => withRoot(async (root) => {
  const fx = await connect(configFor(root, { enabled: true, allowedApps: ['notepad.exe'], apps: { 'notepad.exe': 'observe' } }), 'local');
  try {
    assert.equal((await fx.call('computer_windows')).isError, false);
    assert.deepEqual(fx.driverCalls[0], { action: 'list_windows', apps: ['notepad.exe'] });
    const act = await fx.call('computer_act', { step: { action: 'type_text', window: 4242, text: 'x' } });
    assert.equal(act.isError, true);
    assert.match(act.value.error ?? '', /No permitted application allows interact/);
    assert.equal(fx.driverCalls.length, 1, 'the driver never saw the refused step');
    assert.ok(fx.audit().some((row) => row.tool === 'computer:type_text' && /refused/.test(row.detail)));
    assert.ok(!(await fx.tools()).includes('desktop_launch'), 'no manage tools without the manage tier');
  } finally { await fx.close(); }
}));

test('a remote launch waits for the owner: approval_required, approved once on the PC, then single use', async () => withRoot(async (root) => {
  const config = configFor(root, { enabled: true, allowedApps: ['notepad.exe'], manage: true, screenCapture: true }, { 'notepad.exe': 'manage' });
  const fx = await connect(config, 'remote');
  try {
    const asked = await fx.call('desktop_launch', { app: 'notepad.exe' });
    assert.equal(asked.isError, true);
    assert.equal(asked.value.error, 'approval_required');
    const id = asked.value.approvalId!;
    assert.ok(!fx.hostCalls.includes('launch'), 'nothing was launched');
    assert.equal((await fx.call('desktop_launch', { app: 'notepad.exe', approvalId: id })).value.error, 'approval_required', 'still pending');
    assert.equal(listApprovals(fx.db, true).length, 1);
    decideApproval(fx.db, id, true);
    const mismatch = await fx.call('desktop_close_app', { app: 'notepad.exe', approvalId: id });
    assert.match(mismatch.value.error ?? '', /different operation/);
    const ran = await fx.call('desktop_launch', { app: 'notepad.exe', approvalId: id });
    assert.equal(ran.isError, false);
    assert.equal(ran.value.window?.handle, 4242);
    assert.match((await fx.call('desktop_launch', { app: 'notepad.exe', approvalId: id })).value.error ?? '', /already used/);

    const denied = (await fx.call('desktop_launch', { app: 'notepad.exe' })).value.approvalId!;
    decideApproval(fx.db, denied, false);
    assert.match((await fx.call('desktop_launch', { app: 'notepad.exe', approvalId: denied })).value.error ?? '', /is denied/);
    const late = (await fx.call('desktop_launch', { app: 'notepad.exe' })).value.approvalId!;
    fx.db.prepare('UPDATE desktop_approvals SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 20 * 60_000).toISOString(), late);
    assert.throws(() => decideApproval(fx.db, late, true), /already expired/);

    const screen = await fx.call('desktop_capture', { target: { type: 'display', index: 0 } });
    assert.match(screen.value.error ?? '', /available on the PC only/);
    const audit = fx.audit();
    assert.ok(audit.some((row) => row.tool === 'desktop:approval' && /waiting for the owner/.test(row.detail)));
    assert.ok(audit.some((row) => row.tool === 'desktop:approval' && /approved by the owner/.test(row.detail)));
    assert.ok(audit.some((row) => row.tool === 'desktop:launch' && row.detail.includes(`approval ${id}`)));
  } finally { await fx.close(); }
}));

test('a present stop marker is fail-closed even if its contents claim otherwise', () => withRoot((root) => {
  writeFileSync(stopFile(root), JSON.stringify({ stopped: false, reason: 'test' }));
  assert.equal(readStop(root).stopped, true);
  writeFileSync(stopFile(root), 'invalid JSON');
  assert.equal(readStop(root).stopped, true);
  clearStop(root);
  assert.equal(readStop(root).stopped, false);
}));

test('the emergency stop refuses every desktop call from every connection and the computer_task job, until the owner resumes', async () => withRoot(async (root) => {
  const config = configFor(root, { enabled: true, allowedApps: ['notepad.exe'], manage: true, screenCapture: true }, { 'notepad.exe': 'observe' });
  const local = await connect(config, 'local');
  const remote = await connect(config, 'remote');
  try {
    const pictured = await local.call('desktop_capture', { target: { type: 'display', index: 0 } });
    assert.equal(pictured.isError, false, 'works before the stop');
    const stop = await remote.call('desktop_stop', { reason: 'test' });
    assert.equal(stop.value.stopped, true, 'a remote client may throw the stop');
    assert.equal(readStop(config.stateDir).by, 'remote session');
    for (const [fx, name, args] of [[local, 'computer_windows', {}], [local, 'desktop_apps', {}], [local, 'desktop_launch', { app: 'notepad.exe' }],
      [local, 'desktop_displays', {}], [local, 'vision_view', { captureId: 'abcdef012345' }], [remote, 'computer_windows', {}]] as const) {
      const reply = await fx.call(name, args);
      assert.equal(reply.isError, true, `${name} is refused`);
      assert.match(reply.value.error ?? '', /stopped by the emergency stop/, name);
    }
    assert.ok(!remote.hostCalls.includes('launch') && !local.hostCalls.includes('launch'));
    const job = { id: 'j', kind: 'computer_task' as const, source: 'desktop', prompt: JSON.stringify([{ action: 'list_windows' }]), status: 'running' as const,
      createdAt: '', updatedAt: '', result: null, error: null, cancelRequested: false, attempts: 1, origin: 'local' as const };
    await assert.rejects(runComputerTask(job, new ExecutionPolicy(config), config, new AbortController().signal, { run: async () => ({}) }), /emergency stop/);
    assert.ok(!(await remote.tools()).includes('desktop_resume'), 'no connection can resume');
    clearStop(config.stateDir);
    assert.equal((await local.call('computer_windows')).isError, false, 'works again after the owner resumes');
    assert.ok(remote.audit().some((row) => row.tool === 'desktop:stop'));
  } finally { await local.close(); await remote.close(); }
}));

test('a desktop host that runs as Administrator is refused unless allowed', async () => withRoot(async (root) => {
  const script = join(root, 'elevated.cjs');
  writeFileSync(script, `require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => { const { rid } = JSON.parse(line);
    process.stdout.write(JSON.stringify({ rid, ok: true, result: { pong: true, elevated: true } }) + '\\n'); });`);
  const refused = new DesktopHost({ command: process.execPath, args: [script] });
  try { await assert.rejects(refused.request('ping'), /Administrator/); } finally { refused.stop(true); }
  const allowed = new DesktopHost({ command: process.execPath, args: [script] }, { allowElevated: true });
  try { assert.equal((await allowed.request<{ pong: boolean }>('ping')).pong, true); assert.equal(allowed.telemetry().elevated, true); } finally { allowed.stop(true); }
}));
