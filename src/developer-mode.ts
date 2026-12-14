import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import type { Config } from './types.js';
import { gateScript, realOf } from './developer-gate.js';

/**
 * Developer Mode: one central, owner-controlled policy that lets the shell run, without a new approval each time, the development
 * operations the owner pre-authorized, while everything sensitive keeps asking.
 *
 *  - Switched on and off only on the PC: the CLI (`dev-mode on [hours] --workspace <folder>`) or the UI footer, whose "Enable" button asks
 *    the Electron main process to show a folder picker and a native confirmation before it runs that command. The folder must lie inside
 *    the ceiling in config.json (`developerMode.workspaces`, else the write roots); the config is protected state and is never edited.
 *    The switch is a file in the state directory, with the chosen folders and the expiry, read on every decision, so turning it off takes
 *    effect on the next script, with no restart. No tool, script or connection can reach the file.
 *  - Time limited: it expires on its own (default 8 hours, at most 24) and an unreadable or expired file means "off".
 *  - Narrow: it covers only the held reasons listed in DEVELOPER_COVERED_REASONS, only for a session workspace inside the authorized
 *    folders, and only for a script that src/developer-gate.ts accepts. That gate does not read PowerShell: it accepts a short list of known
 *    project commands made of literal words and checks every path against the real file system (links, the agent's own folders, code
 *    written after the mode went on). Credentials, disks, accounts, elevation, network use, encoded or built commands, the registry,
 *    services, security settings, scheduled tasks, software installs and the agent's own state are never covered.
 *  - Every run it allows is recorded in the audit table as `shell:run-developer` and reported to the monitor with via = 'developer'.
 */

export const DEVELOPER_MODE_FILE = 'developer-mode.json';
export const DEFAULT_DEVELOPER_HOURS = 8;
export const MAX_DEVELOPER_HOURS = 24;

/** The reasons src/shell.ts holds a script for that Developer Mode may cover. Fixed in code on purpose: a configuration cannot widen it. */
export const DEVELOPER_COVERED_REASONS: readonly string[] = ['starts another interpreter', 'deletes recursively, by force or by wildcard'];

export interface DeveloperModeStatus {
  /** There is a folder the owner may authorize: the `developerMode.workspaces` of the config, or else its write roots. */
  available: boolean;
  active: boolean;
  enabledAt?: string;
  expiresAt?: string;
  /** The folders in force while it is on; empty while it is off. */
  workspaces: string[];
  /** The ceiling: a folder chosen when switching on must lie inside one of these. */
  roots: string[];
}

interface DeveloperModeFile { enabled: true; enabledAt: string; expiresAt: string; workspaces?: string[] }

const lower = (value: string): string => process.platform === 'win32' ? value.toLowerCase() : value;

function within(path: string, root: string): boolean {
  const rel = relative(lower(root), lower(path));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** The agent's own folders and files: never reachable through Developer Mode, wherever they sit. */
export function protectedRoots(config: Config): string[] {
  const entries = [config.stateDir, config.configPath, ...(config.protectedPaths ?? []),
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'NAS Agent Pro') : undefined,
    process.env.APPDATA ? join(process.env.APPDATA, 'NAS Agent Pro') : undefined];
  return entries.filter((entry): entry is string => Boolean(entry)).map((entry) => resolve(entry));
}

/** A folder worth authorizing: a project, not a drive, a top-level folder, the home folder, or part of the agent's own state. */
function usableWorkspace(path: string, config: Config): boolean {
  const full = resolve(path);
  const { root } = parse(full);
  if (relative(root, full).split(/[\\/]/).filter(Boolean).length < 2) return false;
  if (lower(full) === lower(resolve(homedir()))) return false;
  return !protectedRoots(config).some((guarded) => within(full, guarded));
}

/** The ceiling for what the owner may authorize: `developerMode.workspaces` when the config names them, otherwise the write roots. */
export function developerRoots(config: Config): string[] {
  return (config.developerMode?.workspaces ?? config.writeRoots).map((path) => resolve(path));
}

/** The folders the config itself authorizes (`developerMode.workspaces`): the default when switching on names no folder. Empty without that list. */
export function developerWorkspaces(config: Config): string[] {
  const listed = config.developerMode?.workspaces;
  return listed ? listed.map((path) => resolve(path)).filter((path) => usableWorkspace(path, config)) : [];
}

/** A folder the owner may switch Developer Mode on for: a real folder, a project (not a drive, home or agent state), inside the ceiling. */
export function developerFolderProblem(config: Config, path: string): string | undefined {
  if (!isAbsolute(path)) return 'the folder must be an absolute path';
  const full = resolve(path);
  if (!existsSync(full) || !statSync(full).isDirectory()) return 'the folder does not exist';
  if (!usableWorkspace(full, config)) return 'a drive, a top-level folder, the home folder and the agent\'s own folders cannot be authorized';
  const real = realOf(full);
  if (!developerRoots(config).some((root) => within(real, realOf(root)))) return 'the folder is outside the folders the configuration allows';
  return undefined;
}

/**
 * Eligible project folders inside the configured ceiling (`developerRoots`). Every returned folder already passes
 * `developerFolderProblem` (exists, directory, depth >= 2, not homedir, not protected, realpath inside a root).
 */
export function eligibleDeveloperWorkspaces(config: Config): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (candidate: string): void => {
    const full = resolve(candidate);
    const key = lower(full);
    if (seen.has(key)) return;
    if (developerFolderProblem(config, full) !== undefined) return;
    seen.add(key);
    out.push(full);
  };
  for (const root of developerRoots(config)) {
    add(root);
    try {
      if (!existsSync(root) || !statSync(root).isDirectory()) continue;
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (entry.name.startsWith('.') || entry.name.toLowerCase() === 'node_modules') continue;
        add(join(root, entry.name));
      }
    } catch { /* unreadable root: skip */ }
  }
  return out.sort((a, b) => a.localeCompare(b));
}

function readFile(config: Config): DeveloperModeFile | undefined {
  const path = join(config.stateDir, DEVELOPER_MODE_FILE);
  try {
    if (!existsSync(path)) return undefined;
    const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<DeveloperModeFile>;
    if (value.enabled !== true || typeof value.enabledAt !== 'string' || typeof value.expiresAt !== 'string' || Number.isNaN(Date.parse(value.expiresAt)) || Number.isNaN(Date.parse(value.enabledAt))) return undefined;
    if (value.workspaces !== undefined && (!Array.isArray(value.workspaces) || !value.workspaces.every((entry) => typeof entry === 'string'))) return undefined;
    return value as DeveloperModeFile;
  } catch { return undefined; }
}

export function developerModeStatus(config: Config, now = Date.now()): DeveloperModeStatus {
  const roots = developerRoots(config);
  const file = roots.length > 0 ? readFile(config) : undefined;
  // The folders in force are re-checked against today's ceiling, so a config that was narrowed since narrows the switch too.
  const folders = file ? (file.workspaces ?? developerWorkspaces(config)).filter((path) => developerFolderProblem(config, path) === undefined) : [];
  const active = file !== undefined && folders.length > 0 && Date.parse(file.expiresAt) > now;
  return { available: roots.length > 0, active, ...(active && file ? { enabledAt: file.enabledAt, expiresAt: file.expiresAt } : {}), workspaces: active ? folders : [], roots };
}

/**
 * Switches Developer Mode on (for `hours`, for the folders named or else the config's own list) or off. Local owner action only: the
 * caller is the CLI or the UI's native confirmation, never a connection.
 */
export function setDeveloperMode(config: Config, on: boolean, hours = config.developerMode?.maxHours ?? DEFAULT_DEVELOPER_HOURS, now = Date.now(), folders?: string[]): DeveloperModeStatus {
  const path = join(config.stateDir, DEVELOPER_MODE_FILE);
  if (!on) { rmSync(path, { force: true }); return developerModeStatus(config, now); }
  if (developerRoots(config).length === 0) throw new Error('Developer Mode is not available: the configuration names no folder it may be used in');
  const chosen = (folders && folders.length > 0 ? folders : developerWorkspaces(config)).map((entry) => resolve(entry));
  if (chosen.length === 0) throw new Error('Developer Mode needs a project folder: dev-mode on [hours] --workspace <folder>');
  for (const folder of chosen) { const problem = developerFolderProblem(config, folder); if (problem) throw new Error(`Developer Mode cannot be switched on for ${folder}: ${problem}`); }
  if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_DEVELOPER_HOURS) throw new Error(`Developer Mode lasts 1 to ${MAX_DEVELOPER_HOURS} hours`);
  const file: DeveloperModeFile = { enabled: true, enabledAt: new Date(now).toISOString(), expiresAt: new Date(now + hours * 3_600_000).toISOString(), workspaces: chosen };
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(file), { mode: 0o600 });
  renameSync(temp, path);
  return developerModeStatus(config, now);
}

/**
 * Decides whether Developer Mode lets this held script run now. A function of the config, the switch file, the clock and the file
 * system; called for every script, so a switch turned off is honoured at once.
 */
export function developerModeCovers(config: Config, reasons: readonly string[], workspace: string, script: string, now = Date.now()): boolean {
  if (reasons.length === 0 || !reasons.every((reason) => DEVELOPER_COVERED_REASONS.includes(reason))) return false;
  const status = developerModeStatus(config, now);
  if (!status.active || status.enabledAt === undefined) return false;
  const folder = realOf(workspace);
  if (!status.workspaces.some((root) => within(folder, realOf(root)))) return false;
  return gateScript(script, { workspace: folder, protectedPaths: protectedRoots(config), enabledAtMs: Date.parse(status.enabledAt) }).ok;
}
