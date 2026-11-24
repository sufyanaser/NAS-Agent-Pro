#!/usr/bin/env node
// Live check of the desktop permission model on this PC (Windows), through the real workbench, desktop host, CLI and a real Notepad:
// denied applications blacked out of a screen picture (pixels checked), a remote launch and close that wait for the owner's approval given
// with the CLI, the remote tier cap, and the emergency stop thrown with the CLI ending the running host and refusing every call until the
// owner resumes. It uses a temporary configuration, never the owner's, and leaves no window it did not open. Run after `npm run build`.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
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
const powershell = join(process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const work = mkdtempSync(join(tmpdir(), 'nas-guard-verify-'));
const configFile = join(work, 'config.json');
const settings = {
  stateDir: join(work, 'state'), readRoots: [work], writeRoots: [work], pollMs: 50, mcpServers: [],
  // powershell.exe is denied here only so that the test window of scripts/vision-test-window.ps1 stands in for a credential prompt.
  computerUse: { enabled: true, allowedApps: ['notepad.exe'], manage: true, screenCapture: true, deniedApps: ['powershell.exe'] },
  remote: { relayUrl: 'https://relay.invalid', readRoots: [work], writeRoots: [work], interactive: { computer: true, desktop: { 'notepad.exe': 'manage' } } },
};
writeFileSync(configFile, JSON.stringify(settings));
const { loadConfig } = await load('src/config.js');
const config = loadConfig(configFile);
const cli = (...args) => JSON.parse(execFileSync(process.execPath, [join(root, 'dist', 'src', 'cli.js'), ...args, '--config', configFile], { encoding: 'utf8' }).trim().split('\n').pop());
// The masking check runs on its own workbench: the desktop lease it takes for the PC must not block the remote part that follows.
const pcOnly = createWorkbenches(config, new ExecutionPolicy(config));
const benches = createWorkbenches(config, new ExecutionPolicy(config), remotePolicy(config));

async function connect(bench) {
  const server = new McpServer({ name: `verify-guard-${bench.origin}`, version: '1.0.0' });
  bench.computer.register(server, bench.origin);
  bench.vision.register(server, bench.origin);
  const client = new Client({ name: 'verify-guard', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  return async (name, args = {}) => {
    const reply = await client.callTool({ name, arguments: args });
    const text = reply.content.find((block) => block.type === 'text')?.text ?? '{}';
    return { isError: reply.isError === true, value: JSON.parse(text), blocks: reply.content, close: () => client.close() };
  };
}

function samplePixels(base64, points) {
  const file = join(work, `picture-${results.length}.bin`);
  writeFileSync(file, Buffer.from(base64, 'base64'));
  const script = `Add-Type -AssemblyName System.Drawing; $b = [System.Drawing.Bitmap]::FromFile('${file}'); ` +
    `$out = foreach ($p in '${points.map(([x, y]) => `${x},${y}`).join(';')}'.Split(';')) { $xy = $p.Split(','); ` +
    `$c = $b.GetPixel([int]([double]$xy[0] * ($b.Width - 1)), [int]([double]$xy[1] * ($b.Height - 1))); '{0},{1},{2}' -f $c.R, $c.G, $c.B }; $b.Dispose(); $out -join ';'`;
  return spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true }).stdout.trim().split(';').map((pixel) => pixel.split(',').map(Number));
}

const pc = await connect(pcOnly.local);
const local = await connect(benches.local);
const remote = await connect(benches.remote);
let windowProcess; let notepad;
try {
  // 1. A denied application's window is blacked out of a region picture.
  windowProcess = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'vision-test-window.ps1'), '-Seconds', '60'], { windowsHide: false });
  await new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('the test window did not open')), 20_000); windowProcess.stdout.on('data', () => { clearTimeout(t); resolve(); }); });
  await new Promise((resolve) => setTimeout(resolve, 800));
  const region = { type: 'region', x: 150, y: 150, width: 1000, height: 700 }; // the test window sits at (200,200) with an 800x500 client area
  const shot = await pc('desktop_capture', { target: region });
  const image = shot.blocks.find((block) => block.type === 'image');
  const meta = JSON.parse(shot.blocks.find((block) => block.type === 'text' && block.text.includes('captureId'))?.text ?? '{}');
  const pixels = image ? samplePixels(image.data, [[0.3, 0.3], [0.6, 0.3], [0.3, 0.6], [0.6, 0.6]]) : [];
  check('a denied application\'s window is blacked out of a screen picture', Boolean(meta.masked) && pixels.length === 4 && pixels.every((p) => p.every((v) => v === 0)), `${meta.masked ?? 'not masked'}; ${JSON.stringify(pixels)}`);
  windowProcess.kill(); windowProcess = undefined;
  await pcOnly.close();

  // 2. Remote: a picture of a display is refused, a launch waits for the owner, the CLI approves it, the repeated call launches once.
  const screen = await remote('desktop_capture', { target: { type: 'display', index: 0 } });
  check('a remote picture of a whole display is refused', screen.isError && /PC only/.test(screen.value.error), screen.value.error);
  const before = await remote('desktop_apps');
  if ((before.value.windows ?? []).length > 0) throw new Error('A Notepad window is already open; it belongs to the owner, so the launch test was skipped');
  const asked = await remote('desktop_launch', { app: 'notepad.exe' });
  check('a remote launch answers approval_required and starts nothing', asked.value.error === 'approval_required' && (await remote('desktop_apps')).value.windows.length === 0, asked.value.approvalId);
  const pending = cli('desktop-status').pending;
  check('the owner sees the pending request on the PC', pending.some((item) => item.id === asked.value.approvalId), `${pending.length} pending`);
  check('the owner approves it with the CLI', cli('desktop-approve', asked.value.approvalId).status === 'approved');
  const launched = await remote('desktop_launch', { app: 'notepad.exe', approvalId: asked.value.approvalId });
  notepad = launched.value.window?.handle;
  check('the same call with the approval launches Notepad', !launched.isError && Boolean(notepad), `window ${notepad}`);
  const again = await remote('desktop_launch', { app: 'notepad.exe', approvalId: asked.value.approvalId });
  check('the approval cannot be used twice', again.isError && /already used/.test(again.value.error), again.value.error);
  const moved = await remote('desktop_window', { window: notepad, op: 'place', x: 400, y: 300, width: 900, height: 600 });
  check('a remote window change that needs no approval runs at the granted tier', !moved.isError && moved.value.bounds?.x === 400, JSON.stringify(moved.value.bounds));
  const conflict = await local('desktop_window', { window: notepad, op: 'focus' });
  check('while the remote session drives the desktop, the PC session is refused (one driver at a time)', conflict.isError && /in use by the remote session/.test(conflict.value.error), conflict.value.error);

  // 3. The emergency stop, thrown with the CLI while the host runs: every call refused, the host ended, then the owner resumes.
  check('the desktop host is running before the stop', benches.local.vision.host.telemetry().running);
  cli('desktop-stop', 'verification');
  await new Promise((resolve) => setTimeout(resolve, 1_600));
  check('the stop ends the running desktop host within a second or two', !benches.local.vision.host.telemetry().running);
  const refused = await Promise.all([local('computer_windows'), remote('desktop_apps'), remote('desktop_capture', { target: { type: 'window', window: notepad } }), remote('desktop_close_app', { app: 'notepad.exe' })]);
  check('every desktop call from both connections is refused while stopped', refused.every((r) => r.isError && /emergency stop/.test(r.value.error)), refused.map((r) => r.value.error?.slice(0, 40)).join(' | '));
  const stillOpen = await (async () => { cli('desktop-resume'); return (await remote('desktop_apps')).value.windows.some((w) => w.handle === notepad); })();
  check('after the owner resumes, calls work again and the window was never touched', stillOpen);

  // 4. Closing from remote also waits for the owner.
  const close = await remote('desktop_close_app', { app: 'notepad.exe', window: notepad });
  check('a remote close answers approval_required', close.value.error === 'approval_required');
  cli('desktop-approve', close.value.approvalId);
  const closed = await remote('desktop_close_app', { app: 'notepad.exe', window: notepad, approvalId: close.value.approvalId });
  check('the approved close closes the window politely', !closed.isError && closed.value.stillOpen.length === 0);
  if (!closed.isError) notepad = undefined;

  const audit = benches.db.prepare("SELECT tool, detail FROM interactive_audit WHERE tool LIKE 'desktop:%' ORDER BY rowid").all();
  check('stop, resume, approvals and every call are in the audit log', ['desktop:stop', 'desktop:resume', 'desktop:approval', 'desktop:launch', 'desktop:close'].every((tool) => audit.some((row) => row.tool === tool)), `${audit.length} records`);
} catch (error) {
  check('verification ran to the end', false, error instanceof Error ? error.message : String(error));
} finally {
  windowProcess?.kill();
  try { cli('desktop-resume'); } catch { /* already resumed */ }
  if (notepad) { const id = (await remote('desktop_close_app', { app: 'notepad.exe', window: notepad }).catch(() => ({ value: {} }))).value.approvalId; if (id) { cli('desktop-approve', id); await remote('desktop_close_app', { app: 'notepad.exe', window: notepad, approvalId: id }).catch(() => undefined); } }
  await pcOnly.close().catch(() => undefined);
  await benches.close();
  rmSync(work, { recursive: true, force: true });
}
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
if (failed) process.exitCode = 1;
