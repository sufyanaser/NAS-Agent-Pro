import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import type { Config } from './types.js';
import { gateScript, realOf } from './developer-gate.js';

/**
 * Developer Mode: one central, owner-controlled policy that lets the shell run, without a new approval each time, the development
 * operations the owner pre-authorized, while everything sensitive keeps asking.
 *
 *  - Available only when the owner's config.json has a `developerMode` section; the config is protected state, no connection can edit it.
 *  - Switched on and off only on the PC (CLI `dev-mode`, the UI footer). The switch is a file in the state directory that is read on every
 *    decision, so turning it off takes effect on the next script, with no restart. No tool, script or connection can reach the file.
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
  /** The config has a `developerMode` section with at least one usable authorized folder. */
  available: boolean;
  active: boolean;
  enabledAt?: string;
  expiresAt?: string;
  workspaces: string[];
}

interface DeveloperModeFile { enabled: true; enabledAt: string; expiresAt: string }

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

/** The folders the owner authorized: `developerMode.workspaces`, or the write roots when the section names none. Empty when the section is absent. */
export function developerWorkspaces(config: Config): string[] {
  if (!config.developerMode) return [];
  return (config.developerMode.workspaces ?? config.writeRoots).map((path) => resolve(path)).filter((path) => usableWorkspace(path, config));
}

function readFile(config: Config): DeveloperModeFile | undefined {
  const path = join(config.stateDir, DEVELOPER_MODE_FILE);
  try {
    if (!existsSync(path)) return undefined;
    const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<DeveloperModeFile>;
    if (value.enabled !== true || typeof value.enabledAt !== 'string' || typeof value.expiresAt !== 'string' || Number.isNaN(Date.parse(value.expiresAt)) || Number.isNaN(Date.parse(value.enabledAt))) return undefined;
    return value as DeveloperModeFile;
  } catch { return undefined; }
}

export function developerModeStatus(config: Config, now = Date.now()): DeveloperModeStatus {
  const workspaces = developerWorkspaces(config);
  const available = workspaces.length > 0;
  const file = available ? readFile(config) : undefined;
  const active = file !== undefined && Date.parse(file.expiresAt) > now;
  return { available, active, ...(active && file ? { enabledAt: file.enabledAt, expiresAt: file.expiresAt } : {}), workspaces };
}

/** Switches Developer Mode on (for `hours`) or off. Local owner action only: the caller is the CLI or the UI, never a connection. */
export function setDeveloperMode(config: Config, on: boolean, hours = config.developerMode?.maxHours ?? DEFAULT_DEVELOPER_HOURS, now = Date.now()): DeveloperModeStatus {
  const path = join(config.stateDir, DEVELOPER_MODE_FILE);
  if (!on) { rmSync(path, { force: true }); return developerModeStatus(config, now); }
  if (developerWorkspaces(config).length === 0) throw new Error('Developer Mode is not available: add a "developerMode" section with a project folder to config.json first');
  if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_DEVELOPER_HOURS) throw new Error(`Developer Mode lasts 1 to ${MAX_DEVELOPER_HOURS} hours`);
  const file: DeveloperModeFile = { enabled: true, enabledAt: new Date(now).toISOString(), expiresAt: new Date(now + hours * 3_600_000).toISOString() };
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
