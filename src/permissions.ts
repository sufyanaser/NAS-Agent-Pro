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

/** The top-level keys of config.json that are part of the permission surface. */
const TOP_KEYS = ['readRoots', 'writeRoots', 'shell', 'commands', 'computerUse', 'bridge'] as const;
const REMOTE_KEYS = ['readRoots', 'writeRoots', 'allowedKinds', 'interactive'] as const;
/** Every key a policy may have. Anything else is refused. */
export const POLICY_KEYS: readonly string[] = ['version', ...TOP_KEYS, 'remote', 'acknowledgedBroad'];

type Json = Record<string, unknown>;
export interface PermissionPolicy {
  version: 1;
  readRoots?: string[];
  writeRoots?: string[];
  shell?: { enabled?: boolean; timeoutMs?: number };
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
  | { op: 'tool'; name: ToolName; on: boolean }
  | { op: 'root'; kind: 'read' | 'write'; add: boolean; folder: string }
  | { op: 'ack-broad'; folder: string };

function updateRoots(list: string[] | undefined, folder: string, add: boolean): string[] {
  const rest = (list ?? []).filter((entry) => !(isAbsolute(entry) && sameFolder(entry, folder)));
  return add ? [...rest, folder] : rest;
}

/** One change to a copy of the policy. The window and the CLI build every proposal from these edits, never from free text. */
export function editPolicy(policy: PermissionPolicy, edit: PolicyEdit): PermissionPolicy {
  const next = clone(policy);
  if (edit.op === 'tool') {
    if (!(TOOL_NAMES as readonly string[]).includes(edit.name)) throw new Error(`unknown tool ${String(edit.name)}`);
    next.remote = next.remote ?? {};
    const interactive: Json = { ...(next.remote.interactive ?? {}) };
    interactive[edit.name] = edit.on;
    next.remote.interactive = interactive;
    if (edit.name === 'shell') next.shell = { timeoutMs: 120_000, ...(next.shell ?? {}), enabled: edit.on };
    if (edit.name === 'bridge' && next.bridge) next.bridge = { ...next.bridge, enabled: edit.on };
    return next;
  }
  if (!isAbsolute(edit.folder)) throw new Error('the folder must be an absolute path');
  const folder = resolve(edit.folder);
  if (edit.op === 'ack-broad') {
    next.acknowledgedBroad = updateRoots(next.acknowledgedBroad, folder, true);
    return next;
  }
  const key = edit.kind === 'read' ? 'readRoots' : 'writeRoots';
  next[key] = updateRoots(next[key], folder, edit.add);
  next.remote = next.remote ?? {};
  next.remote[key] = updateRoots(next.remote[key], folder, edit.add);
  if (!edit.add) next.acknowledgedBroad = updateRoots(next.acknowledgedBroad, folder, false);
  if (next.acknowledgedBroad?.length === 0) delete next.acknowledgedBroad;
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
  readRoots: string[]; writeRoots: string[]; allowedKinds: string[]; commands: string[]; desktopApps: string[]; desktopTiers: Record<string, string>;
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
  return {
    tools, readRoots: union(strings(policy.readRoots), strings(policy.remote?.readRoots)), writeRoots: union(strings(policy.writeRoots), strings(policy.remote?.writeRoots)),
    allowedKinds: strings(policy.remote?.allowedKinds), commands: policy.commands ? Object.keys(policy.commands).sort() : [],
    desktopApps: strings(policy.computerUse?.allowedApps).sort(),
    desktopTiers: isObject(interactive.desktop) ? Object.fromEntries(Object.entries(interactive.desktop).map(([app, tier]) => [app, String(tier)])) : {},
  };
}

export function diffPolicy(from: PermissionPolicy, to: PermissionPolicy): string[] {
  const a = summarizePolicy(from); const b = summarizePolicy(to);
  const lines: string[] = [];
  for (const name of TOOL_NAMES) if (a.tools[name] !== b.tools[name]) lines.push(`tool ${name}: ${a.tools[name] ? 'on' : 'off'} → ${b.tools[name] ? 'on' : 'off'}`);
  const listDiff = (label: string, before: string[], after: string[]): void => {
    for (const entry of after) if (!before.some((seen) => low(seen) === low(entry))) lines.push(`+ ${label} ${entry}`);
    for (const entry of before) if (!after.some((seen) => low(seen) === low(entry))) lines.push(`- ${label} ${entry}`);
  };
  listDiff('read root', a.readRoots, b.readRoots); listDiff('write root', a.writeRoots, b.writeRoots); listDiff('task kind', a.allowedKinds, b.allowedKinds);
  listDiff('command', a.commands, b.commands); listDiff('desktop app', a.desktopApps, b.desktopApps);
  for (const app of union(Object.keys(a.desktopTiers), Object.keys(b.desktopTiers))) if (a.desktopTiers[app] !== b.desktopTiers[app]) lines.push(`desktop tier ${app}: ${a.desktopTiers[app] ?? 'none'} → ${b.desktopTiers[app] ?? 'none'}`);
  return lines;
}

// ---- files -------------------------------------------------------------------------------------------------------------------------------

export interface ApprovedRecord { version: 1; approvedAt: string; approvedVia: 'ui' | 'cli'; digest: string; policy: PermissionPolicy }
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
    return value as ApprovedRecord;
  } catch (error) { return { error: `the approved permissions file is unreadable (damaged JSON): ${error instanceof Error ? error.message : String(error)}` }; }
}

/** What loadConfig does: the raw config with the approved policy in place, or the raw config itself with the reason why not. */
export function applyApproved(raw: unknown, configPath: string): { raw: unknown; info: PermissionsInfo } {
  const stateDir = isObject(raw) && typeof raw.stateDir === 'string' && isAbsolute(raw.stateDir) ? resolve(raw.stateDir) : undefined;
  if (!stateDir) return { raw, info: { source: 'config' } };
  const approved = readApproved(stateDir);
  if (approved === undefined) return { raw, info: { source: 'config' } };
  if ('error' in approved) return { raw, info: { source: 'config', error: approved.error } };
  const merged = applyPolicy(raw, approved.policy);
  try { parseConfig(merged, configPath); }
  catch (error) { return { raw, info: { source: 'config', error: `the approved permissions do not load: ${error instanceof Error ? error.message : String(error)}` } }; }
  return { raw: merged, info: { source: 'policy', digest: approved.digest, approvedAt: approved.approvedAt } };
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

/** Back to config.json. The approved file is moved to the history first. */
export function revokeApproved(stateDir: string, now = Date.now()): void {
  const current = readApproved(stateDir);
  if (current && !('error' in current)) keepHistory(stateDir, current, now);
  rmSync(join(stateDir, PERMISSIONS_FILE), { force: true });
}

export interface PermissionsStatus {
  source: 'config' | 'policy'; digest?: string; approvedAt?: string; error?: string;
  /** The permissions the base configuration and the approved policy give, as a summary. No secret in it. */
  effective: PolicySummary;
  /** The digest the running daemon reports; a different digest from `digest` means a restart is pending. */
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
    ...(applied.info.error ? { error: applied.info.error } : {}), effective: summarizePolicy(effectivePolicy), ...(runningDigest ? { runningDigest } : {}),
    proposal: proposal && problems ? { digest: proposal.digest, createdAt: proposal.createdAt, source: proposal.source, summary: summarizePolicy(proposal.policy),
      diff: diffPolicy(effectivePolicy, proposal.policy), errors: problems.errors, broad: problems.broad, acknowledged: strings(proposal.policy.acknowledgedBroad) } : null,
    protectedFolders: protectedFolders(ctx),
  };
}
