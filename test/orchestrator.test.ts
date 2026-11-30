import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import type { DesktopHost } from '../src/desktop-host.js';
import { clearStop, decideApproval, readStop, setStop } from '../src/desktop-guard.js';
import { ComputerFacade, VisionFacade } from '../src/interactive.js';
import { Ledger } from '../src/ledger.js';
import { desktopCaller } from '../src/mcp-orchestrator.js';
import { registerWorkbenchTools } from '../src/mcp-workbench.js';
import { TaskOrchestrator, planTools, type DesktopCaller, type ToolReply } from '../src/orchestrator.js';
import { ExecutionPolicy } from '../src/policy.js';
import { openStore } from '../src/store.js';
import type { Config, DesktopTier, JobOrigin } from '../src/types.js';
import { Vision } from '../src/vision.js';
import { WindowManager } from '../src/window-manager.js';
import { attachOrchestrator, type Workbench } from '../src/workbench.js';

// ---- fixtures ------------------------------------------------------------------------------------------------------

const withRoot = async (run: (root: string) => Promise<void> | void) => {
  const root = mkdtempSync(join(tmpdir(), 'nas-orchestrator-test-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};

function configFor(root: string, computerUse: Config['computerUse'], remoteDesktop?: Record<string, DesktopTier>, remoteComputer = true): Config {
  return {
    stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [], computerUse,
    remote: { relayUrl: 'https://relay.example', readRoots: [root], writeRoots: [root], allowedKinds: [],
      interactive: { sessions: false, commands: [], git: false, memory: false, browser: false, computer: remoteComputer, bridge: false, ...(remoteDesktop ? { desktop: remoteDesktop } : {}) } },
  };
}

const TITLES: Record<string, string> = { 'notepad.exe': 'Untitled - Notepad', 'mspaint.exe': 'Untitled - Paint' };

/** A desktop in memory: the fake host and driver answer like the real ones and refuse windows of applications they were not told are permitted. */
function fakeDesktop() {
  const windows: { handle: number; title: string; app: string; pid: number; minimized: boolean; maximized: boolean; foreground: boolean; display: number; bounds: number[] }[] = [];
  const text = new Map<number, string>();
  const hostCalls: { action: string; args: Record<string, unknown> }[] = [];
  const driverCalls: { action: string; window?: number; apps: string[] }[] = [];
  let next = 4000; let captures = 0;
  const permitted = (handle: unknown, apps: unknown) => {
    const found = windows.find((item) => item.handle === handle);
    if (!found || !(apps as string[]).includes(found.app)) throw new Error('The window does not belong to a permitted application');
    return found;
  };
  const host = {
    request: async (action: string, args: Record<string, unknown> = {}) => {
      hostCalls.push({ action, args });
      const allowed = (args.allowedApps ?? []) as string[];
      switch (action) {
        case 'displays': return { displays: [{ index: 0, primary: true, name: 'D0', scale: 1, bounds: [0, 0, 1920, 1080], workArea: [0, 0, 1920, 1040] }], virtual: [0, 0, 1920, 1080] };
        case 'apps': return { apps: allowed.map((app) => ({ app, launchPath: `C:\\Windows\\${app}`, running: windows.filter((item) => item.app === app).length, windows: 0 })),
          windows: windows.filter((item) => allowed.includes(item.app)) };
        case 'launch': {
          const app = String(args.app);
          if (!allowed.includes(app)) throw new Error('not permitted');
          const window = { handle: next++, title: TITLES[app] ?? app, app, pid: next, minimized: false, maximized: false, foreground: true, display: 0, bounds: [200, 200, 900, 600] };
          windows.push(window);
          return { app, path: `C:\\Windows\\${app}`, pid: window.pid, window };
        }
        case 'window': {
          const window = permitted(args.window, allowed);
          if (args.op === 'place') window.bounds = [Number(args.x), Number(args.y), Number(args.width), Number(args.height)];
          return window;
        }
        case 'window_bounds': { const window = permitted(args.window, allowed); return { title: window.title, app: window.app, minimized: false, bounds: window.bounds }; }
        case 'capture': captures += 1; return { id: `abcdef${String(captures).padStart(6, '0')}`, width: 900, height: 600, x: 200, y: 200 };
        case 'fit': return { mime: 'image/png', data: 'AAAA', width: 900, height: 600, scale: 1, quality: 100, chars: 4, overBudget: false, region: [] };
        case 'close_app': return { app: args.app, asked: 1, stillOpen: {} };
        default: throw new Error(`unexpected ${action}`);
      }
    },
    telemetry: () => ({ running: false, starts: 0, restarts: 0, actions: {} }),
  } as unknown as DesktopHost;
  const driver = {
    run: async (step: { action: string; window?: number; text?: string }, apps: string[]) => {
      driverCalls.push({ action: step.action, window: step.window, apps });
      if (step.action === 'list_windows') return { windows: windows.filter((item) => apps.includes(item.app)).map(({ handle, title, app, pid, bounds }) => ({ handle, title, app, pid, bounds })) };
      permitted(step.window, apps);
      if (step.action === 'type_text') { text.set(step.window!, (text.get(step.window!) ?? '') + (step.text ?? '')); return { done: true }; }
      if (step.action === 'read_text') return { text: text.get(step.window!) ?? '' };
      return { done: true };
    },
  };
  return { host, driver, hostCalls, driverCalls, windows };
}

type Reply = Record<string, unknown> & { error?: string; status?: string; taskId?: string; steps?: StepReport[]; waitingFor?: { approvalId: string; approvalStatus: string; step: number };
  progress?: { done: number; total: number }; evidence?: { step: number; captureId: string; reason: string }[]; tasks?: unknown[] };
type StepReport = { index: number; id?: string; tool: string; status: string; error?: string; attempts?: number; durationMs?: number; result?: string; auditIds?: number[];
  expectations?: { index: number; type: string; passed: boolean; detail: string; observed?: unknown }[]; evidence?: { captureId?: string; reason: string; shown?: boolean; window?: number }[] };

/** One connection with the real desktop facades on fakes, its orchestrator and every tool registered as the daemon does. */
async function connect(config: Config, origin: JobOrigin, shared?: { db: DatabaseSync; desktop: ReturnType<typeof fakeDesktop> }) {
  const db = shared?.db ?? openStore(config.stateDir);
  const desktop = shared?.desktop ?? fakeDesktop();
  const vision = new Vision(desktop.host);
  const computer = new ComputerFacade(config, db, desktop.driver, vision, new WindowManager(desktop.host, config));
  const bench: Workbench = { origin, config, policy: new ExecutionPolicy(config), git: false, computer, vision: new VisionFacade(vision, desktop.host, db, config) };
  attachOrchestrator(bench, db);
  const ledger = new Ledger(join(config.stateDir, origin));
  const server = new McpServer({ name: 'orchestrator-test', version: '1.0.0' });
  registerWorkbenchTools(server, bench, ledger);
  const client = new Client({ name: 'orchestrator-test-client', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  const raw = async (name: string, args: Record<string, unknown> = {}) => await client.callTool({ name, arguments: args }) as { content: { type: string; text?: string; data?: string }[]; isError?: boolean };
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await raw(name, args);
    return { isError: reply.isError === true, value: JSON.parse(reply.content[0]!.text!) as Reply, images: reply.content.filter((block) => block.type === 'image').length };
  };
  const audit = () => db.prepare('SELECT id, origin, tool, detail FROM interactive_audit ORDER BY id').all() as { id: number; origin: string; tool: string; detail: string }[];
  const tools = async () => (await client.listTools()).tools;
  return { db, desktop, bench, call, audit, tools, close: async () => { bench.orchestrator?.close(); await client.close(); ledger.close(); if (!shared) db.close(); } };
}

const reply = (value: unknown, isError = false): ToolReply => ({ isError, content: [{ type: 'text', text: JSON.stringify(value) }] });
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** A caller with scripted tools, for the orchestrator on its own. */
function fakeCaller(handlers: Record<string, (args: Record<string, unknown>) => Promise<ToolReply> | ToolReply>): DesktopCaller & { calls: { name: string; args: Record<string, unknown> }[] } {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  return {
    calls,
    tools: async () => Object.keys(handlers),
    call: async (name, args) => { calls.push({ name, args }); const handler = handlers[name]; if (!handler) throw new Error(`no tool ${name}`); return handler(args); },
  };
}

// ---- tests ---------------------------------------------------------------------------------------------------------

test('a plan across two applications runs through the real tools, checks every expectation and returns its evidence', async () => withRoot(async (root) => {
  const fx = await connect(configFor(root, { enabled: true, allowedApps: ['notepad.exe', 'mspaint.exe'], manage: true }), 'local');
  try {
    const started = await fx.call('desktop_task_start', { plan: { title: 'Notepad and Paint', steps: [
      { id: 'pad', tool: 'desktop_launch', args: { app: 'notepad.exe' }, expect: [{ type: 'window', app: 'notepad.exe', title: 'notepad' }, { type: 'result', path: 'window.app', equals: 'notepad.exe' }],
        evidence: { capture: true } },
      { id: 'type', tool: 'computer_act', args: { step: { action: 'type_text', window: { fromStep: 'pad.result.window.handle' }, text: 'hello from the plan' } },
        expect: [{ type: 'text', window: { fromStep: 'pad.result.window.handle' }, contains: 'hello from the plan' }] },
      { id: 'paint', tool: 'desktop_launch', args: { app: 'mspaint.exe' }, expect: [{ type: 'window', app: 'mspaint.exe', titleMatches: 'Paint$' }] },
      { id: 'place', tool: 'desktop_window', args: { window: { fromStep: 'paint.window.handle' }, op: 'place', x: 100, y: 120, width: 800, height: 600 },
        expect: [{ type: 'result', path: 'bounds', equals: { x: 100, y: 120, width: 800, height: 600 } }], evidence: { capture: true, show: true } },
    ] } });
    assert.equal(started.isError, false, JSON.stringify(started.value));
    const report = started.value;
    assert.equal(report.status, 'succeeded', JSON.stringify(report));
    assert.deepEqual(report.progress, { done: 4, total: 4 });
    assert.equal(report.contentTrust, 'untrusted');
    const steps = report.steps!;
    assert.ok(steps.every((step) => step.status === 'succeeded' && step.expectations!.every((item) => item.passed)));
    assert.ok(steps.every((step) => typeof step.durationMs === 'number' && step.auditIds!.length > 0), 'timings and audit references for every step');
    const [pad, paint] = fx.desktop.windows;
    assert.equal(pad!.app, 'notepad.exe'); assert.equal(paint!.app, 'mspaint.exe');
    assert.deepEqual(fx.desktop.driverCalls.filter((item) => item.action === 'type_text'), [{ action: 'type_text', window: pad!.handle, apps: ['notepad.exe', 'mspaint.exe'] }], 'typed into the launched Notepad');
    assert.deepEqual(paint!.bounds, [100, 120, 800, 600], 'the Paint window found by the expectation was placed');
    assert.equal(report.evidence!.length, 2);
    assert.deepEqual(report.evidence!.map((item) => item.step), [1, 4]);
    assert.ok(report.evidence!.every((item) => /^[0-9a-f]{12}$/.test(item.captureId)));
    assert.equal(steps[0]!.evidence![0]!.window, pad!.handle, 'the launched window was pictured');
    assert.equal(steps[3]!.evidence![0]!.shown, true);
    assert.equal(started.images, 1, 'the requested picture comes back with the answer');
    const audit = fx.audit();
    assert.equal(audit.filter((row) => row.tool === 'desktop:launch' && / ok /.test(row.detail)).length, 2, 'each step is audited by its own tool');
    assert.ok(audit.some((row) => row.tool === 'desktop:task' && /^start /.test(row.detail)));
    assert.ok(audit.some((row) => row.tool === 'desktop:task' && /^succeeded /.test(row.detail)));
    const listed = await fx.call('desktop_task_status');
    assert.equal((listed.value.tasks as { status: string }[])[0]!.status, 'succeeded');
  } finally { await fx.close(); }
}));

test('an unmet expectation ends the task with a clear report and a picture of the failure; later steps never run', async () => withRoot(async (root) => {
  const fx = await connect(configFor(root, { enabled: true, allowedApps: ['notepad.exe', 'mspaint.exe'], manage: true }), 'local');
  try {
    const { value: report, images } = await fx.call('desktop_task_start', { plan: { steps: [
      { id: 'pad', tool: 'desktop_launch', args: { app: 'notepad.exe' } },
      { id: 'paint', tool: 'desktop_launch', args: { app: 'mspaint.exe' } },
      { tool: 'computer_act', args: { step: { action: 'type_text', window: { fromStep: 'pad.result.window.handle' }, text: 'draft' } },
        expect: [{ type: 'text', window: { fromStep: 'pad.result.window.handle' }, equals: 'final text' }] },
      { tool: 'desktop_close_app', args: { app: 'notepad.exe' } },
    ] } });
    assert.equal(report.status, 'failed');
    assert.match(String(report.error), /^Step 3 \(computer_act\) failed: Expectation 1 \(text\) not met: text of window \d+ is draft, expected final text/);
    const failed = report.steps![2]!;
    assert.equal(failed.status, 'failed');
    assert.equal(failed.expectations![0]!.passed, false);
    assert.equal(failed.expectations![0]!.observed, 'draft');
    assert.equal(failed.evidence![0]!.reason, 'failure');
    assert.match(failed.evidence![0]!.captureId!, /^[0-9a-f]{12}$/);
    assert.equal(images, 1, 'the failure picture comes back with the answer');
    assert.equal(report.steps![3]!.status, 'pending');
    assert.ok(!fx.desktop.hostCalls.some((item) => item.action === 'close_app'), 'the step after the failure never ran');
    assert.deepEqual(report.progress, { done: 2, total: 4 });
  } finally { await fx.close(); }
}));

test('a step that needs the owner pauses the task with its approvalId; continuing with it runs the step once and the rest of the plan', async () => withRoot(async (root) => {
  const config = configFor(root, { enabled: true, allowedApps: ['notepad.exe'], manage: true }, { 'notepad.exe': 'manage' });
  const fx = await connect(config, 'remote');
  try {
    const plan = { steps: [
      { id: 'pad', tool: 'desktop_launch', args: { app: 'notepad.exe' }, expect: [{ type: 'window', app: 'notepad.exe' }] },
      { tool: 'desktop_window', args: { window: { fromStep: 'pad.result.window.handle' }, op: 'maximize' } },
    ] };
    const asked = (await fx.call('desktop_task_start', { plan })).value;
    assert.equal(asked.status, 'waiting_approval');
    const approvalId = asked.waitingFor!.approvalId;
    assert.match(approvalId, /^[0-9a-f-]{36}$/);
    assert.equal(asked.waitingFor!.approvalStatus, 'pending');
    assert.equal(asked.waitingFor!.step, 1);
    assert.ok(!fx.desktop.hostCalls.some((item) => item.action === 'launch'), 'nothing was launched');
    const taskId = asked.taskId!;
    assert.match((await fx.call('desktop_task_continue', { taskId })).value.error ?? '', /waits for approval/);
    assert.match((await fx.call('desktop_task_continue', { taskId, approvalId: '00000000-0000-4000-8000-000000000000' })).value.error ?? '', /not 0000/);
    const early = (await fx.call('desktop_task_continue', { taskId, approvalId })).value;
    assert.equal(early.status, 'waiting_approval', 'still pending: the tool asks again with the same id');
    assert.equal(early.waitingFor!.approvalId, approvalId);
    decideApproval(fx.db, approvalId, true);
    assert.equal((await fx.call('desktop_task_status', { taskId })).value.waitingFor!.approvalStatus, 'approved');
    const done = (await fx.call('desktop_task_continue', { taskId, approvalId })).value;
    assert.equal(done.status, 'succeeded', JSON.stringify(done));
    assert.equal(fx.desktop.hostCalls.filter((item) => item.action === 'launch').length, 1, 'launched exactly once');
    assert.equal(done.steps![0]!.attempts, 3);
    assert.ok(fx.desktop.hostCalls.some((item) => item.action === 'window' && item.args.op === 'maximize'));
    assert.ok(fx.audit().some((row) => row.tool === 'desktop:launch' && row.detail.includes(`approval ${approvalId}`)), 'the launch used the approval');
    assert.match((await fx.call('desktop_task_continue', { taskId, approvalId })).value.error ?? '', /already succeeded/);
  } finally { await fx.close(); }
}));

test('a plan longer than the call budget answers running, goes on in the background, and status picks up the result', async () => withRoot(async (root) => {
  const db = openStore(join(root, 'state'));
  const caller = fakeCaller({ computer_windows: async () => { await sleep(400); return reply({ windows: [] }); } });
  const orchestrator = new TaskOrchestrator({ db, origin: 'local', stateDir: join(root, 'state'), caller, pollMs: 20 });
  try {
    const plan = { steps: [1, 2, 3, 4].map(() => ({ tool: 'computer_windows' })) };
    const first = await orchestrator.start(plan, 0);
    assert.equal(first.report.status, 'running');
    assert.match(String(first.report.next), /desktop_task_status/);
    await assert.rejects(orchestrator.start(plan, 0), /Another desktop task of this connection is running/);
    const id = String(first.report.taskId);
    const later = await orchestrator.status(id, 5);
    assert.equal(later.report.status, 'succeeded');
    assert.equal(caller.calls.length, 4);
    assert.deepEqual(later.report.progress, { done: 4, total: 4 });
  } finally { orchestrator.close(); db.close(); }
}));

test('the emergency stop ends a running task between steps, and no task starts or continues while it is on', async () => withRoot(async (root) => {
  const config = configFor(root, { enabled: true, allowedApps: ['notepad.exe'], manage: true });
  const fx = await connect(config, 'local');
  try {
    await fx.call('desktop_launch', { app: 'notepad.exe' });
    const handle = fx.desktop.windows[0]!.handle;
    const started = (await fx.call('desktop_task_start', { waitSeconds: 0, plan: { steps: [
      { tool: 'computer_windows', waitMs: 1_500 },
      { tool: 'computer_act', args: { step: { action: 'type_text', window: handle, text: 'must not arrive' } } },
    ] } })).value;
    assert.equal(started.status, 'running');
    const stop = await fx.call('desktop_stop', { reason: 'test' });
    assert.equal(stop.value.stopped, true);
    const ended = (await fx.call('desktop_task_status', { taskId: started.taskId, waitSeconds: 5 })).value;
    assert.equal(ended.status, 'stopped', JSON.stringify(ended));
    assert.match(String(ended.error), /emergency stop/);
    assert.equal(ended.steps![1]!.status, 'pending');
    assert.ok(!fx.desktop.driverCalls.some((item) => item.action === 'type_text'), 'the step after the stop never reached the driver');
    const refused = await fx.call('desktop_task_start', { plan: { steps: [{ tool: 'computer_windows' }] } });
    assert.match(refused.value.error ?? '', /emergency stop/);
    clearStop(config.stateDir);
    assert.match((await fx.call('desktop_task_continue', { taskId: started.taskId, resume: 'retry' })).value.error ?? '', /already stopped/, 'a stopped task stays ended');
  } finally { await fx.close(); }

  // A task paused for an approval is ended by the stop too.
  await withRoot(async (other) => {
    const db = openStore(join(other, 'state'));
    const caller = fakeCaller({ desktop_launch: () => reply({ error: 'approval_required', approvalId: '11111111-1111-4111-8111-111111111111' }, true) });
    const orchestrator = new TaskOrchestrator({ db, origin: 'remote', stateDir: join(other, 'state'), caller, pollMs: 20 });
    try {
      const paused = await orchestrator.start({ steps: [{ tool: 'desktop_launch', args: { app: 'notepad.exe' } }] }, 5);
      assert.equal(paused.report.status, 'waiting_approval');
      setStop(join(other, 'state'), 'PC', 'test');
      const after = await orchestrator.continue(String(paused.report.taskId), { approvalId: '11111111-1111-4111-8111-111111111111' }, 5);
      assert.equal(after.report.status, 'stopped');
      assert.equal(caller.calls.length, 1, 'the paused step was not called again');
      assert.equal(readStop(join(other, 'state')).stopped, true);
    } finally { orchestrator.close(); db.close(); }
  });
}));

test('plans may name only the desktop tools of the connection: the orchestrator, the stop and everything else are refused before anything runs', async () => withRoot(async (root) => {
  const fx = await connect(configFor(root, { enabled: true, allowedApps: ['notepad.exe'] }), 'local');
  try {
    const refuse = async (steps: unknown[], pattern: RegExp) => {
      const answer = await fx.call('desktop_task_start', { plan: { steps } });
      assert.equal(answer.isError, true, JSON.stringify(steps));
      assert.match(answer.value.error ?? '', pattern);
    };
    await refuse([{ tool: 'desktop_task_start', args: { plan: { steps: [] } } }], /never starts another plan/);
    await refuse([{ tool: 'desktop_task_status' }], /never starts another plan/);
    await refuse([{ tool: 'desktop_stop' }], /call desktop_stop directly/);
    await refuse([{ tool: 'fs_write', args: { path: 'x' } }], /fs_write is not a desktop tool of this connection/);
    await refuse([{ tool: 'hub_call_tool' }], /not a desktop tool/);
    await refuse([{ tool: 'computer_windows' }, { tool: 'desktop_launch', args: { app: 'notepad.exe' } }], /step 2 \(desktop_launch\): desktop_launch is not a desktop tool of this connection/);
    await refuse([{ tool: 'computer_act', args: { step: { action: 'read_text', window: { fromStep: 'later.result.window.handle' } } } }, { id: 'later', tool: 'computer_windows' }], /not an earlier step/);
    await refuse([{ tool: 'computer_act', args: { approvalId: '11111111-1111-4111-8111-111111111111', step: { action: 'list_windows' } } }], /approvalId is not part of a plan/);
    await refuse([{ id: 'a', tool: 'computer_windows' }, { id: 'a', tool: 'computer_windows' }], /used twice/);
    await refuse([{ tool: 'computer_windows', expect: [{ type: 'result', path: 'x', matches: '(' }] }], /Invalid regular expression/);
    assert.equal(fx.desktop.driverCalls.length + fx.desktop.hostCalls.length, 0, 'nothing reached the desktop');
    assert.equal((fx.db.prepare('SELECT COUNT(*) AS n FROM desktop_tasks').get() as { n: number }).n, 0, 'no task was recorded');
  } finally { await fx.close(); }
}));

test('a remote plan has exactly the remote tiers: what step by step is refused is refused inside a plan', async () => withRoot(async (root) => {
  const config = configFor(root, { enabled: true, allowedApps: ['notepad.exe'], manage: true }, { 'notepad.exe': 'observe' });
  const local = await connect(config, 'local');
  const remote = await connect(config, 'remote', { db: local.db, desktop: local.desktop });
  try {
    await local.call('desktop_launch', { app: 'notepad.exe' });
    const handle = local.desktop.windows[0]!.handle;
    const names = (await remote.tools()).map((tool) => tool.name);
    for (const name of ['desktop_task_start', 'desktop_task_status', 'desktop_task_continue', 'desktop_task_cancel']) assert.ok(names.includes(name), name);
    assert.ok(!names.includes('desktop_launch'), 'no manage tool for an observe grant');
    const launch = await remote.call('desktop_task_start', { plan: { steps: [{ tool: 'desktop_launch', args: { app: 'notepad.exe' } }] } });
    assert.match(launch.value.error ?? '', /desktop_launch is not a desktop tool of this connection/);
    const report = (await remote.call('desktop_task_start', { plan: { steps: [
      { tool: 'computer_windows', expect: [{ type: 'result', path: 'windows.0.handle', equals: handle }] },
      { tool: 'computer_act', args: { step: { action: 'type_text', window: handle, text: 'remote text' } } },
    ] } })).value;
    assert.equal(report.status, 'failed', JSON.stringify(report));
    assert.equal(report.steps![0]!.status, 'succeeded', 'observe works');
    assert.match(report.steps![1]!.error ?? '', /No permitted application allows interact/);
    assert.ok(!local.desktop.driverCalls.some((item) => item.action === 'type_text'), 'the driver never saw the refused step');
    assert.ok(local.audit().some((row) => row.origin === 'remote' && row.tool === 'computer:type_text' && /refused/.test(row.detail)), 'the refusal is audited as a remote call');
  } finally { await remote.close(); await local.close(); }

  // Without remote desktop control a remote connection has no orchestrator at all.
  await withRoot(async (other) => {
    const off = configFor(other, { enabled: true, allowedApps: ['notepad.exe'] }, undefined, false);
    const db = openStore(off.stateDir);
    const bench: Workbench = { origin: 'remote', config: off, policy: new ExecutionPolicy(off), git: false };
    attachOrchestrator(bench, db);
    assert.equal(bench.orchestrator, undefined);
    const server = new McpServer({ name: 'remote-off', version: '1.0.0' });
    const ledger = new Ledger(off.stateDir);
    registerWorkbenchTools(server, bench, ledger);
    const client = new Client({ name: 'remote-off-client', version: '1.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b); await client.connect(a);
    try { assert.ok(!(await client.listTools()).tools.some((tool) => tool.name.startsWith('desktop_task_'))); } finally { await client.close(); ledger.close(); db.close(); }
  });
}));

test('tasks are kept in the database: a new orchestrator (a restart) reports them and continues an interrupted one', async () => withRoot(async (root) => {
  const stateDir = join(root, 'state');
  const db = openStore(stateDir);
  let releaseHang: (() => void) | undefined;
  const before = fakeCaller({
    computer_windows: () => reply({ windows: [{ handle: 7, title: 'Untitled - Notepad', app: 'notepad.exe' }] }),
    desktop_capture: () => reply({ captureId: 'aaaaaaaaaaaa', picture: { width: 10, height: 10 } }),
    computer_act: () => new Promise<ToolReply>((done) => { releaseHang = () => done(reply({ done: true })); }),
  });
  const first = new TaskOrchestrator({ db, origin: 'local', stateDir, caller: before, pollMs: 20 });
  const plan = { title: 'survives', steps: [
    { id: 'list', tool: 'computer_windows', evidence: { capture: true, window: { fromStep: 'list.result.windows.0.handle' } } },
    { tool: 'computer_act', args: { step: { action: 'type_text', window: { fromStep: 'list.result.windows.0.handle' }, text: 'x' } } },
    { tool: 'computer_windows' },
  ] };
  const started = await first.start(plan, 0);
  const id = String(started.report.taskId);
  while (!releaseHang) await sleep(10);
  // The daemon dies here: no close, the step in progress never answers. A new process opens the same database.
  const after = fakeCaller({ computer_windows: () => reply({ windows: [] }), computer_act: () => reply({ done: true }), desktop_capture: () => reply({ captureId: 'bbbbbbbbbbbb' }) });
  const second = new TaskOrchestrator({ db, origin: 'local', stateDir, caller: after, pollMs: 20 });
  try {
    const seen = (await second.status(id)).report as Reply;
    assert.equal(seen.status, 'interrupted');
    assert.equal(seen.title, 'survives');
    assert.equal(seen.steps![0]!.status, 'succeeded');
    assert.match(seen.steps![0]!.result!, /Untitled - Notepad/);
    assert.equal(seen.steps![0]!.evidence![0]!.captureId, 'aaaaaaaaaaaa', 'evidence survives');
    assert.equal(seen.steps![1]!.status, 'interrupted');
    assert.match(seen.steps![1]!.error!, /may or may not have taken effect/);
    await assert.rejects(second.continue(id, {}, 0), /resume "retry"/);
    await assert.rejects(second.continue(id, { resume: 'retry' }, 0), /acknowledgeReplay/, 'a state-changing step is never replayed blindly');
    const resumed = (await second.continue(id, { resume: 'retry', acknowledgeReplay: true }, 5)).report as Reply;
    assert.equal(resumed.status, 'succeeded', JSON.stringify(resumed));
    assert.equal(resumed.steps![1]!.attempts, 2);
    assert.deepEqual(after.calls.map((item) => item.name), ['computer_act', 'computer_windows'], 'the interrupted step ran again with its reference resolved from the stored result');
    assert.equal((after.calls[0]!.args.step as { window: number }).window, 7);
    assert.equal(second.list()[0]!.status, 'succeeded');

    // A second process on the same database (a stdio server next to the daemon) leaves the daemon's running task alone; a dead runner's task is interrupted.
    const insert = db.prepare("INSERT INTO desktop_tasks (id, origin, title, status, plan, created_at, updated_at, runner) VALUES (?, 'local', 't', 'running', ?, ?, ?, ?)");
    const at = new Date().toISOString();
    insert.run('task-of-live-process', JSON.stringify({ steps: [{ tool: 'computer_windows' }] }), at, at, `${process.ppid}:other`);
    insert.run('task-of-dead-process', JSON.stringify({ steps: [{ tool: 'computer_windows' }] }), at, at, '999999999:gone');
    const third = new TaskOrchestrator({ db, origin: 'local', stateDir, caller: after, pollMs: 20 });
    third.close();
    assert.equal((await second.status('task-of-live-process')).report.status, 'running');
    assert.equal((await second.status('task-of-dead-process')).report.status, 'interrupted');
  } finally { first.close(); second.close(); releaseHang?.(); db.close(); }
}));

test('each connection origin sees and controls only its own tasks', async () => withRoot(async (root) => {
  const stateDir = join(root, 'state');
  const db = openStore(stateDir);
  const caller = fakeCaller({ computer_windows: () => reply({ windows: [] }), desktop_launch: () => reply({ error: 'approval_required', approvalId: '22222222-2222-4222-8222-222222222222' }, true) });
  const local = new TaskOrchestrator({ db, origin: 'local', stateDir, caller, pollMs: 20 });
  const remote = new TaskOrchestrator({ db, origin: 'remote', stateDir, caller, pollMs: 20 });
  try {
    const mine = String((await local.start({ steps: [{ tool: 'desktop_launch', args: { app: 'notepad.exe' } }] }, 5)).report.taskId);
    await assert.rejects(remote.status(mine), /Unknown desktop task/);
    await assert.rejects(remote.continue(mine, { approvalId: '22222222-2222-4222-8222-222222222222' }), /Unknown desktop task/);
    assert.throws(() => remote.cancel(mine), /Unknown desktop task/);
    assert.deepEqual(remote.list(), []);
    const theirs = String((await remote.start({ steps: [{ tool: 'computer_windows' }] }, 5)).report.taskId);
    assert.deepEqual(local.list().map((item) => item.taskId), [mine]);
    assert.deepEqual(remote.list().map((item) => item.taskId), [theirs]);
    assert.equal(local.cancel(mine).status, 'cancelled');
    assert.throws(() => local.cancel(mine), /already cancelled/);
  } finally { local.close(); remote.close(); db.close(); }
}));

test('the orchestrator reaches every desktop tool the connection has, and its tools are annotated', async () => withRoot(async (root) => {
  const fx = await connect(configFor(root, { enabled: true, allowedApps: ['notepad.exe'], manage: true, screenCapture: true }), 'local');
  try {
    const tools = await fx.tools();
    const connection = tools.map((tool) => tool.name);
    // Every desktop tool registered for the connection (whichever facade registers it) must be reachable through plans.
    const expected = connection.filter((name) => /^(computer|desktop|vision|uia|input)_/.test(name) && name !== 'desktop_stop' && !name.startsWith('desktop_task_')).sort();
    const reachable = planTools(await desktopCaller(fx.bench).tools()).sort();
    assert.deepEqual(reachable, expected, 'a desktop tool registered outside registerDesktopTools would be missing here');
    assert.ok(reachable.includes('desktop_launch') && reachable.includes('computer_act') && reachable.includes('vision_view'));
    const hint = (name: string) => tools.find((tool) => tool.name === name)!.annotations!;
    assert.equal(hint('desktop_task_status').readOnlyHint, true);
    assert.equal(hint('desktop_task_start').readOnlyHint, false);
    assert.equal(hint('desktop_task_start').destructiveHint, true);
    assert.equal(hint('desktop_task_continue').readOnlyHint, false);
    assert.equal(hint('desktop_task_cancel').readOnlyHint, false);
  } finally { await fx.close(); }
}));

test('optional steps, cancellation and references to a missing value are reported precisely', async () => withRoot(async (root) => {
  const stateDir = join(root, 'state');
  const db = openStore(stateDir);
  let gate: (() => void) | undefined;
  const caller = fakeCaller({
    computer_windows: () => reply({ windows: [{ handle: 9, title: 'A', app: 'notepad.exe' }] }),
    desktop_window: () => reply({ error: 'The window is gone' }, true),
    computer_act: () => new Promise<ToolReply>((done) => { gate = () => done(reply({ done: true })); }),
  });
  const orchestrator = new TaskOrchestrator({ db, origin: 'local', stateDir, caller, pollMs: 20 });
  try {
    const optional = (await orchestrator.start({ evidenceOnFailure: false, steps: [
      { id: 'list', tool: 'computer_windows' },
      { tool: 'desktop_window', args: { window: 9, op: 'focus' }, optional: true },
      { tool: 'desktop_window', args: { window: { fromStep: 'list.result.windows.3.handle' }, op: 'focus' } },
    ] }, 5)).report as Reply;
    assert.equal(optional.status, 'failed');
    assert.equal(optional.steps![1]!.status, 'failed');
    assert.equal(optional.steps![1]!.error, 'The window is gone', 'an optional failure is recorded');
    assert.match(optional.steps![2]!.error!, /"list\.result\.windows\.3\.handle" has no value/);
    assert.equal(caller.calls.filter((item) => item.name === 'desktop_window').length, 1, 'the unresolved step was never called');

    const running = (await orchestrator.start({ steps: [{ tool: 'computer_act', args: { step: { action: 'list_windows' } } }, { tool: 'computer_windows' }] }, 0)).report;
    while (!gate) await sleep(10);
    const cancelling = orchestrator.cancel(String(running.taskId));
    assert.match(String(cancelling.note), /finishes/);
    gate();
    const cancelled = (await orchestrator.status(String(running.taskId), 5)).report as Reply;
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.steps![0]!.status, 'succeeded');
    assert.equal(cancelled.steps![1]!.status, 'pending');
  } finally { orchestrator.close(); db.close(); }
}));


test('emergency-stopped in-flight plan remains terminal after rapid owner resume and late reply', async () => withRoot(async (root) => {
  const stateDir = join(root, 'state');
  const db = openStore(stateDir);
  let entered!: () => void;
  let release!: () => void;
  const enteredPromise = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const calls: string[] = [];
  const caller: DesktopCaller = {
    tools: async () => ['computer_windows', 'computer_act'],
    call: async (name): Promise<ToolReply> => {
      calls.push(name);
      if (calls.length === 1) { entered(); await gate; }
      return reply({ ok: true });
    },
  };
  const orchestrator = new TaskOrchestrator({ db, origin: 'local', stateDir, caller, pollMs: 20 });
  try {
    const started = await orchestrator.start({ steps: [
      { tool: 'computer_windows', expect: [{ type: 'window', app: 'notepad.exe' }] },
      { tool: 'computer_act' },
    ] }, 0);
    await enteredPromise;
    const id = String(started.report.taskId);
    setStop(stateDir, 'PC', 'regression stop');
    assert.equal(orchestrator.cancelActive(), 1);
    clearStop(stateDir);
    release();
    await orchestrator.idle();
    const ended = (await orchestrator.status(id)).report;
    assert.equal(ended.status, 'stopped');
    assert.equal(calls.length, 1, 'neither an expectation call nor another step may execute');
    await assert.rejects(orchestrator.continue(id, { resume: 'retry' }), /already stopped/);
  } finally { release(); await orchestrator.idle(); orchestrator.close(); db.close(); }
}));
