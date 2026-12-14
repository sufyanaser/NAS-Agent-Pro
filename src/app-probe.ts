import { execFile } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { APP_NAME, NOT_REQUESTABLE } from './app-grants.js';
import { BUILT_IN_DENIED } from './desktop-guard.js';

/**
 * Read-only facts about this PC for the integration registry: installed programs (the uninstall registry keys of the machine and the
 * user, App Paths registrations, packaged apps), running processes, and whether files exist. Nothing is started except one hidden
 * Windows PowerShell that reads the registry and the process list and exits; nothing is written.
 */

export interface InstalledEntry { name: string; version?: string; location?: string; icon?: string }
export interface ProcessEntry { name: string; path?: string }

export interface SystemSnapshot {
  /** Uninstall registry entries (HKLM, HKLM WOW6432Node, HKCU) with a display name. */
  uninstall: InstalledEntry[];
  /** Packaged (MSIX/AppX) apps of the signed-in user. */
  appx: InstalledEntry[];
  processes: ProcessEntry[];
  /** App Paths registrations for the asked executable names, lower case name to path. */
  appPaths: Record<string, string>;
  /** Set when the snapshot could not be taken (not Windows, PowerShell failed); every list is then empty. */
  error?: string;
}

export interface SystemProbe {
  snapshot(exeNames: string[]): Promise<SystemSnapshot>;
  isFile(path: string): boolean;
  /** Names in a directory; empty when it does not exist or cannot be read. */
  list(dir: string): string[];
  env(name: string): string | undefined;
}

const SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$exes = @(($env:NAS_PROBE_EXES -split ';') | Where-Object { $_ })
$keys = @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*')
$uninstall = @(foreach ($k in $keys) { Get-ItemProperty -Path $k | Where-Object { $_.DisplayName } | ForEach-Object { [pscustomobject]@{ name = [string]$_.DisplayName; version = [string]$_.DisplayVersion; location = [string]$_.InstallLocation; icon = [string]$_.DisplayIcon } } })
$appPaths = @{}
foreach ($exe in $exes) { foreach ($root in @('HKCU:', 'HKLM:')) { $p = Get-ItemProperty -Path ($root + '\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\' + $exe); if ($p -and $p.'(default)') { $appPaths[$exe.ToLower()] = [string]$p.'(default)'; break } } }
$appx = @(Get-AppxPackage | ForEach-Object { [pscustomobject]@{ name = [string]$_.Name; version = [string]$_.Version; location = [string]$_.InstallLocation } })
$processes = @(Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ name = [string]$_.Name; path = [string]$_.ExecutablePath } })
[pscustomobject]@{ uninstall = $uninstall; appPaths = $appPaths; appx = $appx; processes = $processes } | ConvertTo-Json -Depth 4 -Compress
`;

const list = <T>(value: unknown): T[] => (Array.isArray(value) ? value as T[] : value && typeof value === 'object' ? [value as T] : []);
const clean = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
const entry = (raw: Record<string, unknown>): InstalledEntry => ({ name: clean(raw.name) ?? '', version: clean(raw.version), location: clean(raw.location), icon: clean(raw.icon) });

/** Turns the PowerShell JSON into a snapshot; exported for tests. Missing or odd fields are dropped, never guessed. */
export function parseSnapshot(text: string): SystemSnapshot {
  const raw = JSON.parse(text) as Record<string, unknown>;
  const appPaths: Record<string, string> = {};
  for (const [name, path] of Object.entries((raw.appPaths ?? {}) as Record<string, unknown>)) {
    const value = clean(path)?.replace(/^"(.*)"$/, '$1');
    if (value) appPaths[name.toLowerCase()] = value;
  }
  return {
    uninstall: list<Record<string, unknown>>(raw.uninstall).map(entry).filter((item) => item.name),
    appx: list<Record<string, unknown>>(raw.appx).map(entry).filter((item) => item.name),
    processes: list<Record<string, unknown>>(raw.processes).map((item) => ({ name: clean(item.name) ?? '', path: clean(item.path) })).filter((item) => item.name),
    appPaths,
  };
}

const EMPTY = (error: string): SystemSnapshot => ({ uninstall: [], appx: [], processes: [], appPaths: {}, error });

export const windowsProbe: SystemProbe = {
  snapshot(exeNames) {
    if (process.platform !== 'win32') return Promise.resolve(EMPTY('Detection needs Windows'));
    const powershell = join(process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64');
    return new Promise((resolve) => {
      execFile(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { windowsHide: true, timeout: 45_000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, NAS_PROBE_EXES: exeNames.join(';') } },
        (error, stdout) => {
          if (error) { resolve(EMPTY(`Detection failed: ${error.message.slice(0, 200)}`)); return; }
          try { resolve(parseSnapshot(stdout.trim() || '{}')); } catch (parse) { resolve(EMPTY(`Detection output was not readable: ${(parse as Error).message.slice(0, 200)}`)); }
        });
    });
  },
  isFile(path) { try { return existsSync(path) && statSync(path).isFile(); } catch { return false; } },
  list(dir) { try { return readdirSync(dir); } catch { return []; } },
  env(name) { return process.env[name]; },
};

export interface DiscoveredApp {
  exe: string;
  displayName: string;
  version?: string;
  exePath?: string;
  iconPath?: string;
  running: boolean;
  denied: boolean;
  notRequestable: boolean;
}

export interface InstalledAppsSnapshot {
  apps: DiscoveredApp[];
  error?: string;
}

const SKIP_EXE = /^(?:unins\d*|uninstall.*|setup.*|update.*|updater|squirrel|elevat.*|crash.*|helper.*|vc_redist.*|msiexec)\.exe$/i;

function stripIconPath(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/^"([^"]+)"/, '$1').replace(/,-?\d+$/, '').trim();
  return cleaned || undefined;
}

function resolveExeFromEntry(item: InstalledEntry, probe: SystemProbe): { exe?: string; exePath?: string; iconPath?: string } {
  const iconPath = stripIconPath(item.icon);
  if (iconPath && /\.exe$/i.test(iconPath)) {
    const exe = basename(iconPath);
    if (APP_NAME.test(exe) && !SKIP_EXE.test(exe)) {
      return { exe: exe.toLowerCase(), exePath: iconPath, iconPath };
    }
  }
  if (item.location) {
    const files = probe.list(item.location).filter((f) => /\.exe$/i.test(f) && APP_NAME.test(f) && !SKIP_EXE.test(f));
    if (files.length > 0) {
      const slug = item.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      const best = files.find((f) => slug.includes(f.toLowerCase().replace(/\.exe$/, '').replace(/[^a-z0-9]/g, ''))) ?? files[0]!;
      const exePath = join(item.location, best);
      return { exe: best.toLowerCase(), exePath, iconPath: iconPath ?? exePath };
    }
  }
  return { iconPath };
}

/**
 * Reuses `SystemProbe.snapshot` to build a deduplicated, sorted list of installed Windows applications
 * with resolved executable names, icon paths, running status, and built-in security restrictions.
 */
export async function discoverInstalledApps(probe: SystemProbe = windowsProbe, extraDenied: readonly string[] = []): Promise<InstalledAppsSnapshot> {
  const snap = await probe.snapshot([]);
  if (snap.error) return { apps: [], error: snap.error };
  const deniedSet = new Set([...BUILT_IN_DENIED, ...extraDenied].map((x) => x.toLowerCase()));
  const notReqSet = new Set(NOT_REQUESTABLE.map((x) => x.toLowerCase()));
  const runningMap = new Map<string, string | undefined>();
  for (const proc of snap.processes) {
    const exe = proc.name.toLowerCase();
    if (!APP_NAME.test(exe)) continue;
    if (!runningMap.has(exe) || (!runningMap.get(exe) && proc.path)) runningMap.set(exe, proc.path);
  }
  const byExe = new Map<string, DiscoveredApp>();
  for (const item of snap.uninstall) {
    const resolved = resolveExeFromEntry(item, probe);
    if (!resolved.exe) continue;
    const exe = resolved.exe;
    const existing = byExe.get(exe);
    const exePath = resolved.exePath ?? runningMap.get(exe);
    const iconPath = resolved.iconPath ?? exePath;
    if (!existing || (!existing.exePath && exePath)) {
      byExe.set(exe, {
        exe,
        displayName: item.name,
        ...(item.version ? { version: item.version } : {}),
        ...(exePath ? { exePath } : {}),
        ...(iconPath ? { iconPath } : {}),
        running: runningMap.has(exe),
        denied: deniedSet.has(exe),
        notRequestable: notReqSet.has(exe),
      });
    }
  }
  for (const [exe, path] of runningMap.entries()) {
    if (byExe.has(exe) || SKIP_EXE.test(exe) || !path) continue;
    // Include running desktop executables with a known path that were not in Uninstall keys (e.g. portable or Store apps).
    if (/\\windows\\system32\\|\\windows\\syswow64\\/i.test(path) && exe !== 'notepad.exe' && exe !== 'mspaint.exe' && exe !== 'calc.exe') continue;
    const base = exe.replace(/\.exe$/i, '');
    const displayName = base.charAt(0).toUpperCase() + base.slice(1);
    byExe.set(exe, {
      exe,
      displayName,
      exePath: path,
      iconPath: path,
      running: true,
      denied: deniedSet.has(exe),
      notRequestable: notReqSet.has(exe),
    });
  }
  const apps = [...byExe.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
  return { apps };
}
