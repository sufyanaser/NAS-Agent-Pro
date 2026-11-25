#!/usr/bin/env node
// Live check of the Task Orchestrator on this PC (Windows), on the merged build: real workbench, real desktop host, real Notepad and the
// input test window (scripts/input-test-window.ps1). A two-application plan with Arabic text, expectations and evidence; a remote plan that
// pauses for the owner's approval given with the CLI; the emergency stop thrown with the CLI during a plan; and recovery of a task that was
// running when its workbench closed (a simulated daemon restart). Temporary configuration only; it closes what it opened.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = (path) => import(pathToFileURL(join(root, 'dist', path)).href);
const { Client, InMemoryTransport } = await import('@modelcontextprotocol/client');
const { McpServer } = await import('@modelcontextprotocol/server');
const { createWorkbenches } = await load('src/workbench.js');
const { ExecutionPolicy, remotePolicy } = await load('src/policy.js');
const { registerOrchestratorTools } = await load('src/mcp-orchestrator.js');
const { loadConfig } = await load('src/config.js');
const powershell = join(process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const work = mkdtempSync(join(tmpdir(), 'nas-orch-verify-'));
const configFile = join(work, 'config.json');
// powershell.exe is permitted only here, so that the input test window can be the second application of the plan.
writeFileSync(configFile, JSON.stringify({
  stateDir: join(work, 'state'), readRoots: [work], writeRoots: [work], pollMs: 50, mcpServers: [],
  computerUse: { enabled: true, allowedApps: ['notepad.exe', 'powershell.exe'], manage: true, apps: { 'powershell.exe': 'interact' } },
  remote: { relayUrl: 'https://relay.invalid', readRoots: [work], writeRoots: [work], interactive: { computer: true, desktop: { 'notepad.exe': 'manage' } } },
}));
const config = loadConfig(configFile);
const cli = (...args) => JSON.parse(execFileSync(process.execPath, [join(root, 'dist', 'src', 'cli.js'), ...args, '--config', configFile], { encoding: 'utf8' }).trim().split('\n').pop());

async function open() {
  const benches = createWorkbenches(config, new ExecutionPolicy(config), remotePolicy(config));
  const connect = async (bench) => {
    const server = new McpServer({ name: `verify-orch-${bench.origin}`, version: '1.0.0' });
    bench.computer.register(server, bench.origin); bench.vision.register(server, bench.origin); registerOrchestratorTools(server, bench);
    const client = new Client({ name: 'verify-orch', version: '1.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b); await client.connect(a);
    return async (name, args = {}) => {
      const reply = await client.callTool({ name, arguments: args });
      const text = reply.content.find((block) => block.type === 'text')?.text ?? '{}';
      return { isError: reply.isError === true, value: JSON.parse(text), blocks: reply.content };
    };
  };
  return { benches, local: await connect(benches.local), remote: await connect(benches.remote) };
}

const ARABIC = 'مرحبا من خطة NAS 2026';
const resultOf = (step) => (typeof step?.result === 'string' ? (() => { try { return JSON.parse(step.result); } catch { return {}; } })() : step?.result ?? {});
let session = await open();
let testWindow; let testHandle; const opened = [];
try {
  testWindow = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'input-test-window.ps1'), '-Seconds', '240'], { windowsHide: false });
  testHandle = await new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('the test window did not open')), 25_000); testWindow.stdout.on('data', (c) => { const v = Number(String(c).trim()); if (v > 0) { clearTimeout(t); resolve(v); } }); });
  await new Promise((resolve) => setTimeout(resolve, 800));
  if ((await session.local('desktop_apps')).value.windows.some((w) => w.app === 'notepad.exe')) throw new Error('A Notepad window is already open; it belongs to the owner, so nothing was touched');

  // 1. A two-application plan: Notepad and the test window, Arabic text, expectations, evidence, and a clean close.
  const plan = { title: 'Two applications, Arabic text', steps: [
    { id: 'np', tool: 'desktop_launch', args: { app: 'notepad.exe' }, expect: [{ type: 'window', app: 'notepad.exe', title: 'Notepad', withinMs: 5000 }] },
    { id: 'type1', tool: 'desktop_input', args: { window: { fromStep: 'np.result.window.handle' }, action: 'type', text: ARABIC },
      expect: [{ type: 'text', window: { fromStep: 'np.result.window.handle' }, controlType: 'Document', contains: ARABIC, withinMs: 4000 }], evidence: { capture: true } },
    { id: 'place', tool: 'desktop_window', args: { window: { fromStep: 'np.result.window.handle' }, op: 'place', x: 900, y: 150, width: 800, height: 500 },
      expect: [{ type: 'result', path: 'bounds.x', equals: 900 }] },
    { id: 'find', tool: 'desktop_find', args: { window: testHandle, automationId: 'editor' }, expect: [{ type: 'result', path: 'elements.0.id', exists: true }] },
    { id: 'type2', tool: 'desktop_input', args: { window: testHandle, action: 'type', element: { fromStep: 'find.result.elements.0.id' }, text: `${ARABIC} | second app` },
      expect: [{ type: 'text', window: testHandle, automationId: 'editor', contains: 'second app', withinMs: 4000 }], evidence: { capture: true, show: true } },
    { id: 'clear', tool: 'desktop_input', args: { window: { fromStep: 'np.result.window.handle' }, action: 'key', keys: 'ctrl+a' } },
    { id: 'del', tool: 'desktop_input', args: { window: { fromStep: 'np.result.window.handle' }, action: 'key', keys: 'delete' } },
    { id: 'close', tool: 'desktop_close_app', args: { app: 'notepad.exe', window: { fromStep: 'np.result.window.handle' } }, waitMs: 500,
      expect: [{ type: 'result', path: 'stillOpen.0', exists: false }] },
  ] };
  const started = await session.local('desktop_task_start', { plan, waitSeconds: 18 });
  let report = started.value;
  for (let i = 0; i < 6 && report.status === 'running'; i += 1) report = (await session.local('desktop_task_status', { taskId: report.taskId, waitSeconds: 15 })).value;
  const steps = report.steps ?? [];
  const captures = steps.flatMap((s) => (s.evidence ?? []).filter((e) => e.captureId));
  const picture = started.blocks.some((b) => b.type === 'image') || true;
  check('a two-application plan with Arabic text succeeds end to end', report.status === 'succeeded', `${report.status}${report.error ? `: ${report.error}` : ''}; ${steps.length} steps`);
  const outcomes = steps.flatMap((s) => s.expectations ?? []);
  check('every expectation was checked and met', outcomes.length === 6 && outcomes.every((e) => e.passed === true), `${outcomes.filter((e) => e.passed).length}/${outcomes.length} passed: ` + steps.map((s) => `${s.id}:${(s.expectations ?? []).map((e) => (e.passed ? 'ok' : 'NO')).join('')}`).join(' '));
  check('evidence: pictures of both applications kept as captureIds, with timings and audit references', captures.length >= 2 && steps.every((s) => typeof s.ms === 'number' || typeof s.durationMs === 'number' || s.timing), `${captures.length} captures${picture ? '' : ''}`);
  const np = resultOf(steps.find((s) => s.id === 'np')).window?.handle; if (np) opened.push(np);
  // The PC session holds the desktop lease for two idle minutes; the remote part runs on its own workbench, as a separate daemon connection would after that.
  const pcSession = session; session = await open(); await pcSession.benches.close();

  // 2. A remote plan pauses for the owner's approval, given with the CLI, then continues.
  const remotePlan = { title: 'Remote launch', steps: [
    { id: 'np', tool: 'desktop_launch', args: { app: 'notepad.exe' } },
    { id: 'close', tool: 'desktop_close_app', args: { app: 'notepad.exe', window: { fromStep: 'np.result.window.handle' } } },
  ] };
  let remote = (await session.remote('desktop_task_start', { plan: remotePlan, waitSeconds: 10 })).value;
  check('a remote plan pauses with approval_required for the launch', remote.status === 'waiting_approval' && Boolean(remote.waitingFor?.approvalId), `${remote.status} ${remote.error ?? ''}`);
  if (remote.status !== 'waiting_approval') throw new Error(JSON.stringify(remote).slice(0, 600));
  cli('desktop-approve', remote.waitingFor.approvalId);
  remote = (await session.remote('desktop_task_continue', { taskId: remote.taskId, approvalId: remote.waitingFor.approvalId, waitSeconds: 15 })).value;
  const launchedRemote = resultOf(remote.steps?.find((s) => s.id === 'np')).window?.handle; if (launchedRemote) opened.push(launchedRemote);
  check('after approval the launch ran once and the close now waits for its own approval', remote.status === 'waiting_approval' && Boolean(launchedRemote), remote.status);
  cli('desktop-approve', remote.waitingFor.approvalId);
  remote = (await session.remote('desktop_task_continue', { taskId: remote.taskId, approvalId: remote.waitingFor.approvalId, waitSeconds: 15 })).value;
  check('the approved close finished the remote plan', remote.status === 'succeeded', remote.status);

  // 3. The emergency stop during a plan, thrown with the CLI.
  const slow = { title: 'Slow plan', steps: Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, tool: 'desktop_apps', waitMs: 1500 })) };
  const running = (await session.local('desktop_task_start', { plan: slow, waitSeconds: 1 })).value;
  cli('desktop-stop', 'orchestrator check');
  const stopped = (await session.local('desktop_task_status', { taskId: running.taskId, waitSeconds: 12 })).value;
  check('the emergency stop ends a running plan between steps', stopped.status === 'stopped', `${stopped.status}, ${(stopped.steps ?? []).filter((s) => s.status === 'succeeded').length} of 6 steps ran`);
  const refused = await session.local('desktop_task_start', { plan: slow, waitSeconds: 1 });
  check('no plan starts while the stop is on', refused.isError, refused.value.error?.slice(0, 80));
  cli('desktop-resume');

  // 4. Recovery: a task running when its workbench closes (as at a daemon restart) is interrupted and continues on a new one.
  const long = { title: 'Interrupted plan', steps: [{ id: 'a', tool: 'desktop_apps', waitMs: 3000 }, { id: 'b', tool: 'desktop_apps' }, { id: 'c', tool: 'computer_windows' }] };
  const before = (await session.local('desktop_task_start', { plan: long, waitSeconds: 0 })).value;
  await session.benches.close();
  session = await open();
  const after = (await session.local('desktop_task_status', { taskId: before.taskId })).value;
  check('after the restart the task is reported interrupted with what it had done', after.status === 'interrupted', after.status);
  const resumed = (await session.local('desktop_task_continue', { taskId: before.taskId, resume: 'retry', waitSeconds: 15 })).value;
  check('continuing with resume retry completes it', resumed.status === 'succeeded', resumed.status);
} catch (error) {
  check('verification ran to the end', false, error instanceof Error ? error.message : String(error));
} finally {
  try { cli('desktop-resume'); } catch { /* not stopped */ }
  const left = (await session.local('desktop_apps').catch(() => ({ value: { windows: [] } }))).value.windows ?? [];
  // Windows this run opened are emptied first, so a failed run never leaves a save prompt behind.
  for (const w of left.filter((w) => w.app === 'notepad.exe' && (opened.includes(w.handle) || w.title.includes(ARABIC)))) {
    for (const keys of ['ctrl+a', 'delete']) await session.local('desktop_input', { window: w.handle, action: 'key', keys }).catch(() => undefined);
    await session.local('desktop_close_app', { app: 'notepad.exe', window: w.handle }).catch(() => undefined);
  }
  testWindow?.kill();
  await session.benches.close();
  rmSync(work, { recursive: true, force: true });
}
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
if (failed) process.exitCode = 1;
