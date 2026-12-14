import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { ApiReply } from '../shared/api.js';
import { REMOTE_SWITCHES, tierMap, type ConfigFlags, type RemoteSwitch } from '../shared/api-workbench.js';
import type { ControlSpec } from './control.js';
import { daemonCliOf } from './daemon-cli.js';

/**
 * Read-only checks for the setup wizard that are not daemon tools. Each runs one fixed program with arguments built in this file:
 * the daemon's own command line for `remote-status` (a GET to the relay with the device token, which only that command reads), and
 * Windows PowerShell for the scheduled task (Get-ScheduledTask, which needs no elevation for the signed-in user's own task).
 * Nothing here changes the daemon, its configuration, the relay or the task.
 */

export const TASK_NAME = 'NASAgentPro-Daemon';

/** Windows PowerShell by its full path, never from PATH, so a program planted earlier on PATH cannot stand in for it. */
export const powershellPath = (): string => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// Dates are converted to ISO in the script (PowerShell 5.1 would write "/Date(ms)/"); lists are wrapped in @() and the reader still
// accepts a lone object or {} (see asList in shared/api-workbench.ts).
export const TASK_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  `$name = '${TASK_NAME}'`,
  'function Out-Json($value) { $value | ConvertTo-Json -Compress -Depth 4 }',
  'try { $task = Get-ScheduledTask -TaskName $name } catch { Out-Json ([pscustomobject]@{ found = $false; reason = [string]$_.Exception.Message }); exit 0 }',
  '$info = $null',
  'try { $info = Get-ScheduledTaskInfo -TaskName $name } catch { }',
  'function To-Iso($d) { if ($d) { $d.ToUniversalTime().ToString(\'o\') } else { $null } }',
  'Out-Json ([pscustomobject]@{',
  '  found = $true; name = [string]$task.TaskName; state = [string]$task.State; enabled = [bool]$task.Settings.Enabled',
  '  runLevel = [string]$task.Principal.RunLevel; multipleInstances = [string]$task.Settings.MultipleInstances',
  '  triggers = @($task.Triggers | ForEach-Object { [pscustomobject]@{ kind = [string]$_.CimClass.CimClassName; enabled = [bool]$_.Enabled; interval = [string]$_.Repetition.Interval } })',
  '  lastRunTime = $(if ($info) { To-Iso $info.LastRunTime } else { $null })',
  '  lastTaskResult = $(if ($info) { [int64]$info.LastTaskResult } else { $null })',
  '  nextRunTime = $(if ($info) { To-Iso $info.NextRunTime } else { $null })',
  '})',
].join('\n');

export function scheduledTaskSpec(): ControlSpec {
  // -EncodedCommand takes UTF-16LE base64, so the script reaches PowerShell without any quoting by a shell.
  return { command: powershellPath(), args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(TASK_SCRIPT, 'utf16le').toString('base64')], timeoutMs: 20_000 };
}

export const cliPathOf = (projectRoot: string): string => daemonCliOf(projectRoot);

/** The code is checked by the caller (eight letters and digits); it is passed as one argument, never through a shell. */
export function approveSpec(projectRoot: string, configPath: string, code: string, node = process.env.NAS_AGENT_NODE ?? 'node'): ControlSpec {
  return { command: node, args: [cliPathOf(projectRoot), 'remote-approve', code, '--config', configPath], timeoutMs: 30_000 };
}

export function remoteStatusSpec(projectRoot: string, configPath: string, node = process.env.NAS_AGENT_NODE ?? 'node'): ControlSpec {
  return { command: node, args: [cliPathOf(projectRoot), 'remote-status', '--config', configPath], timeoutMs: 30_000 };
}

/** This PC's identity and link switch, read from local files by the daemon's command line. Nothing is sent to the relay. */
export function identitySpec(projectRoot: string, configPath: string, node = process.env.NAS_AGENT_NODE ?? 'node'): ControlSpec {
  return { command: node, args: [cliPathOf(projectRoot), 'remote-identity', '--config', configPath], timeoutMs: 15_000 };
}

export function updateSpec(projectRoot: string, configPath: string, command: 'update-status' | 'update-check' | 'update-policy' | 'update-apply', extra: string[] = [], node = process.env.NAS_AGENT_NODE ?? 'node'): ControlSpec {
  return { command: node, args: [cliPathOf(projectRoot), command, ...extra, '--config', configPath], timeoutMs: command === 'update-apply' ? 120_000 : 30_000 };
}

export function installedAppsSpec(projectRoot: string, configPath: string, node = process.env.NAS_AGENT_NODE ?? 'node'): ControlSpec {
  return { command: node, args: [cliPathOf(projectRoot), 'desktop-installed-apps', '--config', configPath], timeoutMs: 45_000 };
}

/** Runs one fixed program and returns its standard output (bounded), or what it reported on failure. */
export function runFixed(spec: ControlSpec, maxChars = 8_000): Promise<ApiReply<{ output: string }>> {
  return new Promise((resolve) => {
    execFile(spec.command, spec.args, { timeout: spec.timeoutMs ?? 15_000, windowsHide: true, maxBuffer: Math.max(256 * 1024, maxChars * 2) }, (error, stdout, stderr) => {
      if (error) resolve({ ok: false, error: (String(stderr).trim() || error.message).replace(/^Error: /, '').slice(0, 400) });
      else resolve({ ok: true, value: { output: String(stdout).trim().slice(0, maxChars) } });
    });
  });
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []);

/**
 * Reads only these switches from the daemon's configuration file. Paths, roots, commands and engine settings other than the names listed
 * below are not read; the file holds no secrets (tokens are separate files that only the daemon and daemon-link.ts read).
 * This is what the file says now: the running daemon read it when it started.
 */
/**
 * An install from 0.4.0 on has its own key pair instead of a shared enrollment key. Only the presence of the identity file is checked;
 * the file is never opened here (the daemon alone reads it).
 */
function hasDeviceIdentity(configPath: string, stateDir: unknown): boolean {
  return typeof stateDir === 'string' && stateDir.length > 0 && existsSync(join(resolve(dirname(configPath), stateDir), 'device-identity.json'));
}

export function readConfigFlags(configPath: string, projectRoot: string): ConfigFlags {
  const raw = JSON.parse(readFileSync(configPath, 'utf8')) as unknown;
  if (!isObject(raw)) throw new Error('The daemon configuration is not a JSON object.');
  let effectiveRaw: Record<string, unknown> = raw;
  let permissionsError: string | undefined;
  let hasApprovedPolicy = false;
  const stateDir = typeof raw.stateDir === 'string' && raw.stateDir.length > 0 ? resolve(dirname(configPath), raw.stateDir) : null;
  if (stateDir) {
    const permPath = join(stateDir, 'permissions.json');
    if (existsSync(permPath)) {
      try {
        const parsed = JSON.parse(readFileSync(permPath, 'utf8')) as unknown;
        if (!isObject(parsed) || parsed.version !== 1 || !isObject(parsed.policy) || parsed.policy.version !== 1) {
          permissionsError = 'permissions.json has an invalid format.';
        } else {
          const policy = parsed.policy;
          const merged: Record<string, unknown> = { ...raw };
          for (const key of ['readRoots', 'writeRoots', 'shell', 'commands', 'computerUse', 'bridge'] as const) {
            if (policy[key] !== undefined) merged[key] = policy[key];
            else delete merged[key];
          }
          if (isObject(policy.remote) || isObject(raw.remote)) {
            const baseRemote = isObject(raw.remote) ? { ...raw.remote } : {};
            const policyRemote = isObject(policy.remote) ? policy.remote : {};
            for (const key of ['readRoots', 'writeRoots', 'allowedKinds', 'interactive'] as const) {
              if (policyRemote[key] !== undefined) baseRemote[key] = policyRemote[key];
              else if (policy.remote !== undefined) delete baseRemote[key];
            }
            merged.remote = baseRemote;
          }
          effectiveRaw = merged;
          hasApprovedPolicy = true;
        }
      } catch (error) {
        permissionsError = error instanceof Error ? error.message.slice(0, 300) : 'permissions.json could not be parsed.';
      }
    }
  }
  const remote = isObject(effectiveRaw.remote) ? effectiveRaw.remote : null;
  const interactive = remote && isObject(remote.interactive) ? remote.interactive : {};
  const computer = isObject(effectiveRaw.computerUse) ? effectiveRaw.computerUse : {};
  let relayHost: string | null = null;
  if (remote && typeof remote.relayUrl === 'string') { try { relayHost = new URL(remote.relayUrl).host; } catch { relayHost = null; } }
  const cliPath = cliPathOf(projectRoot);
  return {
    configPath, projectRoot, cliPath, cliBuilt: existsSync(cliPath),
    remote: {
      configured: remote !== null, enrolled: remote !== null && ((typeof remote.enrollKey === 'string' && remote.enrollKey.length > 0) || hasDeviceIdentity(configPath, raw.stateDir)), relayHost,
      interactive: Object.fromEntries(REMOTE_SWITCHES.map((key) => [key, interactive[key] === true])) as Record<RemoteSwitch, boolean>,
      commands: list(interactive.commands), desktop: tierMap(interactive.desktop),
    },
    computerUse: { enabled: computer.enabled === true, allowedApps: list(computer.allowedApps), screenCapture: computer.screenCapture === true, manage: computer.manage === true, apps: tierMap(computer.apps) },
    ...(hasApprovedPolicy ? {
      shell: { enabled: isObject(effectiveRaw.shell) && effectiveRaw.shell.enabled === true },
      bridge: { enabled: isObject(effectiveRaw.bridge) && effectiveRaw.bridge.enabled === true },
      roots: {
        localRead: list(effectiveRaw.readRoots),
        localWrite: list(effectiveRaw.writeRoots),
        remoteRead: list(remote?.readRoots),
        remoteWrite: list(remote?.writeRoots),
      },
    } : {}),
    ...(permissionsError ? { permissionsError } : {}),
  };
}

export interface SetupProbes {
  config(): ConfigFlags;
  remoteStatus(): Promise<ApiReply<{ output: string }>>;
  scheduledTask(): Promise<ApiReply<{ output: string }>>;
  approve(code: string): Promise<ApiReply<{ output: string }>>;
  identity(): Promise<ApiReply<{ output: string }>>;
  updateStatus?(): Promise<ApiReply<{ output: string }>>;
  updateCheck?(): Promise<ApiReply<{ output: string }>>;
  updatePolicy?(policy: string): Promise<ApiReply<{ output: string }>>;
  updateApply?(): Promise<ApiReply<{ output: string }>>;
  installedApps?(): Promise<ApiReply<{ output: string }>>;
}

export type IconResolver = (filePath: string) => Promise<string | null>;

export function createProbes(projectRoot: string, configPath: () => string, resolveIcon?: IconResolver): SetupProbes {
  return {
    config: () => readConfigFlags(configPath(), projectRoot),
    remoteStatus: () => {
      const cli = cliPathOf(projectRoot);
      if (!existsSync(cli)) return Promise.resolve({ ok: false, error: `The daemon command line was not found at ${cli}. Build the daemon first (npm run build in the project folder).` });
      return runFixed(remoteStatusSpec(projectRoot, configPath()));
    },
    approve: (code) => {
      const cli = cliPathOf(projectRoot);
      if (!existsSync(cli)) return Promise.resolve({ ok: false, error: `The daemon command line was not found at ${cli}.` });
      return runFixed(approveSpec(projectRoot, configPath(), code));
    },
    identity: () => {
      const cli = cliPathOf(projectRoot);
      if (!existsSync(cli)) return Promise.resolve({ ok: false, error: `The daemon command line was not found at ${cli}.` });
      return runFixed(identitySpec(projectRoot, configPath()));
    },
    updateStatus: () => {
      const cli = cliPathOf(projectRoot);
      if (!existsSync(cli)) return Promise.resolve({ ok: false, error: `The daemon command line was not found at ${cli}.` });
      return runFixed(updateSpec(projectRoot, configPath(), 'update-status'));
    },
    updateCheck: () => {
      const cli = cliPathOf(projectRoot);
      if (!existsSync(cli)) return Promise.resolve({ ok: false, error: `The daemon command line was not found at ${cli}.` });
      return runFixed(updateSpec(projectRoot, configPath(), 'update-check'));
    },
    updatePolicy: (policy: string) => {
      const cli = cliPathOf(projectRoot);
      if (!existsSync(cli)) return Promise.resolve({ ok: false, error: `The daemon command line was not found at ${cli}.` });
      return runFixed(updateSpec(projectRoot, configPath(), 'update-policy', [policy]));
    },
    updateApply: () => {
      const cli = cliPathOf(projectRoot);
      if (!existsSync(cli)) return Promise.resolve({ ok: false, error: `The daemon command line was not found at ${cli}.` });
      return runFixed(updateSpec(projectRoot, configPath(), 'update-apply'));
    },
    installedApps: async () => {
      const cli = cliPathOf(projectRoot);
      if (!existsSync(cli)) return { ok: false, error: `The daemon command line was not found at ${cli}.` };
      const reply = await runFixed(installedAppsSpec(projectRoot, configPath()), 2 * 1024 * 1024);
      if (!reply.ok || !resolveIcon) return reply;
      try {
        const parsed = JSON.parse(reply.value.output) as { apps?: Array<Record<string, unknown>>; error?: string };
        if (Array.isArray(parsed.apps)) {
          const limit = Math.min(parsed.apps.length, 150);
          await Promise.all(parsed.apps.slice(0, limit).map(async (item) => {
            const target = typeof item.iconPath === 'string' ? item.iconPath : (typeof item.exePath === 'string' ? item.exePath : null);
            if (!target) return;
            try {
              const dataUrl = await resolveIcon(target);
              if (dataUrl) item.iconDataUrl = dataUrl;
            } catch { /* fallback icon in UI */ }
          }));
          return { ok: true, value: { output: JSON.stringify(parsed) } };
        }
      } catch { /* return raw output for parser error reporting */ }
      return reply;
    },
    scheduledTask: () => (process.platform === 'win32' ? runFixed(scheduledTaskSpec()) : Promise.resolve({ ok: false, error: 'The Windows task scheduler exists on Windows only.' })),
  };
}
