import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import type { PermissionsInfo } from './types.js';
import { parseConfig } from './config.js';

/**
 * Permissions & Access: the owner's approved permission policy, kept apart from config.json and from Developer Mode.
 *
 *  - The policy is the "permission surface" of the configuration and nothing else: which folders are readable and writable, which
 *    interactive tools are on (shell, git, files, browser, desktop control, bridge, memory), which task kinds the relay may run, the
 *    named commands, the desktop applications and their tiers. It never holds a secret, the relay address, the state folder, the
 *    protected paths, the MCP servers or the engines (see POLICY_KEYS): those stay in config.json and are not reachable from here.
 *  - It is staged as a proposal (permissions.proposed.json) and becomes the approved policy (permissions.json) only through
 *    approveProposal, which the owner reaches on the PC alone: the CLI or the window's native confirmation (ui/electron/permissions.ts).
 *    The approval is bound to the digest of what the owner saw, so a proposal that changed in between is refused.
 *  - The approved file is merged over config.json in memory at load time (applyApproved); config.json is never edited. A file that was
 *    changed after approval, or cannot be read, is ignored: the base configuration applies and the reason is reported (fail closed).
 *  - Folders that are broad (a drive, a top-level folder, the home folder, or a folder that holds the agent's own state) are refused
 *    unless the owner acknowledges each one by name. Folders inside the agent's own state are always refused.
 */

export const PERMISSIONS_FILE = 'permissions.json';
export const PROPOSAL_FILE = 'permissions.proposed.json';
export const PERMISSIONS_HISTORY_DIR = 'permissions.history';

export const TOOL_NAMES = ['sessions', 'memory', 'git', 'browser', 'computer', 'bridge', 'shell'] as const;
export type ToolName = (typeof TOOL_NAMES)[number];
export const ROOT_SCOPES = ['both', 'local', 'remote'] as const;
export type RootScope = (typeof ROOT_SCOPES)[number];

/** The top-level keys of config.json that are part of the permission surface. */
const TOP_KEYS = ['readRoots', 'writeRoots', 'shell', 'commands', 'computerUse', 'bridge'] as const;
const REMOTE_KEYS = ['readRoots', 'writeRoots', 'allowedKinds', 'interactive'] as const;
/** Every key a policy may have. Anything else is refused. */
export const POLICY_KEYS: readonly string[] = ['version', ...TOP_KEYS, 'remote', 'acknowledgedBroad'];

type Json = Record<string, unknown>;
import { APP_NAME, NOT_REQUESTABLE } from './app-grants.js';
import { AGENT_OWN_APPS, BUILT_IN_DENIED } from './desktop-guard.js';

export interface PermissionPolicy {
  version: 1;
  readRoots?: string[];
  writeRoots?: string[];
  shell?: { enabled?: boolean; timeoutMs?: number; approvalMode?: 'ask' | 'smart' | 'project' };
  commands?: Json;
  computerUse?: Json;
  bridge?: Json;
  remote?: { readRoots?: string[]; writeRoots?: string[]; allowedKinds?: string[]; interactive?: Json };
  /** Broad folders the owner named and accepted. */
  acknowledgedBroad?: string[];
}

export interface PolicyContext { stateDir: string; configPath: string; protectedPaths?: string[]; /** The raw config.json: lets the check run the real configuration parser over the merged result. */ base?: unknown }

const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));
const norm = (path: string): string => (isAbsolute(path) ? resolve(path) : path);
const low = (value: string): string => (process.platform === 'win32' ? value.toLowerCase() : value);
const sameFolder = (a: string, b: string): boolean => low(resolve(a)) === low(resolve(b));

function within(path: string, root: string): boolean {
  const rel = relative(low(resolve(root)), low(resolve(path)));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []);

// ---- the policy as data ------------------------------------------------------------------------------------------------------------------

/** The permission surface of a raw configuration. Nothing outside it, so nothing secret. */
export function extractPolicy(raw: unknown): PermissionPolicy {
  const value: Json = isObject(raw) ? raw : {};
  const policy: PermissionPolicy = { version: 1 };
  if (Array.isArray(value.readRoots)) policy.readRoots = strings(value.readRoots).map(norm);
  if (Array.isArray(value.writeRoots)) policy.writeRoots = strings(value.writeRoots).map(norm);
  if (isObject(value.shell)) policy.shell = clone(value.shell) as PermissionPolicy['shell'];
  if (isObject(value.commands)) policy.commands = clone(value.commands);
  if (isObject(value.computerUse)) policy.computerUse = clone(value.computerUse);
  if (isObject(value.bridge)) policy.bridge = clone(value.bridge);
  if (isObject(value.remote)) {
    const remote: NonNullable<PermissionPolicy['remote']> = {};
    if (Array.isArray(value.remote.readRoots)) remote.readRoots = strings(value.remote.readRoots).map(norm);
    if (Array.isArray(value.remote.writeRoots)) remote.writeRoots = strings(value.remote.writeRoots).map(norm);
    if (Array.isArray(value.remote.allowedKinds)) remote.allowedKinds = strings(value.remote.allowedKinds);
    if (isObject(value.remote.interactive)) remote.interactive = clone(value.remote.interactive);
    policy.remote = remote;
  }
  return policy;
}

/** A raw configuration with the policy's permission surface in place of its own. The relay address, the key and every other setting stay. */
export function applyPolicy(raw: unknown, policy: PermissionPolicy): unknown {
  const out: Json = clone(isObject(raw) ? raw : {});
  for (const key of TOP_KEYS) {
    if (policy[key] !== undefined) out[key] = clone(policy[key]); else delete out[key];
  }
  const baseRemote: Json = isObject(out.remote) ? out.remote : {};
  if (policy.remote !== undefined || isObject(out.remote)) {
    const remote: Json = { ...baseRemote };
    for (const key of REMOTE_KEYS) {
      const value = policy.remote?.[key];
      if (value !== undefined) remote[key] = clone(value); else delete remote[key];
    }
    out.remote = remote;
  }
  return out;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
export const policyDigest = (policy: PermissionPolicy): string => createHash('sha256').update(stable(policy)).digest('hex');

// ---- editing (pure) ----------------------------------------------------------------------------------------------------------------------

export type PolicyEdit =
  | { op: 'app'; name: string; tier: 'observe' | 'interact' | 'remove' }
  | { op: 'tool'; name: ToolName; on: boolean }
  | { op: 'root'; kind: 'read' | 'write'; add: boolean; folder: string; scope?: RootScope }
  | { op: 'ack-broad'; folder: string };

function updateRoots(list: string[] | undefined, folder: string, add: boolean): string[] {
  const rest = (list ?? []).filter((entry) => !(isAbsolute(entry) && sameFolder(entry, folder)));
  return add ? [...rest, folder] : rest;
}

function pruneOrphanWrites(writes: string[] | undefined, reads: string[] | undefined): string[] {
  const allowedReads = (reads ?? []).filter((entry) => isAbsolute(entry));
  return (writes ?? []).filter((entry) => isAbsolute(entry) && allowedReads.some((read) => within(entry, read)));
}

function allPolicyRoots(policy: PermissionPolicy): string[] {
  return [
    ...strings(policy.readRoots),
    ...strings(policy.writeRoots),
    ...strings(policy.remote?.readRoots),
    ...strings(policy.remote?.writeRoots),
  ].filter((entry) => isAbsolute(entry));
}

export interface EditPolicyOptions {
  /** True only for explicit local owner one-click app changes from trusted local UI/CLI. */
  allowLocalUpgrade?: boolean;
}

/** One change to a copy of the policy. The window and the CLI build every proposal from these edits, never from free text. */
export function editPolicy(policy: PermissionPolicy, edit: PolicyEdit, options: EditPolicyOptions = {}): PermissionPolicy {
  const next = clone(policy);
  if (edit.op === 'app') {
    const app = edit.name.toLowerCase();
    if (!next.computerUse && edit.tier !== 'remove') {
      next.computerUse = { enabled: true, allowedApps: [], manage: false, allowElevated: false };
    } else if (next.computerUse && !next.computerUse.enabled && options.allowLocalUpgrade && edit.tier !== 'remove') {
      next.computerUse.enabled = true;
    }
    const local = next.computerUse;
    if (!local?.enabled || !APP_NAME.test(app)) throw new Error('Enable desktop control locally and supply an executable name.');
    const remove = edit.tier === 'remove';
    const denied = [...BUILT_IN_DENIED, ...AGENT_OWN_APPS, ...NOT_REQUESTABLE, ...strings(local.deniedApps)];
    if (!remove && (denied.some(x => x.toLowerCase() === app) || !['observe', 'interact'].includes(edit.tier))) throw new Error('Application or tier is not permitted.');
    const others = (map: unknown): Json => Object.fromEntries(Object.entries(isObject(map) ? map : {}).filter(([key]) => key.toLowerCase() !== app));
    const apps = strings(local.allowedApps);
    const remaining = apps.filter(x => x.toLowerCase() !== app);
    const interactive = ((next.remote ??= {}).interactive ??= {});
    const desktop = others(interactive.desktop);
    if (remove) {
      local.allowedApps = remaining;
      for (const key of ['apps', 'launchPaths']) if (local[key]) local[key] = others(local[key]);
    } else {
      if (apps.length === remaining.length) {
        local.allowedApps = [...apps, app];
        local.apps = { ...others(local.apps), [app]: edit.tier };
      } else if (options.allowLocalUpgrade) {
        local.apps = { ...others(local.apps), [app]: edit.tier };
      } else if (edit.tier === 'interact' && isObject(local.apps) && Object.entries(local.apps).some(([k,v]) => k.toLowerCase() === app && v === 'observe')) {
        throw new Error('The local application is limited to observation.');
      }
      desktop[app] = edit.tier;
      if (options.allowLocalUpgrade) interactive.computer = true;
    }
    interactive.desktop = desktop;
    return next;
  }
  if (edit.op === 'tool') {
    if (!(TOOL_NAMES as readonly string[]).includes(edit.name)) throw new Error(`unknown tool ${String(edit.name)}`);
    next.remote = next.remote ?? {};
    const interactive: Json = { ...(next.remote.interactive ?? {}) };
    interactive[edit.name] = edit.on;
    next.remote.interactive = interactive;
    if (edit.name === 'shell') next.shell = { timeoutMs: 120_000, ...(next.shell ?? {}), enabled: edit.on };
    if (edit.name === 'bridge' && next.bridge) next.bridge = { ...next.bridge, enabled: edit.on };
    if (edit.name === 'browser') {
      const currentKinds = next.remote.allowedKinds !== undefined ? strings(next.remote.allowedKinds) : ['verify_file', 'copy_file'];
      const withoutBrowser = currentKinds.filter((kind) => kind !== 'browser_task');
      next.remote.allowedKinds = edit.on ? [...withoutBrowser, 'browser_task'] : withoutBrowser;
    }
    return next;
  }
  if (!isAbsolute(edit.folder)) throw new Error('the folder must be an absolute path');
  const folder = resolve(edit.folder);
  if (edit.op === 'ack-broad') {
    next.acknowledgedBroad = updateRoots(next.acknowledgedBroad, folder, true);
    return next;
  }
  const scope: RootScope = edit.scope ?? 'both';
  if (!(ROOT_SCOPES as readonly string[]).includes(scope)) throw new Error(`unknown scope ${String(scope)}`);
  const touchLocal = scope === 'both' || scope === 'local';
  const touchRemote = scope === 'both' || scope === 'remote';
  if (edit.add) {
    if (edit.kind === 'read') {
      if (touchLocal) next.readRoots = updateRoots(next.readRoots, folder, true);
      if (touchRemote) {
        next.remote = next.remote ?? {};
        next.remote.readRoots = updateRoots(next.remote.readRoots, folder, true);
      }
    } else {
      // Write implies read in the same scope so adding a write folder never deadlocks with "write root must lie inside a read root".
      if (touchLocal) {
        next.writeRoots = updateRoots(next.writeRoots, folder, true);
        next.readRoots = updateRoots(next.readRoots, folder, true);
      }
      if (touchRemote) {
        next.remote = next.remote ?? {};
        next.remote.writeRoots = updateRoots(next.remote.writeRoots, folder, true);
        next.remote.readRoots = updateRoots(next.remote.readRoots, folder, true);
      }
    }
  } else {
    if (edit.kind === 'write') {
      if (touchLocal) next.writeRoots = updateRoots(next.writeRoots, folder, false);
      if (touchRemote && next.remote) next.remote.writeRoots = updateRoots(next.remote.writeRoots, folder, false);
    } else {
      // Removing a read root also prunes any write root in the same scope that is no longer covered by a remaining read root.
      if (touchLocal) {
        next.readRoots = updateRoots(next.readRoots, folder, false);
        next.writeRoots = pruneOrphanWrites(next.writeRoots, next.readRoots);
      }
      if (touchRemote && next.remote) {
        next.remote.readRoots = updateRoots(next.remote.readRoots, folder, false);
        next.remote.writeRoots = pruneOrphanWrites(next.remote.writeRoots, next.remote.readRoots);
      }
    }
    const remaining = allPolicyRoots(next);
    if (next.acknowledgedBroad) {
      next.acknowledgedBroad = next.acknowledgedBroad.filter((entry) => isAbsolute(entry) && remaining.some((root) => sameFolder(root, entry)));
      if (next.acknowledgedBroad.length === 0) delete next.acknowledgedBroad;
    }
  }
  return next;
}

// ---- checking ----------------------------------------------------------------------------------------------------------------------------

/** The agent's own folders and files: no permission may ever reach into them. */
export function protectedFolders(ctx: PolicyContext): string[] {
  const entries = [ctx.stateDir, ctx.configPath, ...(ctx.protectedPaths ?? []),
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'NAS Agent Pro') : undefined,
    process.env.APPDATA ? join(process.env.APPDATA, 'NAS Agent Pro') : undefined];
  return entries.filter((entry): entry is string => Boolean(entry)).map((entry) => resolve(entry));
}

function isBroad(folder: string, guarded: string[]): boolean {
  const full = resolve(folder);
  const depth = relative(parse(full).root, full).split(/[\\/]/).filter(Boolean).length;
  return depth < 2 || sameFolder(full, homedir()) || guarded.some((entry) => within(entry, full));
}

export interface PolicyProblems { errors: string[]; broad: string[] }

export function policyProblems(policy: PermissionPolicy, ctx: PolicyContext): PolicyProblems {
  const errors: string[] = [];
  if (!isObject(policy) || (policy as Json).version !== 1) return { errors: ['the policy is not version 1'], broad: [] };
  for (const key of Object.keys(policy)) if (!POLICY_KEYS.includes(key)) errors.push(`${key} is not part of the permission policy`);
  if (isObject(policy.remote)) for (const key of Object.keys(policy.remote)) if (!(REMOTE_KEYS as readonly string[]).includes(key)) errors.push(`remote.${key} is not part of the permission policy`);
  const guarded = protectedFolders(ctx);
  const acknowledged = strings(policy.acknowledgedBroad).filter((entry) => isAbsolute(entry));
  const lists: Array<[string, string[]]> = [['readRoots', strings(policy.readRoots)], ['writeRoots', strings(policy.writeRoots)],
    ['remote.readRoots', strings(policy.remote?.readRoots)], ['remote.writeRoots', strings(policy.remote?.writeRoots)]];
  const broad: string[] = [];
  for (const [name, roots] of lists) {
    for (const root of roots) {
      if (!isAbsolute(root)) { errors.push(`${name}: ${root} is not an absolute path`); continue; }
      if (guarded.some((entry) => within(root, entry))) { errors.push(`${name}: ${root} is inside the agent's own state (protected)`); continue; }
      if (isBroad(root, guarded)) {
        if (!broad.some((entry) => sameFolder(entry, root))) broad.push(resolve(root));
        if (!acknowledged.some((entry) => sameFolder(entry, root))) errors.push(`${name}: ${root} is a broad folder (a drive, a top-level folder, the home folder or a folder that holds the agent's state); acknowledge it by name or choose a project folder`);
      }
    }
  }
  const covered = (writes: string[], reads: string[], label: string): void => {
    for (const write of writes) if (isAbsolute(write) && !reads.some((read) => isAbsolute(read) && within(write, read))) errors.push(`${label}: write root ${write} must lie inside a read root`);
  };
  covered(strings(policy.writeRoots), strings(policy.readRoots), 'writeRoots');
  covered(strings(policy.remote?.writeRoots), strings(policy.remote?.readRoots), 'remote.writeRoots');
  if (errors.length === 0 && ctx.base !== undefined) {
    try { parseConfig(applyPolicy(ctx.base, policy), ctx.configPath); }
    catch (error) { errors.push(`the configuration would not load: ${error instanceof Error ? error.message : String(error)}`); }
  } else if (errors.length > 0 && ctx.base !== undefined && !errors.some((entry) => /broad|protected|not part|absolute|write root/.test(entry))) {
    // Nothing else flagged it: let the real parser say what is wrong.
    try { parseConfig(applyPolicy(ctx.base, policy), ctx.configPath); } catch (error) { errors.push(`the configuration would not load: ${error instanceof Error ? error.message : String(error)}`); }
  }
  if (ctx.base !== undefined && isObject(policy.shell) && typeof policy.shell.enabled !== 'boolean' && !errors.length) errors.push('shell.enabled must be true or false');
  return { errors, broad };
}

// ---- a readable summary and the difference between two policies --------------------------------------------------------------------------

export interface PolicySummary {
  tools: Record<ToolName, boolean>;
  shellApprovalMode?: 'ask' | 'smart' | 'project';
  readRoots: string[];
  writeRoots: string[];
  localReadRoots: string[];
  localWriteRoots: string[];
  remoteReadRoots: string[];
  remoteWriteRoots: string[];
  remoteEnabled: boolean;
  allowedKinds: string[];
  commands: string[];
  desktopApps: string[];
  desktopLocalConfigured: boolean;
  desktopTiers: Record<string, string>;
}

const union = (...lists: string[][]): string[] => {
  const out: string[] = [];
  for (const list of lists) for (const entry of list) if (!out.some((seen) => low(seen) === low(entry))) out.push(entry);
  return out;
};

export function summarizePolicy(policy: PermissionPolicy): PolicySummary {
  const interactive: Json = policy.remote?.interactive ?? {};
  const tools = {} as Record<ToolName, boolean>;
  for (const name of TOOL_NAMES) tools[name] = interactive[name] === true;
  if (policy.shell?.enabled !== true) tools.shell = false;
  const localReadRoots = union(strings(policy.readRoots));
  const localWriteRoots = union(strings(policy.writeRoots));
  const remoteReadRoots = union(strings(policy.remote?.readRoots));
  const remoteWriteRoots = union(strings(policy.remote?.writeRoots));
  return {
    tools,
    ...(policy.shell?.approvalMode ? { shellApprovalMode: policy.shell.approvalMode } : {}),
    readRoots: union(localReadRoots, remoteReadRoots),
    writeRoots: union(localWriteRoots, remoteWriteRoots),
    localReadRoots,
    localWriteRoots,
    remoteReadRoots,
    remoteWriteRoots,
    remoteEnabled: policy.remote !== undefined,
    allowedKinds: strings(policy.remote?.allowedKinds),
    commands: policy.commands ? Object.keys(policy.commands).sort() : [],
    desktopApps: strings(policy.computerUse?.allowedApps).sort(),
    desktopLocalConfigured: policy.computerUse?.enabled === true && strings(policy.computerUse?.allowedApps).length > 0,
    desktopTiers: isObject(interactive.desktop) ? Object.fromEntries(Object.entries(interactive.desktop).map(([app, tier]) => [app, String(tier)])) : {},
  };
}

export function diffPolicy(from: PermissionPolicy, to: PermissionPolicy): string[] {
  const a = summarizePolicy(from); const b = summarizePolicy(to);
  const lines: string[] = [];
  const fromMode = a.shellApprovalMode ?? 'project'; const toMode = b.shellApprovalMode ?? 'project';
  if (fromMode !== toMode) lines.push(`shell approval mode: ${fromMode} → ${toMode}`);
  for (const name of TOOL_NAMES) if (a.tools[name] !== b.tools[name]) lines.push(`tool ${name}: ${a.tools[name] ? 'on' : 'off'} → ${b.tools[name] ? 'on' : 'off'}`);
  const has = (list: string[], entry: string): boolean => list.some((seen) => low(seen) === low(entry));
  const scopedRootDiff = (label: string, aLocal: string[], bLocal: string[], aRemote: string[], bRemote: string[]): void => {
    for (const entry of union(bLocal, bRemote)) {
      const addLocal = has(bLocal, entry) && !has(aLocal, entry);
      const addRemote = has(bRemote, entry) && !has(aRemote, entry);
      if (addLocal && addRemote) lines.push(`+ ${label} ${entry}`);
      else if (addLocal) lines.push(`+ local ${label} ${entry}`);
      else if (addRemote) lines.push(`+ remote ${label} ${entry}`);
    }
    for (const entry of union(aLocal, aRemote)) {
      const remLocal = has(aLocal, entry) && !has(bLocal, entry);
      const remRemote = has(aRemote, entry) && !has(bRemote, entry);
      if (remLocal && remRemote) lines.push(`- ${label} ${entry}`);
      else if (remLocal) lines.push(`- local ${label} ${entry}`);
      else if (remRemote) lines.push(`- remote ${label} ${entry}`);
    }
  };
  const listDiff = (label: string, before: string[], after: string[]): void => {
    for (const entry of after) if (!has(before, entry)) lines.push(`+ ${label} ${entry}`);
    for (const entry of before) if (!has(after, entry)) lines.push(`- ${label} ${entry}`);
  };
  scopedRootDiff('read root', a.localReadRoots, b.localReadRoots, a.remoteReadRoots, b.remoteReadRoots);
  scopedRootDiff('write root', a.localWriteRoots, b.localWriteRoots, a.remoteWriteRoots, b.remoteWriteRoots);
  if (a.desktopLocalConfigured !== b.desktopLocalConfigured) lines.push('local desktop control: ' + (b.desktopLocalConfigured ? 'on' : 'off'));
  listDiff('task kind', a.allowedKinds, b.allowedKinds);
  listDiff('command', a.commands, b.commands); listDiff('desktop app', a.desktopApps, b.desktopApps);
  for (const app of union(Object.keys(a.desktopTiers), Object.keys(b.desktopTiers))) if (a.desktopTiers[app] !== b.desktopTiers[app]) lines.push(`desktop tier ${app}: ${a.desktopTiers[app] ?? 'none'} → ${b.desktopTiers[app] ?? 'none'}`);
  return lines;
}

// ---- files -------------------------------------------------------------------------------------------------------------------------------

export interface ApprovedRecord { version: 1; approvedAt: string; approvedVia: 'ui' | 'cli'; digest: string; policy: PermissionPolicy }
const RECORD_KEYS: readonly string[] = ['version', 'approvedAt', 'approvedVia', 'digest', 'policy'];
export interface ProposalRecord { version: 1; createdAt: string; source: string; digest: string; policy: PermissionPolicy }

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(temp, path);
}

/** The approved policy; undefined when there is none; { error } when the file cannot be trusted. */
export function readApproved(stateDir: string): ApprovedRecord | { error: string } | undefined {
  const path = join(stateDir, PERMISSIONS_FILE);
  if (!existsSync(path)) return undefined;
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<ApprovedRecord>;
    if (value.version !== 1 || !isObject(value.policy) || typeof value.digest !== 'string' || typeof value.approvedAt !== 'string') return { error: 'the approved permissions file is damaged (unexpected content)' };
    if (policyDigest(value.policy as PermissionPolicy) !== value.digest) return { error: 'the approved permissions file was changed after approval (digest does not match)' };
    // Strict schema: only what approveProposal and applyAppPermissionDirect write. A field they never write means the file was made elsewhere.
    const remote = (value.policy as Json).remote;
    const unexpected = Object.keys(value).find((key) => !RECORD_KEYS.includes(key))
      ?? Object.keys(value.policy).find((key) => !POLICY_KEYS.includes(key))
      ?? (isObject(remote) ? Object.keys(remote).map((key) => `remote.${key}`).find((key) => !(REMOTE_KEYS as readonly string[]).includes(key.slice(7))) : undefined);
    if (unexpected) return { error: `the approved permissions file has an unexpected field (${unexpected})` };
    return value as ApprovedRecord;
  } catch (error) { return { error: `the approved permissions file is unreadable (damaged JSON): ${error instanceof Error ? error.message : String(error)}` }; }
}

/** Fail-closed lockdown configuration derived from base config: zero roots, all tools/shell/computer/bridge off, daemon host/port/stateDir intact. */
export function buildLockdownRaw(raw: unknown): unknown {
  const out: Json = clone(isObject(raw) ? raw : {});
  out.readRoots = [];
  out.writeRoots = [];
  const shellTimeout = isObject(out.shell) && typeof out.shell.timeoutMs === 'number' && Number.isInteger(out.shell.timeoutMs) && out.shell.timeoutMs >= 1_000 && out.shell.timeoutMs <= 3_600_000
    ? out.shell.timeoutMs
    : 120_000;
  out.shell = { enabled: false, timeoutMs: shellTimeout };
  out.commands = {};
  out.computerUse = { enabled: false, allowedApps: [] };
  out.bridge = { enabled: false, claudeCode: false, web: { platforms: [], headless: true, minActionDelayMs: 1_500, responseTimeoutMs: 180_000 } };
  delete out.developerMode;
  delete out.skills;
  if (isObject(out.remote)) {
    const remote: Json = { ...out.remote };
    remote.readRoots = [];
    remote.writeRoots = [];
    remote.allowedKinds = [];
    remote.interactive = { sessions: false, commands: [], git: false, memory: false, browser: false, computer: false, bridge: false };
    out.remote = remote;
  }
  return out;
}

/**
 * What loadConfig does:
 *  - When permissions.json is absent, base config.json applies (source: 'config').
 *  - When permissions.json exists and passes digest, schema, policyProblems and parseConfig checks, it applies (source: 'approved').
 *  - When permissions.json exists but fails ANY check, fail closed into lockdown (NEVER fall back to wider config.json).
 */
export function applyApproved(raw: unknown, configPath: string): { raw: unknown; info: PermissionsInfo } {
  const stateDir = isObject(raw) && typeof raw.stateDir === 'string' && isAbsolute(raw.stateDir) ? resolve(raw.stateDir) : undefined;
  if (!stateDir) return { raw, info: { source: 'config' } };
  const approved = readApproved(stateDir);
  if (approved === undefined) return { raw, info: { source: 'config' } };
  const lockdown = (error: string): { raw: unknown; info: PermissionsInfo } => ({
    raw: buildLockdownRaw(raw),
    info: { source: 'lockdown', lockdown: true, error },
  });
  if ('error' in approved) return lockdown(approved.error);
  const protectedPaths = isObject(raw) ? strings(raw.protectedPaths) : [];
  const problems = policyProblems(approved.policy, { stateDir, configPath, protectedPaths, base: raw });
  if (problems.errors.length > 0) {
    return lockdown(`the approved permissions failed validation: ${problems.errors.join('; ')}`);
  }
  const merged = applyPolicy(raw, approved.policy);
  try { parseConfig(merged, configPath); }
  catch (error) { return lockdown(`the approved permissions do not load: ${error instanceof Error ? error.message : String(error)}`); }
  return { raw: merged, info: { source: 'approved', digest: approved.digest, approvedAt: approved.approvedAt } };
}

export function readProposal(stateDir: string): ProposalRecord | undefined {
  try {
    const path = join(stateDir, PROPOSAL_FILE);
    if (!existsSync(path)) return undefined;
    const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<ProposalRecord>;
    if (value.version !== 1 || !isObject(value.policy) || typeof value.digest !== 'string' || policyDigest(value.policy as PermissionPolicy) !== value.digest) return undefined;
    return value as ProposalRecord;
  } catch { return undefined; }
}

export function stageProposal(stateDir: string, policy: PermissionPolicy, source: string, now = Date.now()): ProposalRecord {
  const record: ProposalRecord = { version: 1, createdAt: new Date(now).toISOString(), source, digest: policyDigest(policy), policy: clone(policy) };
  writeJson(join(stateDir, PROPOSAL_FILE), record);
  return record;
}

export function discardProposal(stateDir: string): void { rmSync(join(stateDir, PROPOSAL_FILE), { force: true }); }

function keepHistory(stateDir: string, record: ApprovedRecord, now: number): void {
  writeJson(join(stateDir, PERMISSIONS_HISTORY_DIR, `${new Date(now).toISOString().replace(/[:.]/g, '-')}-${record.digest.slice(0, 12)}.json`), record);
}

/**
 * The owner's approval, on the PC only. The digest is the one the owner was shown; the policy that is approved is the staged one, re-checked
 * now. On any problem nothing is written and the permissions in force stay as they were.
 */
export function approveProposal(ctx: PolicyContext, base: unknown, digest: string, via: 'ui' | 'cli', now = Date.now()): ApprovedRecord {
  const proposal = readProposal(ctx.stateDir);
  if (!proposal) throw new Error('There is no proposal to approve.');
  if (proposal.digest !== digest) throw new Error('The proposal changed since it was shown: its digest does not match what was confirmed.');
  const problems = policyProblems(proposal.policy, { ...ctx, base });
  if (problems.errors.length > 0) throw new Error(`The proposal cannot be approved: ${problems.errors.join('; ')}`);
  const record: ApprovedRecord = { version: 1, approvedAt: new Date(now).toISOString(), approvedVia: via, digest: proposal.digest, policy: proposal.policy };
  const previous = readApproved(ctx.stateDir);
  if (previous && !('error' in previous)) keepHistory(ctx.stateDir, previous, now - 1);
  keepHistory(ctx.stateDir, record, now);
  writeJson(join(ctx.stateDir, PERMISSIONS_FILE), record);
  discardProposal(ctx.stateDir);
  return record;
}

/**
 * Immediate owner-authorized desktop application permission update from the trusted local PC UI/CLI.
 * Validates the resulting policy, records audit history, and writes permissions.json atomically with
 * no intermediate proposal or secondary confirmation step. Remote clients can never invoke this path.
 */
export function applyAppPermissionDirect(
  ctx: PolicyContext,
  base: unknown,
  name: string,
  tier: 'observe' | 'interact' | 'remove',
  via: 'ui' | 'cli',
  now = Date.now(),
): ApprovedRecord {
  const previous = readApproved(ctx.stateDir);
  if (previous && 'error' in previous) {
    throw new Error(`Permissions are in lockdown (${previous.error}). Review or reset permissions before changing app access.`);
  }
  const current = previous ? previous.policy : extractPolicy(base);
  const next = editPolicy(current, { op: 'app', name, tier }, { allowLocalUpgrade: true });
  const problems = policyProblems(next, { ...ctx, base });
  if (problems.errors.length > 0) {
    throw new Error(`Cannot apply application permission: ${problems.errors.join('; ')}`);
  }
  const record: ApprovedRecord = {
    version: 1,
    approvedAt: new Date(now).toISOString(),
    approvedVia: via,
    digest: policyDigest(next),
    policy: next,
  };
  if (previous) keepHistory(ctx.stateDir, previous, now - 1);
  keepHistory(ctx.stateDir, record, now);
  writeJson(join(ctx.stateDir, PERMISSIONS_FILE), record);
  return record;
}

/** Back to config.json. The approved file is moved to the history first. */
export function revokeApproved(stateDir: string, now = Date.now()): void {
  const current = readApproved(stateDir);
  if (current && !('error' in current)) keepHistory(stateDir, current, now);
  rmSync(join(stateDir, PERMISSIONS_FILE), { force: true });
}

export interface PermissionsStatus {
  source: 'config' | 'approved' | 'lockdown'; digest?: string; approvedAt?: string; error?: string; lockdown?: boolean;
  /** The permissions the base configuration and the approved policy give, as a summary. No secret in it. */
  effective: PolicySummary;
  /** The digest the running daemon reports; a different digest from `digest` means a hot-reload or restart is pending. */
  runningDigest?: string;
  proposal: null | { digest: string; createdAt: string; source: string; summary: PolicySummary; diff: string[]; errors: string[]; broad: string[]; acknowledged: string[] };
  protectedFolders: string[];
}

export function permissionsStatus(ctx: PolicyContext, base: unknown, runningDigest: string | undefined): PermissionsStatus {
  const applied = applyApproved(base, ctx.configPath);
  const effectivePolicy = extractPolicy(applied.raw);
  const proposal = readProposal(ctx.stateDir);
  const problems = proposal ? policyProblems(proposal.policy, { ...ctx, base }) : undefined;
  return {
    source: applied.info.source, ...(applied.info.digest ? { digest: applied.info.digest } : {}), ...(applied.info.approvedAt ? { approvedAt: applied.info.approvedAt } : {}),
    ...(applied.info.error ? { error: applied.info.error } : {}), ...(applied.info.lockdown ? { lockdown: true } : {}),
    effective: summarizePolicy(effectivePolicy), ...(runningDigest ? { runningDigest } : {}),
    proposal: proposal && problems ? { digest: proposal.digest, createdAt: proposal.createdAt, source: proposal.source, summary: summarizePolicy(proposal.policy),
      diff: diffPolicy(effectivePolicy, proposal.policy), errors: problems.errors, broad: problems.broad, acknowledged: strings(proposal.policy.acknowledgedBroad) } : null,
    protectedFolders: protectedFolders(ctx),
  };
}
