// Restarts the local engine after the owner approved a policy that applies at the next start (a new desktop policy). Main window only.
// It stops only the process that answers /health on the engine's port, and only when its command line is the engine (cli.js daemon), then
// starts the signed-in user's own scheduled task, which brings the engine back. Without that task (a development checkout) it changes
// nothing and says how to restart by hand.
import { execFile } from 'node:child_process';
import { dirname, join } from 'node:path';
import type { ApiReply } from '../shared/api.js';
import { fetchHealth } from './instance.js';
import { TASK_NAME, powershellPath } from './setup-probes.js';

const SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "try { $null = Get-ScheduledTask -TaskName $env:NAS_TASK } catch { [Console]::Out.Write('NO_TASK'); exit 3 }",
  "$id = [int]$env:NAS_PID",
  "if ($id -gt 0) { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $id); if ($p) { if ($p.CommandLine -notmatch 'cli\\.js\\S*\\s+daemon\\b') { [Console]::Out.Write('NOT_ENGINE'); exit 4 }; Stop-Process -Id $id -Force; Wait-Process -Id $id -Timeout 15 -ErrorAction SilentlyContinue } }",
  "Start-ScheduledTask -TaskName $env:NAS_TASK",
  "[Console]::Out.Write('STARTED')",
].join('\n');

export interface RestartDeps {
  /** The engine's port, from the running instance record or the configuration; null when it cannot be known. */
  port: () => number | null;
  health?: typeof fetchHealth;
  run?: (pid: number) => Promise<{ code: number | null; out: string }>;
  sleep?: (ms: number) => Promise<void>;
  waitMs?: number;
}

/** Windows PowerShell 5.1 with its own module folder: a PowerShell 7 PSModulePath would hide the ScheduledTasks module. */
function runScript(pid: number): Promise<{ code: number | null; out: string }> {
  const shell = powershellPath();
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'psmodulepath')),
    PSModulePath: join(dirname(shell), 'Modules'), NAS_TASK: TASK_NAME, NAS_PID: String(pid) };
  return new Promise((resolve) => {
    execFile(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')], { env, timeout: 45_000, windowsHide: true },
      (error, stdout) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, out: String(stdout ?? '').trim() }));
  });
}

export async function restartEngine(deps: RestartDeps): Promise<ApiReply<{ output: string }>> {
  if (process.platform !== 'win32') return { ok: false, error: 'Restarting the engine from the window is available on Windows only.' };
  const port = deps.port();
  if (port === null) return { ok: false, error: 'The engine port is not known. Restart the engine yourself.' };
  const health = deps.health ?? fetchHealth;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const before = await health(port);
  const result = await (deps.run ?? runScript)(before?.pid ?? 0);
  if (result.out.includes('NO_TASK')) return { ok: false, error: 'This PC has no NAS Agent Pro start task, so the window cannot restart the engine. Restart it yourself.' };
  if (result.out.includes('NOT_ENGINE')) return { ok: false, error: 'The program on the engine port is not the NAS Agent Pro engine. Nothing was stopped.' };
  if (result.code !== 0 || !result.out.includes('STARTED')) return { ok: false, error: 'The engine could not be restarted. Restart it yourself.' };
  const end = Date.now() + (deps.waitMs ?? 45_000);
  while (Date.now() < end) {
    const now = await health(port);
    if (now && now.pid !== before?.pid) return { ok: true, value: { output: JSON.stringify({ restarted: true, pid: now.pid, version: now.version }) } };
    await sleep(500);
  }
  return { ok: false, error: 'The engine was asked to start but has not answered yet. Check again in a moment.' };
}
