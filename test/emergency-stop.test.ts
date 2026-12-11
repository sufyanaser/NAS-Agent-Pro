import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { BridgeService } from '../src/bridge.js';
import type { DesktopHost } from '../src/desktop-host.js';
import { assertNotEmergencyStopped, clearStop, isEmergencyStopped, setStop } from '../src/desktop-guard.js';
import { BrowserFacade, ComputerFacade, VisionFacade } from '../src/interactive.js';
import { Ledger } from '../src/ledger.js';
import type { McpHub } from '../src/mcp-hub.js';
import { createNasMcpServer } from '../src/mcp-server.js';
import { MemoryService } from '../src/memory.js';
import { TaskOrchestrator, type DesktopCaller, type ToolReply } from '../src/orchestrator.js';
import { ExecutionPolicy, remotePolicy } from '../src/policy.js';
import { SessionService } from '../src/sessions.js';
import { SkillsService } from '../src/skills.js';
import { openStore } from '../src/store.js';
import type { Config, JobOrigin } from '../src/types.js';
import { Vision } from '../src/vision.js';
import { WindowManager } from '../src/window-manager.js';
import { attachOrchestrator, createWorkbenches, type Workbench } from '../src/workbench.js';

type Reply = Record<string, unknown> & { error?: string; sessionId?: string; runId?: string; status?: string; stopped?: boolean; entries?: { name: string }[] };

const withRoot = async (run: (root: string) => Promise<void> | void): Promise<void> => {
  const root = mkdtempSync(join(tmpdir(), 'nas-emergency-stop-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};

function makeConfig(root: string): { config: Config; workspace: string; skillsRoot: string } {
  const workspace = join(root, 'workspace');
  const skillsRoot = join(root, 'skills');
  const demoSkill = join(skillsRoot, 'demo');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(demoSkill, { recursive: true });
  writeFileSync(join(demoSkill, 'SKILL.md'), '---\nname: demo\ndescription: Demo skill for emergency stop tests\n---\n\nHello.\n');
  const config: Config = {
    stateDir: join(root, 'state'),
    readRoots: [workspace, skillsRoot],
    writeRoots: [workspace, skillsRoot],
    pollMs: 50,
    mcpServers: [],
    gitExecutable: 'git',
    commands: {
      echo: { executable: process.execPath, fixedArgs: ['-e', 'console.log("ok")'], allowExtraArgs: false, shell: false, timeoutMs: 10_000 },
      sleeper: { executable: process.execPath, fixedArgs: ['-e', 'setTimeout(() => {}, 20000)'], allowExtraArgs: false, shell: false, timeoutMs: 25_000 },
    },
    computerUse: { enabled: true, allowedApps: ['notepad.exe'], manage: true, screenCapture: true },
    bridge: { enabled: true, claudeCode: false, web: { platforms: [], headless: true, minActionDelayMs: 0, responseTimeoutMs: 5_000 } },
    skills: { roots: [{ label: 'test', path: skillsRoot, writable: true }] },
    remote: {
      relayUrl: 'https://relay.example',
      readRoots: [workspace],
      writeRoots: [workspace],
      allowedKinds: ['verify_file'],
      interactive: {
        sessions: true,
        commands: ['echo', 'sleeper'],
        git: true,
        memory: true,
        browser: true,
        computer: true,
        bridge: true,
        desktop: { 'notepad.exe': 'manage' },
      },
    },
  };
  return { config, workspace, skillsRoot };
}

function makeFakeHub() {
  const calls: { server: string; tool: string; args: Record<string, unknown> }[] = [];
  const hub = {
    names: () => ['playwright', 'dummy'],
    describe: () => [
      { name: 'playwright', transport: 'stdio', connected: true },
      { name: 'dummy', transport: 'stdio', connected: true },
    ],
    servers: () => [
      { name: 'playwright', transport: 'stdio', connected: true },
      { name: 'dummy', transport: 'stdio', connected: true },
    ],
    listTools: async () => [{ name: 'ping', description: 'ping tool' }],
    callTool: async (server: string, tool: string, args: Record<string, unknown>) => {
      calls.push({ server, tool, args });
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, server, tool }) }] };
    },
    health: () => ({ servers: [] }),
    close: async () => undefined,
  } as unknown as McpHub;
  return { hub, calls };
}

function makeFakeDesktop() {
  let hostRunning = true;
  let hostStoppedCount = 0;
  const hostCalls: string[] = [];
  const driverCalls: string[] = [];
  const WINDOW = { handle: 4242, title: 'Untitled - Notepad', app: 'notepad.exe', pid: 7, minimized: false, maximized: false, foreground: true, display: 0, bounds: [100, 100, 800, 600] };
  const host = {
    request: async (action: string, args: Record<string, unknown> = {}) => {
      hostCalls.push(action);
      if (action === 'apps') return { apps: [{ app: 'notepad.exe', launchPath: 'C:\\Windows\\System32\\notepad.exe', running: 1, windows: 1 }], windows: [WINDOW] };
      if (action === 'launch') return { app: args.app, path: 'C:\\Windows\\System32\\notepad.exe', pid: 7, window: WINDOW };
      if (action === 'displays') return { displays: [{ index: 0, primary: true, name: 'D0', scale: 1, bounds: [0, 0, 1920, 1080], workArea: [0, 0, 1920, 1040] }], virtual: [0, 0, 1920, 1080] };
      if (action === 'capture') return { id: 'abcdef012345', width: 800, height: 600, x: 100, y: 100 };
      if (action === 'fit') return { mime: 'image/png', data: 'AAAA', width: 10, height: 10, scale: 1, quality: 100, chars: 4, overBudget: false, region: [] };
      throw new Error(`unexpected ${action}`);
    },
    telemetry: () => ({ running: hostRunning, starts: 1, restarts: 0, actions: {} }),
    stop: () => { hostRunning = false; hostStoppedCount += 1; },
  } as unknown as DesktopHost;
  const driver = {
    run: async (step: { action: string }) => {
      driverCalls.push(step.action);
      return { ok: true, windows: [WINDOW] };
    },
  };
  return { host, driver, hostCalls, driverCalls, get hostStoppedCount() { return hostStoppedCount; } };
}

async function connectFull(config: Config, origin: JobOrigin, ledger: Ledger, hub: McpHub, desktop: ReturnType<typeof makeFakeDesktop>, db: ReturnType<typeof openStore>) {
  const policy = origin === 'remote' ? remotePolicy(config) : new ExecutionPolicy(config);
  const isHalted = () => ledger.halted();
  const vision = new Vision(desktop.host);
  const visionFacade = new VisionFacade(vision, desktop.host, db, config, isHalted);
  const ref: { bench?: Workbench } = {};
  const onEmergencyStop = (): void => {
    ref.bench?.sessions?.cancelAll();
    ref.bench?.orchestrator?.cancelActive();
    ref.bench?.browser?.cancelActive();
    hub.cancelActive?.();
  };
  const computer = new ComputerFacade(config, db, desktop.driver, vision, new WindowManager(desktop.host, config), undefined, desktop.host, { isHalted, onEmergencyStop });
  const browser = new BrowserFacade(hub, db, 'playwright', vision,
    { assertRunning: () => assertNotEmergencyStopped(config.stateDir, isHalted) });
  const bench: Workbench = {
    origin, config, policy, git: true, browser, computer, vision: visionFacade,
    sessions: new SessionService({ db, stateDir: config.stateDir, policy, config, origin, commands: ['echo', 'sleeper'] }),
    memory: new MemoryService(db, origin),
    bridge: new BridgeService({ db, config, policy, origin }),
    ...(origin === 'local' ? { skills: new SkillsService({ config, db, policy, hub }) } : {}),
  };
  ref.bench = bench;
  attachOrchestrator(bench, db, isHalted);
  const server = createNasMcpServer(ledger, policy, { origin, config, workbench: bench, ...(origin === 'local' ? { hub } : {}) });
  const client = new Client({ name: `emergency-stop-${origin}`, version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await client.callTool({ name, arguments: args }) as { content: { type: string; text?: string }[]; isError?: boolean };
    const text = reply.content.find((block) => block.type === 'text')?.text ?? '{}';
    return { isError: reply.isError === true, value: JSON.parse(text) as Reply };
  };
  const close = async () => {
    bench.orchestrator?.close();
    bench.sessions?.cancelAll();
    await bench.sessions?.idle();
    await client.close();
  };
  return { bench, call, close };
}

test('isEmergencyStopped and assertNotEmergencyStopped report both switches clearly', () => withRoot((root) => {
  const stateDir = join(root, 'state');
  let halted = false;
  assert.deepEqual(isEmergencyStopped(stateDir, () => halted).stopped, false);
  assert.doesNotThrow(() => assertNotEmergencyStopped(stateDir, () => halted));

  halted = true;
  assert.equal(isEmergencyStopped(stateDir, () => halted).halted, true);
  assert.equal(isEmergencyStopped(stateDir, () => halted).desktopStopped, false);
  assert.throws(() => assertNotEmergencyStopped(stateDir, () => halted), /emergency stop.*halt.*owner/i);

  setStop(stateDir, 'PC', 'manual');
  const both = isEmergencyStopped(stateDir, () => halted);
  assert.equal(both.stopped, true);
  assert.equal(both.halted, true);
  assert.equal(both.desktopStopped, true);
  assert.throws(() => assertNotEmergencyStopped(stateDir, () => halted), /desktop emergency stop.*and halt.*owner/i);

  halted = false;
  assert.throws(() => assertNotEmergencyStopped(stateDir, () => halted), /desktop emergency stop.*owner/i);
  clearStop(stateDir);
  assert.doesNotThrow(() => assertNotEmergencyStopped(stateDir, () => halted));
}));

test('owner can inspect the emergency stop without a desktop host, without offering control or remote status', () => withRoot(async (root) => {
  const { config } = makeConfig(root);
  config.computerUse = { enabled: false, allowedApps: [] };
  const ledger = new Ledger(config.stateDir);
  const policy = new ExecutionPolicy(config);
  const remote = remotePolicy(config);
  const benches = createWorkbenches(config, policy, remote);
  const localServer = createNasMcpServer(ledger, policy, { origin: 'local', config, workbench: benches.local });
  const remoteServer = createNasMcpServer(ledger, remote, { origin: 'remote', config, workbench: benches.remote });
  const localClient = new Client({ name: 'local-safety', version: '1.0.0' });
  const remoteClient = new Client({ name: 'remote-safety', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const [c, d] = InMemoryTransport.createLinkedPair();
  try {
    await localServer.connect(b); await localClient.connect(a);
    await remoteServer.connect(d); await remoteClient.connect(c);
    const localTools = (await localClient.listTools()).tools.map((tool) => tool.name);
    const remoteTools = (await remoteClient.listTools()).tools.map((tool) => tool.name);
    assert.ok(localTools.includes('desktop_status'));
    assert.ok(!localTools.includes('desktop_input'));
    assert.ok(!remoteTools.includes('desktop_status'));
    const readStatus = async () => {
      const reply = await localClient.callTool({ name: 'desktop_status', arguments: {} }) as { content: { type: string; text?: string }[]; isError?: boolean };
      assert.notEqual(reply.isError, true);
      return JSON.parse(reply.content[0]!.text!) as { controlAvailable: boolean; stop: { stopped: boolean }; pendingApprovals: unknown[] };
    };
    const initial = await readStatus();
    assert.equal(initial.controlAvailable, false);
    assert.equal(initial.stop.stopped, false);
    assert.deepEqual(initial.pendingApprovals, []);
    setStop(config.stateDir, 'PC', 'synthetic test');
    assert.equal((await readStatus()).stop.stopped, true);
    clearStop(config.stateDir);
    assert.equal((await readStatus()).stop.stopped, false);
  } finally {
    await localClient.close();
    await remoteClient.close();
    await benches.close();
    ledger.close();
  }
}));

test('both daemon halt and desktop emergency stop block all mutating and active tools across local and remote while allowing safe inspection and recovery', () => withRoot(async (root) => {
  const { config, workspace } = makeConfig(root);
  const ledger = new Ledger(config.stateDir);
  const db = openStore(config.stateDir);
  const fakeHub = makeFakeHub();
  const desktop = makeFakeDesktop();
  const local = await connectFull(config, 'local', ledger, fakeHub.hub, desktop, db);
  const remote = await connectFull(config, 'remote', ledger, fakeHub.hub, desktop, db);

  try {
    // Prepare sessions, seed files, and skill metadata before stopping.
    const localSession = await local.call('session_open', { workspace, label: 'local-main' });
    assert.equal(localSession.isError, false, JSON.stringify(localSession.value));
    const localSid = String(localSession.value.id);
    const localDisposable = await local.call('session_open', { workspace, label: 'local-close-a' });
    const localDisposable2 = await local.call('session_open', { workspace, label: 'local-close-b' });
    assert.equal((await local.call('fs_write', { sessionId: localSid, path: 'seed.txt', content: 'hello world\n' })).isError, false);

    const remoteSession = await remote.call('session_open', { workspace, label: 'remote-main' });
    assert.equal(remoteSession.isError, false, JSON.stringify(remoteSession.value));
    const remoteSid = String(remoteSession.value.id);
    const remoteDisposable = await remote.call('session_open', { workspace, label: 'remote-close-a' });
    const remoteDisposable2 = await remote.call('session_open', { workspace, label: 'remote-close-b' });

    const skillList = await local.call('skills_list');
    const skills = skillList.value.skills as { id: string }[];
    const skillId = skills[0]!.id;
    const skillDetail = await local.call('skills_get', { id: skillId });
    const skillSha = String((skillDetail.value.manifest as { sha256?: string } | undefined)?.sha256 ?? skillDetail.value.sha256 ?? '0'.repeat(64));

    const modes: { label: string; activate: () => void; clear: () => void; expected: RegExp; closeLocal: string; closeRemote: string }[] = [
      {
        label: 'daemon halt',
        activate: () => ledger.setHalted(true),
        clear: () => ledger.setHalted(false),
        expected: /emergency stop.*halt/i,
        closeLocal: String(localDisposable.value.id),
        closeRemote: String(remoteDisposable.value.id),
      },
      {
        label: 'desktop emergency stop',
        activate: () => { setStop(config.stateDir, 'PC', 'test stop'); },
        clear: () => clearStop(config.stateDir),
        expected: /stopped by the emergency stop.*desktop emergency stop/i,
        closeLocal: String(localDisposable2.value.id),
        closeRemote: String(remoteDisposable2.value.id),
      },
    ];

    const fakeRunId = '11111111-1111-4111-8111-111111111111';
    const patchText = '--- a/seed.txt\n+++ b/seed.txt\n@@ -1 +1 @@\n-hello world\n+hello patched\n';

    for (const mode of modes) {
      mode.activate();
      const hubCallsBefore = fakeHub.calls.length;

      const blockedCalls = (sid: string, includeLocalOnly: boolean): [string, Record<string, unknown>][] => [
        ['session_open', { workspace }],
        ['fs_write', { sessionId: sid, path: 'blocked.txt', content: 'nope' }],
        ['fs_edit', { sessionId: sid, path: 'seed.txt', oldText: 'hello', newText: 'bye' }],
        ['fs_patch', { sessionId: sid, patch: patchText }],
        ['fs_delete', { sessionId: sid, path: 'seed.txt' }],
        ['checkpoint_create', { sessionId: sid, name: 'cp1' }],
        ['rollback', { sessionId: sid }],
        ['run_command', { sessionId: sid, command: 'echo' }],
        ['verify', { sessionId: sid, checks: ['echo'] }],
        ['git', { sessionId: sid, operation: { op: 'status' } }],
        ['memory_save', { title: 'blocked', body: 'must not save' }],
        ['work_start', { title: 'blocked', goal: 'must not start' }],
        ['browser_open', { url: 'https://example.com' }],
        ['browser_snapshot', {}],
        ['computer_windows', {}],
        ['desktop_launch', { app: 'notepad.exe' }],
        ['desktop_task_start', { plan: { steps: [{ tool: 'computer_windows' }] } }],
        ['bridge_checkin', { platform: 'chatgpt', title: 'test' }],
        ['vision_view', { captureId: 'abcdef012345' }],
        ...(includeLocalOnly ? [
          ['skills_update', { id: skillId, content: '---\nname: demo\ndescription: updated\n---\n', expectedSha256: skillSha }] as [string, Record<string, unknown>],
          ['skills_set_enabled', { id: skillId, enabled: false }] as [string, Record<string, unknown>],
          ['hub_call_tool', { server: 'dummy', tool: 'ping', arguments: {} }] as [string, Record<string, unknown>],
        ] : []),
      ];

      for (const [name, args] of blockedCalls(localSid, true)) {
        const res = await local.call(name, args);
        assert.equal(res.isError, true, `${mode.label}: local ${name} must be blocked`);
        assert.match(res.value.error ?? '', mode.expected, `${mode.label}: local ${name} error message`);
      }

      for (const [name, args] of blockedCalls(remoteSid, false)) {
        const res = await remote.call(name, args);
        assert.equal(res.isError, true, `${mode.label}: remote ${name} must be blocked`);
        assert.match(res.value.error ?? '', mode.expected, `${mode.label}: remote ${name} error message`);
      }

      assert.equal(fakeHub.calls.length, hubCallsBefore, `${mode.label}: neither browser_open/snapshot nor hub_call_tool may reach the hub`);

      // Always-allowed read-only inspection, status, stop, cancel, close, and queued submit tools must still succeed.
      for (const [conn, sid, closeSid, label] of [
        [local, localSid, mode.closeLocal, 'local'],
        [remote, remoteSid, mode.closeRemote, 'remote'],
      ] as const) {
        const allowedCalls: [string, Record<string, unknown>][] = [
          ['get_capabilities', {}],
          ['session_info', { sessionId: sid }],
          ['fs_read', { sessionId: sid, path: 'seed.txt' }],
          ['fs_list', { sessionId: sid }],
          ['fs_search', { sessionId: sid, text: 'hello' }],
          ['desktop_status', {}],
          ['run_cancel', { runId: fakeRunId }],
          ['browser_close', {}],
          ['session_close', { sessionId: closeSid }],
          ['submit_task', { kind: 'verify_file', source: join(workspace, 'seed.txt') }],
        ];
        for (const [name, args] of allowedCalls) {
          const res = await conn.call(name, args);
          assert.equal(res.isError, false, `${mode.label}: ${label} ${name} must still succeed: ${JSON.stringify(res.value)}`);
        }
      }

      // desktop_stop itself must remain callable even when already stopped or halted.
      const stopAgain = await local.call('desktop_stop', { reason: 'confirm stop' });
      assert.equal(stopAgain.isError, false, `${mode.label}: desktop_stop must remain allowed`);
      assert.equal(stopAgain.value.stopped, true);

      // Clean up both stop switches before next mode.
      mode.clear();
      clearStop(config.stateDir);
      ledger.setHalted(false);
    }

    // After resuming (both switches cleared), execution works cleanly again on both origins.
    assert.equal((await local.call('fs_write', { sessionId: localSid, path: 'resumed.txt', content: 'back online' })).isError, false);
    assert.equal((await remote.call('memory_save', { title: 'resumed', body: 'remote resumed' })).isError, false);
    assert.equal((await local.call('computer_windows')).isError, false);
  } finally {
    await local.close();
    await remote.close();
    db.close();
    ledger.close();
  }
}));

test('in-flight run_command and desktop orchestrator tasks cancel when desktop_stop or daemon halt triggers', () => withRoot(async (root) => {
  const { config, workspace } = makeConfig(root);
  const ledger = new Ledger(config.stateDir);
  const localPolicy = new ExecutionPolicy(config);
  const benches = createWorkbenches(config, localPolicy, remotePolicy(config), undefined, undefined, { isHalted: () => ledger.halted() });
  const server = createNasMcpServer(ledger, localPolicy, { origin: 'local', config, workbench: benches.local });
  const client = new Client({ name: 'inflight-test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await client.callTool({ name, arguments: args }) as { content: { type: string; text?: string }[]; isError?: boolean };
    return { isError: reply.isError === true, value: JSON.parse(reply.content[0]!.text!) as Reply };
  };

  try {
    const opened = await call('session_open', { workspace, label: 'inflight' });
    const sid = String(opened.value.id);

    // 1. Triggering desktop_stop cancels an in-flight run_command synchronously via onEmergencyStop.
    const started1 = await call('run_command', { sessionId: sid, command: 'sleeper', waitSeconds: 0 });
    assert.equal(started1.isError, false, JSON.stringify(started1.value));
    assert.equal(started1.value.status, 'running');
    const runId1 = String(started1.value.id);

    const stopRes = await call('desktop_stop', { reason: 'kill inflight command' });
    assert.equal(stopRes.isError, false);
    await benches.local.sessions!.idle();
    const status1 = await call('run_status', { runId: runId1, waitSeconds: 0 });
    assert.equal(status1.value.status, 'cancelled', `expected cancelled after desktop_stop: ${JSON.stringify(status1.value)}`);

    clearStop(config.stateDir);

    // 2. Setting daemon halt cancels an in-flight run_command via stopWatch.
    const started2 = await call('run_command', { sessionId: sid, command: 'sleeper', waitSeconds: 0 });
    assert.equal(started2.isError, false, JSON.stringify(started2.value));
    assert.equal(started2.value.status, 'running');
    const runId2 = String(started2.value.id);

    ledger.setHalted(true);
    const deadline = Date.now() + 4_000;
    let status2 = await call('run_status', { runId: runId2, waitSeconds: 0 });
    while (status2.value.status === 'running' && Date.now() < deadline) {
      await new Promise((done) => setTimeout(done, 100));
      status2 = await call('run_status', { runId: runId2, waitSeconds: 0 });
    }
    assert.equal(status2.value.status, 'cancelled', `expected cancelled after daemon halt: ${JSON.stringify(status2.value)}`);
    ledger.setHalted(false);

    // 3. TaskOrchestrator honors isHalted and cancelActive() aborts a running plan immediately.
    const db = openStore(join(root, 'orch-state'));
    let secondStepCalled = false;
    const caller: DesktopCaller = {
      tools: async () => ['computer_windows', 'computer_act'],
      call: async (name): Promise<ToolReply> => {
        if (name === 'computer_act') secondStepCalled = true;
        return { isError: false, content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
      },
    };
    const orchestrator = new TaskOrchestrator({ db, origin: 'local', stateDir: join(root, 'orch-state'), caller, isHalted: () => ledger.halted(), pollMs: 20 });
    try {
      const planStart = await orchestrator.start({
        steps: [
          { tool: 'computer_windows', waitMs: 2_000 },
          { tool: 'computer_act', args: { step: { action: 'list_windows' } } },
        ],
      }, 0);
      assert.equal(planStart.report.status, 'running');
      ledger.setHalted(true);
      assert.equal(orchestrator.cancelActive(), 1);
      await orchestrator.idle();
      const after = await orchestrator.status(String(planStart.report.taskId), 0);
      assert.equal(after.report.status, 'stopped');
      assert.match(String(after.report.error), /emergency stop.*halt/i);
      assert.equal(secondStepCalled, false, 'second step must never execute after halt');
    } finally {
      orchestrator.close();
      db.close();
    }
  } finally {
    await client.close();
    await benches.close();
    ledger.close();
  }
}));

test('sensitive path and folder protection (tokens/, secrets/, .env) remains intact', () => withRoot(async (root) => {
  const { config, workspace } = makeConfig(root);
  mkdirSync(join(workspace, 'tokens'), { recursive: true });
  mkdirSync(join(workspace, 'secrets'), { recursive: true });
  writeFileSync(join(workspace, '.env'), 'SECRET=1\n');
  writeFileSync(join(workspace, 'tokens', 'api.txt'), 'tok\n');
  writeFileSync(join(workspace, 'secrets', 'key.txt'), 'sec\n');
  writeFileSync(join(workspace, 'safe.txt'), 'visible\n');

  const ledger = new Ledger(config.stateDir);
  const policy = new ExecutionPolicy(config);
  const benches = createWorkbenches(config, policy, undefined, undefined, undefined, { isHalted: () => ledger.halted() });
  const server = createNasMcpServer(ledger, policy, { origin: 'local', config, workbench: benches.local });
  const client = new Client({ name: 'sensitive-path-test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await client.callTool({ name, arguments: args }) as { content: { type: string; text?: string }[]; isError?: boolean };
    return { isError: reply.isError === true, value: JSON.parse(reply.content[0]!.text!) as Reply };
  };

  try {
    const opened = await call('session_open', { workspace });
    const sid = String(opened.value.id);

    for (const rel of ['.env', 'tokens/api.txt', 'secrets/key.txt']) {
      const readRes = await call('fs_read', { sessionId: sid, path: rel });
      assert.equal(readRes.isError, true, `fs_read must refuse ${rel}`);
      const writeRes = await call('fs_write', { sessionId: sid, path: rel, content: 'overwrite' });
      assert.equal(writeRes.isError, true, `fs_write must refuse ${rel}`);
    }

    const listed = await call('fs_list', { sessionId: sid });
    assert.equal(listed.isError, false);
    const names = (listed.value.entries ?? []).map((entry) => entry.name);
    assert.ok(names.includes('safe.txt'));
    assert.ok(!names.includes('.env'), '.env must be hidden from fs_list');
    assert.ok(!names.includes('tokens'), 'tokens/ must be hidden from fs_list');
    assert.ok(!names.includes('secrets'), 'secrets/ must be hidden from fs_list');
  } finally {
    await client.close();
    await benches.close();
    ledger.close();
  }
}));


test('emergency stop invalidates queued browser and desktop operations even after immediate owner resume', () => withRoot(async (root) => {
  const { config } = makeConfig(root);
  const ledger = new Ledger(config.stateDir);
  const db = openStore(config.stateDir);
  const fakeHub = makeFakeHub();
  const desktop = makeFakeDesktop();
  let browserCalls = 0;
  let desktopCalls = 0;
  let releaseBrowser!: () => void;
  let releaseDesktop!: () => void;
  let browserEntered!: () => void;
  let desktopEntered!: () => void;
  const browserReady = new Promise<void>((resolve) => { browserEntered = resolve; });
  const desktopReady = new Promise<void>((resolve) => { desktopEntered = resolve; });
  const browserGate = new Promise<void>((resolve) => { releaseBrowser = resolve; });
  const desktopGate = new Promise<void>((resolve) => { releaseDesktop = resolve; });
  fakeHub.hub.callTool = async () => {
    browserCalls += 1;
    if (browserCalls === 1) { browserEntered(); await browserGate; }
    return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
  };
  desktop.driver.run = async () => {
    desktopCalls += 1;
    if (desktopCalls === 1) { desktopEntered(); await desktopGate; }
    return { ok: true, windows: [] as never[] };
  };
  const local = await connectFull(config, 'local', ledger, fakeHub.hub, desktop, db);
  try {
    const firstBrowser = local.call('browser_snapshot');
    const firstDesktop = local.call('computer_windows');
    await Promise.all([browserReady, desktopReady]);
    const queuedBrowser = local.call('browser_snapshot');
    const queuedDesktop = local.call('computer_windows');
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal((await local.call('desktop_stop')).isError, false);
    clearStop(config.stateDir);
    releaseBrowser();
    releaseDesktop();
    const results = await Promise.all([firstBrowser, firstDesktop, queuedBrowser, queuedDesktop]);
    assert.equal(results[2]!.isError, true);
    assert.equal(results[3]!.isError, true);
    assert.equal(browserCalls, 1);
    assert.equal(desktopCalls, 1);
    assert.equal((await local.call('browser_snapshot')).isError, false);
    assert.equal((await local.call('computer_windows')).isError, false);
  } finally {
    releaseBrowser();
    releaseDesktop();
    await local.close();
    db.close();
    ledger.close();
  }
}));
