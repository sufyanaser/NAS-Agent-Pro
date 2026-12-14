// Requests for the setup wizard and the agent workspace. Like shared/api.ts they are fixed, validated in the main process
// (electron/workbench-api.ts) and each answer is re-validated here before the renderer sees it. Every workspace request maps to one
// existing tool of the daemon's local MCP endpoint, so the daemon's own execution policy, path guard, journal and audit apply unchanged.
// Setup requests read the same endpoint, the daemon's own command line (remote-status, read-only) and the Windows task scheduler (read-only).
import type { HubServer } from './api.js';
import type { DesktopStatus, HubHealthReport } from './desktop-api.js';

export type DesktopTier = 'observe' | 'interact' | 'manage';
export const DESKTOP_TIERS: readonly DesktopTier[] = ['observe', 'interact', 'manage'];

// ---- workspace -------------------------------------------------------------------------------------------------------

export interface SessionRecord { id: string; origin: 'local' | 'remote'; workspace: string; label: string | null; workId: string | null; status: 'open' | 'closed'; createdAt: string; updatedAt: string }
export interface SessionList { sessions: SessionRecord[]; commands: string[]; git: boolean }
export interface ChangeEntry { seq: number; path: string; op: string; at: string; undone: boolean }
export interface Checkpoint { id: number; name: string; seq: number; at: string }
export interface RunSummary { id: string; command: string; status: string; exitCode: number | null; startedAt: string; finishedAt: string | null }
export interface Verification { at: string; passed: boolean; detail: string; coversCurrentState: boolean }
export interface SessionInfo { session: SessionRecord; changeCount: number; recentChanges: ChangeEntry[]; checkpoints: Checkpoint[]; recentRuns: RunSummary[]; lastVerification: Verification | null; verified: boolean }
export interface DirEntry { name: string; type: 'dir' | 'file'; bytes: number | null }
export interface DirListing { path: string; entries: DirEntry[] }
export interface FileText { path: string; sha256: string; bytes: number; lineCount: number; startLine: number; endLine: number; lineEnding: 'crlf' | 'lf'; truncated: boolean; text: string }
export interface SearchHit { path: string; line: number; text: string }
export interface SearchResult { matches: SearchHit[]; filesScanned: number; truncated: boolean }
export interface RunRecord { id: string; sessionId: string; command: string; args: string[]; status: string; exitCode: number | null; startedAt: string; finishedAt: string | null; output: string; changeSeq: number }
/** One line of the execution log: a command run or a journaled file change, of any connection. */
export interface ActivityItem { kind: 'run' | 'change'; id: string; sessionId: string; origin: 'local' | 'remote'; workspace: string; title: string; detail: string; status: string; exitCode: number | null; at: string; finishedAt: string | null }
export interface ActivitySession extends SessionRecord { runCount: number; changeCount: number }
export interface ActivityLog { items: ActivityItem[]; sessions: ActivitySession[] }
export interface ActivityRun extends RunRecord { origin: 'local' | 'remote'; workspace: string; changes: ChangeEntry[] }
/** What a changing tool answered, exactly as the daemon returned it (shown verbatim). */
export interface DaemonAnswer { answer: unknown }

export type GitOperation =
  | { op: 'init' } | { op: 'status' }
  | { op: 'diff'; path?: string; staged?: boolean; stat?: boolean }
  | { op: 'log'; limit?: number; path?: string }
  | { op: 'show'; rev: string }
  | { op: 'branch'; name?: string; create?: boolean }
  | { op: 'add'; paths: string[] }
  | { op: 'commit'; message: string };
export interface GitResult { op: string; ok: boolean; exitCode: number | null; output: string; refused: string[] }

// ---- setup -------------------------------------------------------------------------------------------------------------

export interface LocalCapabilities {
  name: string; version: string; connection: string; readRoots: string[]; writeRoots: string[]; computerUse: string[]; hubServers: string[]; commands: string[];
  interactive: { sessions: boolean; memory: boolean; git: boolean; commands: string[]; features: string[] }; halted: boolean | null; latencyMs: number;
}
export type RemoteSwitch = 'sessions' | 'git' | 'memory' | 'browser' | 'computer' | 'bridge';
export const REMOTE_SWITCHES: readonly RemoteSwitch[] = ['sessions', 'git', 'memory', 'browser', 'computer', 'bridge'];
/** A fixed handful of non-secret switches read from the daemon's configuration file (merged with permissions.json when present) by the main process. */
export interface ConfigFlags {
  configPath: string; projectRoot: string; cliPath: string; cliBuilt: boolean;
  remote: { configured: boolean; /** an installed copy that registers itself on the shared relay */ enrolled: boolean; relayHost: string | null; interactive: Record<RemoteSwitch, boolean>; commands: string[]; desktop: Record<string, DesktopTier> };
  computerUse: { enabled: boolean; allowedApps: string[]; screenCapture: boolean; manage: boolean; apps: Record<string, DesktopTier> };
  shell?: { enabled: boolean };
  bridge?: { enabled: boolean };
  roots?: { localRead: string[]; localWrite: string[]; remoteRead: string[]; remoteWrite: string[] };
  permissionsError?: string;
}
export interface WorkspaceTestResult {
  passed: boolean;
  workspace: string | null;
  authorized: { passed: boolean; entriesCount: number | null; detail: string };
  protectedDenied: { passed: boolean; target: string; detail: string };
}
/** What the relay answered when the owner typed the code shown on its authorization page into the app. */
export interface ConnectorApproval { approved: boolean; client: string }
export interface RemoteStatus { deviceConnected: boolean; grants: number; origin: string | null }
/**
 * This PC's own identity for the relay, as `cli.js remote-identity` reports it: public facts only, read from local files, nothing sent.
 * `mode` is "key" for an install with its own key pair and "legacy" for one that still carries a device token from an earlier version.
 * `linked` is the owner's switch (null in legacy mode, which has none). `deviceId` is null until the daemon has made the identity.
 */
export interface ConnectorIdentity {
  mode: 'key' | 'legacy'; deviceId: string | null; fingerprint: string | null; protection: string | null; createdAt: string | null;
  rotationPending: boolean; linked: boolean | null;
}
/** The hub for the wizard: the health check (the same report and parser as the Computer screen's hub.health), or the plain server list. */
export type HubReport =
  | ({ kind: 'health' } & HubHealthReport)
  | { kind: 'list'; servers: HubServer[]; healthUnavailable: string | null };
/** desktop_status for the wizard, parsed by the one parser in shared/desktop-api.ts; not available when this daemon has no such tool. */
export type SetupDesktop = { available: true; status: DesktopStatus } | { available: false; reason: string };
export type UpdatePolicyChoice = 'automatic' | 'notify' | 'manual' | 'paused';
export const UPDATE_POLICY_CHOICES: readonly UpdatePolicyChoice[] = ['automatic', 'notify', 'manual', 'paused'];
export interface UpdateHistoryRow { version: string; at: string; outcome: string; detail: string | null }
export interface UpdateStatusReport {
  installedVersion: string | null;
  channel: string;
  platform: string;
  policy: UpdatePolicyChoice;
  lastCheckAt: string | null;
  lastResult: string | null;
  latestVersion: string | null;
  releaseNotes: string | null;
  lastInstall: string;
  available: boolean;
  history: UpdateHistoryRow[];
}
export interface UpdateApplyResult { started: boolean; available: boolean; version: string | null; reason: string | null }
export interface InstalledAppItem {
  exe: string;
  displayName: string;
  version: string | null;
  exePath: string | null;
  iconPath: string | null;
  iconDataUrl: string | null;
  running: boolean;
  denied: boolean;
  notRequestable: boolean;
}
export interface InstalledAppsReport { apps: InstalledAppItem[]; error: string | null }
export interface TaskTrigger { kind: string; enabled: boolean; interval: string | null }
export type ScheduledTask =
  | { found: true; name: string; state: string; enabled: boolean; runLevel: string; triggers: TaskTrigger[]; lastRunTime: string | null; lastTaskResult: number | null; nextRunTime: string | null; multipleInstances: string }
  | { found: false; reason: string };

export type WorkbenchRequest =
  | { method: 'ws.sessions' }                                                                                   // session_info {}
  | { method: 'ws.session'; sessionId: string }                                                                 // session_info
  | { method: 'ws.open'; workspace: string; label?: string }                                                    // session_open
  | { method: 'ws.close'; sessionId: string }                                                                   // session_close
  | { method: 'ws.list'; sessionId: string; path?: string }                                                     // fs_list
  | { method: 'ws.read'; sessionId: string; path: string; startLine?: number; endLine?: number }                // fs_read
  | { method: 'ws.search'; sessionId: string; text: string; regex?: boolean; ignoreCase?: boolean; path?: string; include?: string } // fs_search
  | { method: 'ws.write'; sessionId: string; path: string; content: string; expectedSha256?: string }           // fs_write
  | { method: 'ws.edit'; sessionId: string; path: string; oldText: string; newText: string; replaceAll?: boolean } // fs_edit
  | { method: 'ws.patch'; sessionId: string; patch: string }                                                    // fs_patch
  | { method: 'ws.delete'; sessionId: string; path: string }                                                    // fs_delete
  | { method: 'ws.run'; sessionId: string; command: string; args: string[]; waitSeconds: number }               // run_command
  | { method: 'ws.verify'; sessionId: string; checks: string[]; waitSeconds: number }                           // verify
  | { method: 'ws.runStatus'; runId: string; waitSeconds: number }                                              // run_status
  | { method: 'ws.runCancel'; runId: string }                                                                   // run_cancel
  | { method: 'ws.checkpoint'; sessionId: string; name: string }                                                // checkpoint_create
  | { method: 'ws.rollback'; sessionId: string; checkpointId?: number; all?: boolean; force?: boolean }         // rollback
  | { method: 'ws.git'; sessionId: string; operation: GitOperation }                                            // git
  | { method: 'activity.list' }                                                                                 // activity_list (every connection)
  | { method: 'activity.run'; runId: string }                                                                   // activity_run
  | { method: 'activity.close'; sessionId: string }                                                             // activity_close_session
  | { method: 'setup.local' }                                                                                   // get_capabilities, timed
  | { method: 'setup.config' }                                                                                  // fixed switches from the daemon configuration file
  | { method: 'setup.remote' }                                                                                  // cli.js remote-status (read-only)
  | { method: 'setup.hub'; health: boolean }                                                                    // hub_list_servers, or mcp_hub_status when health
  | { method: 'setup.desktop' }                                                                                 // desktop_status
  | { method: 'setup.task' }
  | { method: 'setup.testWorkspace'; workspace?: string }                                                       // read-only authorized fs_list + protected path refusal check
  | { method: 'connector.identity' }                                                                            // cli.js remote-identity (local files only)
  | { method: 'connector.approve'; code: string }                                                               // cli.js remote-approve <code>
  | { method: 'update.status' }                                                                                 // cli.js update-status
  | { method: 'update.check' }                                                                                  // cli.js update-check
  | { method: 'update.policy'; policy: UpdatePolicyChoice }                                                     // cli.js update-policy <policy>
  | { method: 'update.apply' }                                                                                  // cli.js update-apply
  | { method: 'settings.installedApps' };                                                                       // cli.js desktop-installed-apps (src/app-probe.ts)

export interface WorkbenchResults {
  'ws.sessions': SessionList; 'ws.session': SessionInfo; 'ws.open': SessionRecord; 'ws.close': SessionRecord; 'ws.list': DirListing; 'ws.read': FileText; 'ws.search': SearchResult;
  'ws.write': DaemonAnswer; 'ws.edit': DaemonAnswer; 'ws.patch': DaemonAnswer; 'ws.delete': DaemonAnswer; 'ws.run': RunRecord; 'ws.verify': RunRecord; 'ws.runStatus': RunRecord;
  'activity.list': ActivityLog; 'activity.run': ActivityRun; 'activity.close': SessionRecord;
  'ws.runCancel': { cancelled: boolean }; 'ws.checkpoint': DaemonAnswer; 'ws.rollback': DaemonAnswer; 'ws.git': GitResult;
  'setup.local': LocalCapabilities; 'setup.config': ConfigFlags; 'setup.remote': RemoteStatus; 'setup.hub': HubReport; 'setup.desktop': SetupDesktop; 'setup.task': ScheduledTask;
  'setup.testWorkspace': WorkspaceTestResult;
  'connector.approve': ConnectorApproval; 'connector.identity': ConnectorIdentity;
  'update.status': UpdateStatusReport; 'update.check': UpdateStatusReport; 'update.policy': { policy: UpdatePolicyChoice }; 'update.apply': UpdateApplyResult;
  'settings.installedApps': InstalledAppsReport;
}
export const WORKBENCH_METHODS = ['ws.sessions', 'ws.session', 'ws.open', 'ws.close', 'ws.list', 'ws.read', 'ws.search', 'ws.write', 'ws.edit', 'ws.patch', 'ws.delete', 'ws.run', 'ws.verify',
  'ws.runStatus', 'ws.runCancel', 'ws.checkpoint', 'ws.rollback', 'ws.git', 'activity.list', 'activity.run', 'activity.close', 'setup.local', 'setup.config', 'setup.remote', 'setup.hub', 'setup.desktop', 'setup.task', 'setup.testWorkspace', 'connector.approve', 'connector.identity',
  'update.status', 'update.check', 'update.policy', 'update.apply', 'settings.installedApps'] as const satisfies readonly (keyof WorkbenchResults)[];

// ---- parsing helpers ---------------------------------------------------------------------------------------------------

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw => value !== null && typeof value === 'object' && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const strOrNull = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const strings = (value: unknown): string[] => asList(value).filter((entry): entry is string => typeof entry === 'string');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * A list as Windows PowerShell's ConvertTo-Json writes it: a real array; a lone object where a one-element list was meant (a function
 * returning one item hands back the item itself); `{}` or nothing where the list was empty. Anything else counts as no list.
 */
export function asList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined || value === '') return [];
  if (isObject(value)) return Object.keys(value).length === 0 ? [] : [value];
  return [];
}

/** PowerShell 5.1 writes a DateTime as "/Date(milliseconds)/"; the probe script converts to ISO, this accepts both. */
export function psDate(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const legacy = /^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/.exec(value);
  if (legacy) return new Date(Number(legacy[1])).toISOString();
  return Number.isNaN(Date.parse(value)) ? null : value;
}

const fail = (tool: string): never => { throw new Error(`The daemon answered ${tool} with something this window does not understand.`); };

export function parseSession(value: unknown): SessionRecord | null {
  if (!isObject(value)) return null;
  const id = str(value.id); const workspace = str(value.workspace); const createdAt = str(value.createdAt); const updatedAt = str(value.updatedAt);
  if (!id || !UUID.test(id) || !workspace || !createdAt || !updatedAt) return null;
  if (value.status !== 'open' && value.status !== 'closed') return null;
  return { id, origin: value.origin === 'remote' ? 'remote' : 'local', workspace, label: strOrNull(value.label), workId: strOrNull(value.workId), status: value.status, createdAt, updatedAt };
}

export function parseSessionList(value: unknown): SessionList {
  if (!isObject(value) || !Array.isArray(value.sessions)) return fail('session_info');
  return { sessions: value.sessions.map(parseSession).filter((entry): entry is SessionRecord => entry !== null), commands: strings(value.commands), git: value.git === true };
}

export function parseSessionInfo(value: unknown): SessionInfo {
  if (!isObject(value)) return fail('session_info');
  const session = parseSession(value.session);
  if (!session) return fail('session_info');
  const changes = asList(value.recentChanges).flatMap((row) => (isObject(row) && typeof row.seq === 'number' && typeof row.path === 'string'
    ? [{ seq: row.seq, path: row.path, op: str(row.op) ?? '', at: str(row.at) ?? '', undone: row.undone === true }] : []));
  const checkpoints = asList(value.checkpoints).flatMap((row) => (isObject(row) && typeof row.id === 'number' && typeof row.name === 'string'
    ? [{ id: row.id, name: row.name, seq: num(row.seq) ?? 0, at: str(row.at) ?? '' }] : []));
  // Recent runs come straight from the daemon's database rows (snake_case).
  const runs = asList(value.recentRuns).flatMap((row) => (isObject(row) && typeof row.id === 'string' && UUID.test(row.id)
    ? [{ id: row.id, command: str(row.command) ?? '', status: str(row.status) ?? 'unknown', exitCode: num(row.exit_code ?? row.exitCode), startedAt: str(row.started_at ?? row.startedAt) ?? '', finishedAt: strOrNull(row.finished_at ?? row.finishedAt) }] : []));
  const last = isObject(value.lastVerification) ? value.lastVerification : null;
  return {
    session, changeCount: num(value.changeCount) ?? 0, recentChanges: changes, checkpoints, recentRuns: runs, verified: value.verified === true,
    lastVerification: last ? { at: str(last.at) ?? '', passed: last.passed === true, detail: str(last.detail) ?? '', coversCurrentState: last.coversCurrentState === true } : null,
  };
}

export function parseListing(value: unknown): DirListing {
  if (!isObject(value) || typeof value.path !== 'string') return fail('fs_list');
  const entries = asList(value.entries).flatMap((entry): DirEntry[] => (isObject(entry) && typeof entry.name === 'string' && (entry.type === 'dir' || entry.type === 'file')
    ? [{ name: entry.name, type: entry.type, bytes: num(entry.bytes) }] : []));
  return { path: value.path, entries };
}

export function parseFileText(value: unknown): FileText {
  if (!isObject(value) || typeof value.path !== 'string' || typeof value.text !== 'string' || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(value.sha256)) return fail('fs_read');
  return { path: value.path, sha256: value.sha256.toLowerCase(), bytes: num(value.bytes) ?? 0, lineCount: num(value.lineCount) ?? 0, startLine: num(value.startLine) ?? 1, endLine: num(value.endLine) ?? 0,
    lineEnding: value.lineEnding === 'crlf' ? 'crlf' : 'lf', truncated: value.truncated === true, text: value.text };
}

export function parseSearch(value: unknown): SearchResult {
  if (!isObject(value)) return fail('fs_search');
  const matches = asList(value.matches).flatMap((hit) => (isObject(hit) && typeof hit.path === 'string' && typeof hit.line === 'number' ? [{ path: hit.path, line: hit.line, text: str(hit.text) ?? '' }] : []));
  return { matches, filesScanned: num(value.filesScanned) ?? 0, truncated: value.truncated === true };
}

export function parseRun(value: unknown): RunRecord {
  if (!isObject(value) || typeof value.id !== 'string' || !UUID.test(value.id) || typeof value.status !== 'string') return fail('run_status');
  return { id: value.id, sessionId: str(value.sessionId) ?? '', command: str(value.command) ?? '', args: strings(value.args), status: value.status, exitCode: num(value.exitCode),
    startedAt: str(value.startedAt) ?? '', finishedAt: strOrNull(value.finishedAt), output: str(value.output) ?? '', changeSeq: num(value.changeSeq) ?? 0 };
}

const originOf = (value: unknown): 'local' | 'remote' => (value === 'remote' ? 'remote' : 'local');

export function parseActivity(value: unknown): ActivityLog {
  if (!isObject(value) || !Array.isArray(value.items)) return fail('activity_list');
  const items = value.items.flatMap((row): ActivityItem[] => (isObject(row) && (row.kind === 'run' || row.kind === 'change') && typeof row.id === 'string' && typeof row.at === 'string'
    ? [{ kind: row.kind, id: row.id, sessionId: str(row.sessionId) ?? '', origin: originOf(row.origin), workspace: str(row.workspace) ?? '', title: str(row.title) ?? '', detail: str(row.detail) ?? '',
        status: str(row.status) ?? 'unknown', exitCode: num(row.exitCode), at: row.at, finishedAt: strOrNull(row.finishedAt) }] : []));
  const sessions = asList(value.sessions).flatMap((row): ActivitySession[] => { const session = parseSession(row); return session && isObject(row) ? [{ ...session, runCount: num(row.runCount) ?? 0, changeCount: num(row.changeCount) ?? 0 }] : []; });
  return { items, sessions };
}

export function parseActivityRun(value: unknown): ActivityRun {
  const run = parseRun(value);
  const raw = value as Raw;
  const changes = asList(raw.changes).flatMap((row) => (isObject(row) && typeof row.seq === 'number' && typeof row.path === 'string'
    ? [{ seq: row.seq, path: row.path, op: str(row.op) ?? '', at: str(row.at) ?? '', undone: row.undone === true }] : []));
  return { ...run, origin: originOf(raw.origin), workspace: str(raw.workspace) ?? '', changes };
}

export function parseGit(value: unknown): GitResult {
  if (!isObject(value) || typeof value.op !== 'string') return fail('git');
  return { op: value.op, ok: value.ok === true, exitCode: num(value.exitCode), output: str(value.output) ?? '', refused: strings(value.refused) };
}

const tierOf = (value: unknown): DesktopTier | null => ((DESKTOP_TIERS as readonly unknown[]).includes(value) ? value as DesktopTier : null);
export function tierMap(value: unknown): Record<string, DesktopTier> {
  if (!isObject(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([app, tier]) => { const ok = tierOf(tier); return ok ? [[app, ok]] : []; }));
}

export function parseLocalCapabilities(value: unknown, latencyMs: number): LocalCapabilities {
  if (!isObject(value) || typeof value.name !== 'string' || typeof value.version !== 'string') return fail('get_capabilities');
  const interactive = isObject(value.interactive) ? value.interactive : {};
  return {
    name: value.name, version: value.version, connection: str(value.connection) ?? 'unknown', readRoots: strings(value.readRoots), writeRoots: strings(value.writeRoots),
    computerUse: strings(value.computerUse), hubServers: strings(value.hubServers), commands: strings(value.commands),
    interactive: { sessions: interactive.sessions === true, memory: interactive.memory === true, git: interactive.git === true, commands: strings(interactive.commands), features: strings(interactive.features) },
    halted: typeof value.halted === 'boolean' ? value.halted : null, latencyMs: Math.max(0, Math.round(latencyMs)),
  };
}

export function parseRemoteStatus(output: string): RemoteStatus {
  let value: unknown;
  try { value = JSON.parse(output.trim().split(/\r?\n/).pop() ?? ''); } catch { return fail('remote-status'); }
  if (!isObject(value) || typeof value.deviceConnected !== 'boolean') return fail('remote-status');
  return { deviceConnected: value.deviceConnected, grants: num(value.grants) ?? 0, origin: strOrNull(value.origin) };
}

export function parseConnectorIdentity(output: string): ConnectorIdentity {
  let value: unknown;
  try { value = JSON.parse(output.trim().split(/\r?\n/).pop() ?? ''); } catch { return fail('remote-identity'); }
  if (!isObject(value) || (value.mode !== 'key' && value.mode !== 'legacy')) return fail('remote-identity');
  const identity = isObject(value.identity) ? value.identity : {};
  const link = isObject(value.link) ? value.link : null;
  return {
    mode: value.mode, deviceId: strOrNull(identity.deviceId), fingerprint: strOrNull(identity.publicKeyFingerprint), protection: strOrNull(identity.protection),
    createdAt: strOrNull(identity.createdAt), rotationPending: identity.rotationPending === true, linked: link ? link.enabled === true : null,
  };
}

export function parseApproval(output: string): ConnectorApproval {
  let value: unknown;
  try { value = JSON.parse(output.trim().split(/\r?\n/).pop() ?? ''); } catch { return fail('remote-approve'); }
  if (!isObject(value) || value.approved !== true) return fail('remote-approve');
  return { approved: true, client: str(value.client) ?? '' };
}

export function parseScheduledTask(output: string): ScheduledTask {
  let value: unknown;
  try { value = JSON.parse(output.trim()); } catch { return fail('Get-ScheduledTask'); }
  const first = asList(value)[0];
  if (!isObject(first)) return fail('Get-ScheduledTask');
  if (first.found !== true) return { found: false, reason: str(first.reason) ?? '' };
  const triggers = asList(first.triggers).flatMap((entry): TaskTrigger[] => (isObject(entry) ? [{ kind: str(entry.kind) ?? 'unknown', enabled: entry.enabled !== false, interval: strOrNull(entry.interval) }] : []));
  return { found: true, name: str(first.name) ?? '', state: str(first.state) ?? 'Unknown', enabled: first.enabled === true, runLevel: str(first.runLevel) ?? '', triggers,
    lastRunTime: psDate(first.lastRunTime), lastTaskResult: num(first.lastTaskResult), nextRunTime: psDate(first.nextRunTime), multipleInstances: str(first.multipleInstances) ?? '' };
}

const policyOf = (value: unknown): UpdatePolicyChoice => ((UPDATE_POLICY_CHOICES as readonly unknown[]).includes(value) ? value as UpdatePolicyChoice : 'notify');

export function parseUpdateStatus(output: string): UpdateStatusReport {
  let value: unknown;
  try { value = JSON.parse(output.trim().split(/\r?\n/).pop() ?? ''); } catch { return fail('update-status'); }
  if (!isObject(value)) return fail('update-status');
  const installed = isObject(value.installed) ? value.installed : null;
  const state = isObject(value.state) ? value.state : null;
  const release = isObject(value.release) ? value.release : null;
  const rawHistory = state && Array.isArray(state.history) ? state.history : [];
  const history = rawHistory.flatMap((entry): UpdateHistoryRow[] => (isObject(entry) && typeof entry.version === 'string' && typeof entry.at === 'string'
    ? [{ version: entry.version, at: entry.at, outcome: str(entry.outcome) ?? 'checked', detail: strOrNull(entry.detail) }] : []));
  return {
    installedVersion: strOrNull(installed?.version),
    channel: str(installed?.channel) ?? str(release?.channel) ?? 'developer',
    platform: str(value.platform) ?? 'win-x64',
    policy: policyOf(state?.policy ?? value.policy),
    lastCheckAt: strOrNull(state?.lastCheckAt),
    lastResult: strOrNull(state?.lastResult) ?? strOrNull(value.reason),
    latestVersion: strOrNull(release?.version) ?? strOrNull(state?.latestVersion),
    releaseNotes: strOrNull(release?.releaseNotes) ?? strOrNull(state?.releaseNotes),
    lastInstall: str(value.lastInstall) ?? 'none',
    available: value.available === true,
    history,
  };
}

export function parseUpdatePolicy(output: string): { policy: UpdatePolicyChoice } {
  let value: unknown;
  try { value = JSON.parse(output.trim().split(/\r?\n/).pop() ?? ''); } catch { return fail('update-policy'); }
  if (!isObject(value)) return fail('update-policy');
  return { policy: policyOf(value.policy) };
}

export function parseUpdateApply(output: string): UpdateApplyResult {
  let value: unknown;
  try { value = JSON.parse(output.trim().split(/\r?\n/).pop() ?? ''); } catch { return fail('update-apply'); }
  if (!isObject(value)) return fail('update-apply');
  const release = isObject(value.release) ? value.release : null;
  return { started: value.started === true, available: value.available === true, version: strOrNull(release?.version), reason: strOrNull(value.reason) };
}

export function parseInstalledApps(output: string): InstalledAppsReport {
  let value: unknown;
  try { value = JSON.parse(output.trim().split(/\r?\n/).pop() ?? ''); } catch { return fail('desktop-installed-apps'); }
  if (!isObject(value)) return fail('desktop-installed-apps');
  const rawApps = Array.isArray(value.apps) ? value.apps : [];
  const apps: InstalledAppItem[] = rawApps.flatMap((entry): InstalledAppItem[] => {
    if (!isObject(entry) || typeof entry.exe !== 'string' || typeof entry.displayName !== 'string') return [];
    return [{
      exe: entry.exe.slice(0, 80),
      displayName: entry.displayName.slice(0, 160),
      version: strOrNull(entry.version)?.slice(0, 60) ?? null,
      exePath: strOrNull(entry.exePath)?.slice(0, 400) ?? null,
      iconPath: strOrNull(entry.iconPath)?.slice(0, 400) ?? null,
      iconDataUrl: typeof entry.iconDataUrl === 'string' && entry.iconDataUrl.startsWith('data:image/') ? entry.iconDataUrl : null,
      running: entry.running === true,
      denied: entry.denied === true,
      notRequestable: entry.notRequestable === true,
    }];
  });
  return { apps, error: strOrNull(value.error) };
}
