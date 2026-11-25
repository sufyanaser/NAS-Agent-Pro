import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import type { SystemProbe, SystemSnapshot } from '../src/app-probe.js';
import { runComputerTask } from '../src/computer-use.js';
import { appsAt, decideApproval, listApprovals, readStop, stopFile, tierFor, tierOfStep } from '../src/desktop-guard.js';
import { DesktopHost } from '../src/desktop-host.js';
import { hostDriver } from '../src/host-driver.js';
import { APPS, Integrations, assessApp } from '../src/integrations.js';
import { BrowserFacade, ComputerFacade, VisionFacade } from '../src/interactive.js';
import type { McpHub } from '../src/mcp-hub.js';
import { TaskOrchestrator, assertSafeRegex, validatePlan, type DesktopCaller, type ToolReply } from '../src/orchestrator.js';
import { ExecutionPolicy } from '../src/policy.js';
import { openStore } from '../src/store.js';
import type { Config, DesktopTier } from '../src/types.js';
import { IMAGE_BUDGET, Vision } from '../src/vision.js';
import { WindowManager } from '../src/window-manager.js';

const WINDOW = { handle: 4242, title: 'Untitled - Notepad', app: 'notepad.exe', pid: 7, minimized: false, maximized: false, foreground: true, display: 0, bounds: [100, 100, 800, 600] };

const withRoot = async (run: (root: string) => Promise<void> | void) => {
  const root = mkdtempSync(join(tmpdir(), 'nas-desktop-hardening-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};

function configFor(root: string, computerUse: Config['computerUse'], remoteDesktop?: Record<string, DesktopTier>): Config {
  return {
    stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [], computerUse,
    remote: { relayUrl: 'https://relay.example', readRoots: [root], writeRoots: [root], allowedKinds: [],
      interactive: { sessions: false, commands: [], git: false, memory: false, browser: false, computer: true, bridge: false, ...(remoteDesktop ? { desktop: remoteDesktop } : {}) } },
  };
}

test('close_window requires manage tier and close approval, and tierFor normalizes case', () => withRoot(async (root) => {
  assert.equal(tierOfStep('close_window'), 'manage');
  assert.equal(tierOfStep('click'), 'interact');
  assert.equal(tierOfStep('read_text'), 'observe');

  const mixed = configFor(root, { enabled: true, allowedApps: ['Notepad.exe'], apps: { 'Notepad.exe': 'interact' } }, { 'NOTEPAD.EXE': 'manage' });
  assert.equal(tierFor(mixed, 'local', 'notepad.exe'), 'interact');
  assert.equal(tierFor(mixed, 'remote', 'Notepad.exe'), 'interact');
  assert.deepEqual(appsAt(mixed, 'local', 'interact'), ['notepad.exe']);

  // computer_task refuses close_window without manage tier.
  const job = { id: 'j', kind: 'computer_task' as const, source: 'desktop', prompt: JSON.stringify([{ action: 'close_window', window: 4242 }]),
    status: 'running' as const, createdAt: '', updatedAt: '', result: null, error: null, cancelRequested: false, attempts: 1, origin: 'local' as const };
  await assert.rejects(runComputerTask(job, new ExecutionPolicy(mixed), mixed, new AbortController().signal, { run: async () => ({}) }), /allows close_window/);

  // Remote client with interact tier only cannot close_window via computer_act.
  const db = openStore(mixed.stateDir);
  const driverCalls: string[] = [];
  const driver = { run: async (step: { action: string }) => { driverCalls.push(step.action); return { done: true }; } };
  const host = { request: async () => ({}), telemetry: () => ({ running: false, starts: 0, restarts: 0, actions: {} }), stop: () => undefined } as unknown as DesktopHost;
  const facade = new ComputerFacade(mixed, db, driver, new Vision(host), new WindowManager(host, mixed));
  const remoteServer = new McpServer({ name: 'close-interact', version: '1.0.0' });
  facade.register(remoteServer, 'remote');
  const remoteClient = new Client({ name: 'close-interact-client', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await remoteServer.connect(b); await remoteClient.connect(a);
  try {
    const refused = await remoteClient.callTool({ name: 'computer_act', arguments: { step: { action: 'close_window', window: 4242 } } }) as { isError?: boolean; content: { text: string }[] };
    assert.equal(refused.isError, true);
    assert.match(refused.content[0]!.text, /allows manage/);
    assert.equal(driverCalls.length, 0);
  } finally { await remoteClient.close(); await remoteServer.close(); db.close(); }

  // Remote client with manage tier and default approve (['launch', 'close']) must obtain 'close' approval for computer_act close_window.
  const manageConfig = configFor(root, { enabled: true, allowedApps: ['notepad.exe'], manage: true }, { 'notepad.exe': 'manage' });
  const db2 = openStore(join(root, 'state2'));
  const driverCalls2: string[] = [];
  const facade2 = new ComputerFacade(manageConfig, db2, { run: async (step) => { driverCalls2.push(step.action); return { done: true }; } }, new Vision(host), new WindowManager(host, manageConfig));
  const srv2 = new McpServer({ name: 'close-manage', version: '1.0.0' });
  facade2.register(srv2, 'remote');
  const cli2 = new Client({ name: 'close-manage-client', version: '1.0.0' });
  const [c, d] = InMemoryTransport.createLinkedPair();
  await srv2.connect(d); await cli2.connect(c);
  try {
    const asked = await cli2.callTool({ name: 'computer_act', arguments: { step: { action: 'close_window', window: 4242 } } }) as { isError?: boolean; content: { text: string }[] };
    assert.equal(asked.isError, true);
    const parsed = JSON.parse(asked.content[0]!.text) as { error: string; action: string; approvalId: string };
    assert.equal(parsed.error, 'approval_required');
    assert.equal(parsed.action, 'close');
    assert.equal(driverCalls2.length, 0);
    decideApproval(db2, parsed.approvalId, true);
    const ok = await cli2.callTool({ name: 'computer_act', arguments: { step: { action: 'close_window', window: 4242 }, approvalId: parsed.approvalId } }) as { isError?: boolean };
    assert.equal(ok.isError, undefined);
    assert.deepEqual(driverCalls2, ['close_window']);
  } finally { await cli2.close(); await srv2.close(); db2.close(); }
}));

test('unapproved remote call does not take desktop lease, desktop_stop stops host, remote budget is clamped, and managed/capture serialize', () => withRoot(async (root) => {
  const config = configFor(root, { enabled: true, allowedApps: ['notepad.exe'], manage: true }, { 'notepad.exe': 'manage' });
  const db = openStore(config.stateDir);
  let stoppedHost = 0;
  let activeHostCalls = 0;
  let maxConcurrent = 0;
  const host = {
    request: async (action: string) => {
      activeHostCalls += 1;
      maxConcurrent = Math.max(maxConcurrent, activeHostCalls);
      await new Promise((done) => setTimeout(done, 25));
      activeHostCalls -= 1;
      if (action === 'launch') return { app: 'notepad.exe', path: 'C:\\Windows\\System32\\notepad.exe', pid: 7, window: WINDOW };
      if (action === 'window_bounds') return { title: WINDOW.title, app: WINDOW.app, minimized: false, bounds: WINDOW.bounds };
      if (action === 'capture') return { id: 'abcdef012345', width: 800, height: 600, x: 100, y: 100 };
      if (action === 'fit') return { mime: 'image/png', data: 'AAAA', width: 800, height: 600, scale: 1, quality: 100, chars: 4, overBudget: false, region: [] };
      if (action === 'apps') return { apps: [], windows: [] };
      throw new Error(`unexpected ${action}`);
    },
    telemetry: () => ({ running: true, starts: 1, restarts: 0, actions: {} }),
    stop: () => { stoppedHost += 1; },
  } as unknown as DesktopHost;

  const vision = new Vision(host);
  const facade = new ComputerFacade(config, db, { run: async () => ({ done: true }) }, vision, new WindowManager(host, config));
  const localSrv = new McpServer({ name: 'local', version: '1.0.0' });
  const remoteSrv = new McpServer({ name: 'remote', version: '1.0.0' });
  facade.register(localSrv, 'local');
  new VisionFacade(vision, host, db, config).register(localSrv, 'local');
  facade.register(remoteSrv, 'remote');
  new VisionFacade(vision, host, db, config).register(remoteSrv, 'remote');
  const local = new Client({ name: 'local-c', version: '1.0.0' });
  const remote = new Client({ name: 'remote-c', version: '1.0.0' });
  const [la, lb] = InMemoryTransport.createLinkedPair();
  const [ra, rb] = InMemoryTransport.createLinkedPair();
  await localSrv.connect(lb); await local.connect(la);
  await remoteSrv.connect(rb); await remote.connect(ra);
  try {
    const pending = await remote.callTool({ name: 'desktop_launch', arguments: { app: 'notepad.exe' } }) as { isError?: boolean; content: { text: string }[] };
    assert.equal(pending.isError, true);
    assert.equal((JSON.parse(pending.content[0]!.text) as { error: string }).error, 'approval_required');
    assert.equal(listApprovals(db, true).length, 1);

    // Local session is NOT locked out by the unapproved remote request, and concurrent capture+launch serialize via chain.
    const [cap, launch] = await Promise.all([
      local.callTool({ name: 'desktop_capture', arguments: { target: { type: 'window', window: 4242 } } }),
      local.callTool({ name: 'desktop_launch', arguments: { app: 'notepad.exe' } }),
    ]);
    assert.equal((cap as { isError?: boolean }).isError, undefined);
    assert.equal((launch as { isError?: boolean }).isError, undefined);
    assert.equal(maxConcurrent, 1, 'capture and managed launch are serialized');

    // Remote budget is clamped at schema level to IMAGE_BUDGET.remote.
    const capOver = await remote.callTool({ name: 'desktop_capture', arguments: { target: { type: 'window', window: 4242 }, budget: IMAGE_BUDGET.remote + 1 } }) as { isError?: boolean; content: { text: string }[] };
    assert.equal(capOver.isError, true);
    assert.match(capOver.content[0]!.text, /66000/);
    const viewOver = await remote.callTool({ name: 'vision_view', arguments: { captureId: 'abcdef012345', budget: IMAGE_BUDGET.remote + 1 } }) as { isError?: boolean; content: { text: string }[] };
    assert.equal(viewOver.isError, true);
    assert.match(viewOver.content[0]!.text, /66000/);

    // desktop_stop calls host.stop() directly in addition to writing the stop file.
    await local.callTool({ name: 'desktop_stop', arguments: { reason: 'urgent' } });
    assert.equal(readStop(config.stateDir).stopped, true);
    assert.equal(stoppedHost, 1);
  } finally { await local.close(); await remote.close(); await localSrv.close(); await remoteSrv.close(); db.close(); }
}));

test('BrowserFacade closes the browser when the lease expires or changes origin, and releases lease inside chain on browser_close', () => withRoot(async (root) => {
  const db = openStore(join(root, 'state'));
  const calls: string[] = [];
  let closeDelayMs = 0;
  const hub = {
    callTool: async (_server: string, tool: string) => {
      calls.push(tool);
      if (tool === 'browser_close' && closeDelayMs > 0) {
        await new Promise((done) => setTimeout(done, closeDelayMs));
      }
      return { content: [{ type: 'text', text: 'ok' }] };
    },
  } as unknown as McpHub;
  let clock = 1_000;
  const browser = new BrowserFacade(hub, db, 'playwright', undefined, { idleMs: 100, now: () => clock });
  const localSrv = new McpServer({ name: 'b-local', version: '1.0.0' });
  const remoteSrv = new McpServer({ name: 'b-remote', version: '1.0.0' });
  browser.register(localSrv, 'local');
  browser.register(remoteSrv, 'remote');
  const local = new Client({ name: 'b-local-c', version: '1.0.0' });
  const remote = new Client({ name: 'b-remote-c', version: '1.0.0' });
  const [la, lb] = InMemoryTransport.createLinkedPair();
  const [ra, rb] = InMemoryTransport.createLinkedPair();
  await localSrv.connect(lb); await local.connect(la);
  await remoteSrv.connect(rb); await remote.connect(ra);
  try {
    await local.callTool({ name: 'browser_snapshot', arguments: {} });
    assert.deepEqual(calls, ['browser_snapshot']);

    // Within idle window, remote is refused without touching the browser.
    const refused = await remote.callTool({ name: 'browser_snapshot', arguments: {} }) as { isError?: boolean; content: { text: string }[] };
    assert.equal(refused.isError, true);
    assert.match(refused.content[0]!.text, /in use by the PC session/);
    assert.deepEqual(calls, ['browser_snapshot']);

    // Queuing remote browser_snapshot while local browser_close is in-flight in chain succeeds cleanly because lease.release happens inside chain.
    closeDelayMs = 30;
    const closing = local.callTool({ name: 'browser_close', arguments: {} });
    await new Promise((done) => setTimeout(done, 5));
    const handedOff = await remote.callTool({ name: 'browser_snapshot', arguments: {} }) as { isError?: boolean };
    await closing;
    closeDelayMs = 0;
    assert.equal(handedOff.isError, undefined, 'remote claim queued behind browser_close sees released lease');
    assert.deepEqual(calls, ['browser_snapshot', 'browser_close', 'browser_snapshot']);

    // Once idle window expires, local taking over triggers browser_close first.
    clock += 200;
    await local.callTool({ name: 'browser_snapshot', arguments: {} });
    assert.deepEqual(calls, ['browser_snapshot', 'browser_close', 'browser_snapshot', 'browser_close', 'browser_snapshot']);

    // Same origin returning after expiry also resets the stale browser session.
    clock += 200;
    await local.callTool({ name: 'browser_snapshot', arguments: {} });
    assert.deepEqual(calls, ['browser_snapshot', 'browser_close', 'browser_snapshot', 'browser_close', 'browser_snapshot', 'browser_close', 'browser_snapshot']);
  } finally { await local.close(); await remote.close(); await localSrv.close(); await remoteSrv.close(); db.close(); }
}));

test('WindowManager and hostDriver pass stopFile to desktop host mutating actions', () => withRoot(async (root) => {
  const config = configFor(root, { enabled: true, allowedApps: ['notepad.exe'], manage: true });
  const expectedStop = stopFile(config.stateDir);
  const hostCalls: { action: string; args: Record<string, unknown> }[] = [];
  const host = {
    request: async (action: string, args: Record<string, unknown> = {}) => {
      hostCalls.push({ action, args });
      if (action === 'launch') return { app: 'notepad.exe', path: 'C:\\Windows\\System32\\notepad.exe', pid: 7, window: WINDOW };
      if (action === 'window') return WINDOW;
      if (action === 'close_app') return { app: 'notepad.exe', asked: 1, stillOpen: [] };
      if (action === 'window_bounds') return { title: WINDOW.title, app: WINDOW.app, minimized: false, bounds: WINDOW.bounds };
      throw new Error(`unexpected ${action}`);
    },
    telemetry: () => ({ running: true, starts: 1, restarts: 0, actions: {} }),
    stop: () => undefined,
  } as unknown as DesktopHost;

  const wm = new WindowManager(host, config);
  await wm.launch('notepad.exe', undefined, ['notepad.exe']);
  await wm.window(4242, 'focus', ['notepad.exe']);
  await wm.place(4242, { x: 10, y: 20, width: 800, height: 600 }, ['notepad.exe']);
  await wm.closeApp('notepad.exe', 4242, ['notepad.exe']);

  const driver = hostDriver(host, config);
  await driver.run({ action: 'close_window', window: 4242 }, ['notepad.exe'], new AbortController().signal);

  const checked = hostCalls.filter((c) => c.action === 'launch' || c.action === 'window' || c.action === 'close_app');
  assert.equal(checked.length, 5);
  for (const call of checked) {
    assert.equal(call.args.stopFile, expectedStop, `${call.action} passes stopFile`);
  }
}));

test('DesktopHost fails fast on spawn error instead of hanging startTimeoutMs', async () => {
  const host = new DesktopHost({ command: 'Z:\\no-such-dir\\missing-desktop-host.exe', args: [] }, { startTimeoutMs: 20_000 });
  const started = Date.now();
  await assert.rejects(host.request('ping'), /failed to start|ENOENT/);
  assert.ok(Date.now() - started < 5_000, 'spawn error rejected immediately');
  host.stop(true);
});

test('TaskOrchestrator rejects ReDoS patterns, accepts non-capturing groups, caches caller.tools() across polling ticks, and captures target.window', () => withRoot(async (root) => {
  const stateDir = join(root, 'state');
  const db = openStore(stateDir);
  for (const evil of ['(a+)+', '(a|aa)+', '((a|aa))+', 'a*a*a*a*a*b', '(?=a)+', '([a-z]+)*', '(.*a){5,}', '(a?){25}', '(a+)\\1', 'a{200}']) {
    assert.throws(() => assertSafeRegex(evil), /Unsafe regular expression/, evil);
    assert.throws(() => validatePlan({ steps: [{ tool: 'computer_windows', expect: [{ type: 'window', app: 'notepad.exe', titleMatches: evil }] }] }, ['computer_windows']), /Unsafe regular expression/);
    assert.throws(() => validatePlan({ steps: [{ tool: 'computer_windows', expect: [{ type: 'result', path: 'x', matches: evil }] }] }, ['computer_windows']), /Unsafe regular expression/);
  }
  for (const safe of ['(?:foo)+', '(?:Untitled|Document) - Notepad$', '(?<word>foo)+', 'Untitled - (Notepad|WordPad)$']) {
    assertSafeRegex(safe);
    validatePlan({ steps: [{ tool: 'computer_windows', expect: [{ type: 'window', app: 'notepad.exe', titleMatches: safe }] }] }, ['computer_windows']);
  }

  let toolListCalls = 0;
  let windowCalls = 0;
  const captureArgs: Record<string, unknown>[] = [];
  const caller: DesktopCaller = {
    tools: async () => { toolListCalls += 1; return ['computer_windows', 'desktop_capture']; },
    call: async (name, args): Promise<ToolReply> => {
      if (name === 'computer_windows') {
        windowCalls += 1;
        return { isError: false, content: [{ type: 'text', text: JSON.stringify({ windows: windowCalls >= 3 ? [{ handle: 99, app: 'notepad.exe', title: 'OK' }] : [] }) }] };
      }
      if (name === 'desktop_capture') {
        captureArgs.push(args);
        return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: 'capture failed' }) }] };
      }
      throw new Error(`unexpected ${name}`);
    },
  };
  const orchestrator = new TaskOrchestrator({ db, origin: 'local', stateDir, caller, pollMs: 10 });
  try {
    const polled = await orchestrator.start({ steps: [{ tool: 'computer_windows', expect: [{ type: 'window', app: 'notepad.exe', withinMs: 250 }] }] }, 5);
    assert.equal(polled.report.status, 'succeeded');
    assert.ok(windowCalls >= 3);
    assert.equal(toolListCalls, 2, 'caller.tools() called once in start() validatePlan and once in check(), not per polling tick');

    const failedCap = await orchestrator.start({ steps: [{ tool: 'desktop_capture', args: { target: { type: 'window', window: 99 } } }] }, 5);
    assert.equal(failedCap.report.status, 'failed');
    assert.equal(captureArgs.length, 2, 'failure evidence captured args.target.window');
    assert.deepEqual(captureArgs[1], { target: { type: 'window', window: 99 } });
  } finally { orchestrator.close(); db.close(); }
}));

test('Integrations supports processPattern in computerUse and does not cache failed snapshots', async () => withRoot(async (root) => {
  const db = openStore(join(root, 'state'));
  const cubase = APPS.find((app) => app.id === 'cubase')!;
  const config: Config = { stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [],
    computerUse: { enabled: true, allowedApps: ['Cubase14.exe'] } };
  const snapshot: SystemSnapshot = { uninstall: [], appx: [], appPaths: {}, processes: [{ name: 'Cubase14.exe', path: 'C:\\Steinberg\\Cubase14.exe' }] };
  let calls = 0;
  const probe: SystemProbe = {
    snapshot: async () => { calls += 1; return calls === 1 ? { uninstall: [], appx: [], appPaths: {}, processes: [], error: 'transient failure' } : snapshot; },
    isFile: () => false, list: () => [], env: () => undefined,
  };
  const report = assessApp(cubase, { config, snapshot, probe, evidence: [] });
  assert.equal(report.computerUse.permitted, true);
  assert.equal(report.computerUse.localTier, 'interact');
  assert.equal(report.routes.find((route) => route.route === 'uia')?.available, true);

  const integrations = new Integrations({ config, db, probe });
  const first = await integrations.report();
  assert.equal((first.apps as { id: string; running: boolean | 'unknown' }[]).find((a) => a.id === 'cubase')?.running, 'unknown');
  const second = await integrations.report();
  assert.equal(calls, 2, 'failed snapshot was not cached');
  assert.equal((second.apps as { id: string; running: boolean | 'unknown' }[]).find((a) => a.id === 'cubase')?.running, true);
  db.close();
}));
