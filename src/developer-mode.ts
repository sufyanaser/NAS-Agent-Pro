import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { Config } from './types.js';

/**
 * Developer Mode: one central, owner-controlled policy that lets the shell run, without a new approval each time, the development
 * operations the owner pre-authorized, while everything sensitive keeps asking.
 *
 *  - Available only when the owner's config.json has a `developerMode` section; the config is protected state, no connection can edit it.
 *  - Switched on and off only on the PC (CLI `dev-mode`, the UI footer). The switch is a file in the state directory that is read on every
 *    decision, so turning it off takes effect on the next script, with no restart. No tool, script or connection can reach the file.
 *  - Time limited: it expires on its own (default 8 hours, at most 24) and an unreadable or expired file means "off".
 *  - Narrow: it covers only the held reasons listed in DEVELOPER_COVERED_REASONS, and only for a session workspace inside the authorized
 *    folders. Credentials, disks, accounts, elevation, network use, encoded or built commands, the registry, services, security settings,
 *    scheduled tasks, software installs and the agent's own state are never covered, and a script that reaches for the agent stays refused.
 *  - Every run it allows is recorded in the audit table as `shell:run-developer` and reported to the monitor with via = 'developer'.
 */

export const DEVELOPER_MODE_FILE = 'developer-mode.json';
export const DEFAULT_DEVELOPER_HOURS = 8;
export const MAX_DEVELOPER_HOURS = 24;

/** The reasons src/shell.ts holds a script for that Developer Mode may cover. Fixed in code on purpose: a configuration cannot widen it. */
export const DEVELOPER_COVERED_REASONS: readonly string[] = ['starts another interpreter', 'deletes recursively, by force or by wildcard'];
const DELETE_REASON = 'deletes recursively, by force or by wildcard';

export interface DeveloperModeStatus {
  /** The config has a `developerMode` section with at least one authorized folder. */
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
  return rel === '' || (rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../') && !isAbsolute(rel));
}

/** The folders the owner authorized: `developerMode.workspaces`, or the write roots when the section names none. Empty when the section is absent. */
export function developerWorkspaces(config: Config): string[] {
  if (!config.developerMode) return [];
  return (config.developerMode.workspaces ?? config.writeRoots).map((path) => resolve(path));
}

function readFile(config: Config): DeveloperModeFile | undefined {
  const path = join(config.stateDir, DEVELOPER_MODE_FILE);
  try {
    if (!existsSync(path)) return undefined;
    const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<DeveloperModeFile>;
    if (value.enabled !== true || typeof value.enabledAt !== 'string' || typeof value.expiresAt !== 'string' || Number.isNaN(Date.parse(value.expiresAt))) return undefined;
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
  if (developerWorkspaces(config).length === 0) throw new Error('Developer Mode is not available: add a "developerMode" section to config.json first');
  if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_DEVELOPER_HOURS) throw new Error(`Developer Mode lasts 1 to ${MAX_DEVELOPER_HOURS} hours`);
  const file: DeveloperModeFile = { enabled: true, enabledAt: new Date(now).toISOString(), expiresAt: new Date(now + hours * 3_600_000).toISOString() };
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(file), { mode: 0o600 });
  renameSync(temp, path);
  return developerModeStatus(config, now);
}

/** Splits the arguments of one deletion command into its targets, dropping option switches (-Recurse, /s). Quotes are removed. */
function targetsOf(args: string): string[] {
  const tokens = args.match(/"[^"]*"|'[^']*'|[^\s]+/g) ?? [];
  return tokens.map((token) => token.replace(/^["']|["']$/g, '')).filter((token) => token.length > 0 && !/^[-/][A-Za-z]+$/.test(token) && !/^-[A-Za-z]+:?\$?\w*$/.test(token));
}

/**
 * True when every deletion in the script names a plain path inside the workspace. Anything built at run time, outside the workspace, above
 * it, at its root or inside .git is not covered, and neither is a deletion that takes its targets from a pipeline.
 */
export function deletionsStayInside(script: string, workspace: string): boolean {
  const root = resolve(workspace);
  let found = false;
  for (const match of script.matchAll(/\b(?:remove-item|rm|del|erase|rd|rmdir|ri)\b([^\n;|&]*)/gi)) {
    const targets = targetsOf(match[1] ?? '');
    if (targets.length === 0) return false;
    found = true;
    for (const target of targets) {
      if (/[$`%~()]|\.\.|^\\\\|^[A-Za-z]:$|^[A-Za-z]:[\\/]?$/.test(target) || /^-/.test(target)) return false;
      if (/^\*+(?:\.\*)?$/.test(target)) return false;
      const stripped = target.replace(/[\\/]\*+(?:\.\*)?$/, '');
      const full = resolve(root, stripped);
      if (!within(full, root) || lower(full) === lower(root)) return false;
      const first = relative(root, full).split(/[\\/]/)[0] ?? '';
      if (lower(first) === '.git') return false;
    }
  }
  return found;
}

/**
 * Decides whether Developer Mode lets this held script run now. Pure function of the config, the switch file and the clock; called for every
 * script, so a switch turned off is honoured at once.
 */
export function developerModeCovers(config: Config, reasons: readonly string[], workspace: string, script: string, now = Date.now()): boolean {
  if (reasons.length === 0 || !reasons.every((reason) => DEVELOPER_COVERED_REASONS.includes(reason))) return false;
  const status = developerModeStatus(config, now);
  if (!status.active) return false;
  const folder = resolve(workspace);
  if (!status.workspaces.some((root) => within(folder, root))) return false;
  return !reasons.includes(DELETE_REASON) || deletionsStayInside(script, folder);
}
