// Computer control and conversation bridge (desktop UI stage 2b): the fixed requests, the owner's desktop commands, and the validators for
// every answer. Each request maps to one existing tool of the daemon's local MCP endpoint (names in comments). All of them only read,
// except two of the bridge: bridge.register adds a Claude Code session to the registry and bridge.watch starts or stops read-only
// monitoring of a registry conversation (neither writes into a conversation). The owner's commands (emergency stop, resume, approve,
// deny) never go through MCP: they are the daemon's own command line, like halt and resume.
import { UUID } from './api.js';
import { type PermissionsControl, validatePermissionsControl } from './permissions.js';

// ---- requests --------------------------------------------------------------------------------------------------------------------------

export type BridgePlatform = 'chatgpt' | 'claude';
export const BRIDGE_PLATFORMS: readonly BridgePlatform[] = ['chatgpt', 'claude'];

export type DesktopRequest =
  | { method: 'desktop.status' }                                    // desktop_status (on the PC: emergency stop, tiers, pending approvals)
  | { method: 'approvals.pending' }                                 // approvals_pending (PC only; exists with or without computer use)
  | { method: 'desktop.displays' }                                  // desktop_displays
  | { method: 'desktop.apps' }                                      // desktop_apps
  | { method: 'desktop.capture'; window: number }                   // desktop_capture, target window only
  | { method: 'desktop.tasks' }                                     // desktop_task_status without taskId
  | { method: 'desktop.task'; id: string }                          // desktop_task_status with taskId
  | { method: 'desktop.integrations'; refresh?: boolean }           // desktop_integrations
  | { method: 'hub.health'; refresh?: boolean }                     // mcp_hub_status (connects a server that is not connected)
  | { method: 'bridge.status' }                                     // bridge_status
  | { method: 'bridge.conversations'; query?: string; platform?: BridgePlatform } // bridge_conversations
  | { method: 'bridge.messages'; id: string }                       // bridge_messages
  | { method: 'bridge.monitor'; after?: number }                    // bridge_monitor, never with waitSeconds: monitors, events after the cursor, hand-offs
  | { method: 'bridge.sessions'; workspace: string }                // bridge_sessions: the Claude Code sessions kept for one folder
  | { method: 'bridge.register'; sessionId: string; workspace: string; title?: string } // bridge_register, a Claude Code session only (never an address)
  | { method: 'bridge.watch'; id: string; stop?: boolean };         // bridge_watch: start or stop read-only monitoring of a registry conversation

export interface DesktopResults {
  'desktop.status': DesktopStatus; 'approvals.pending': PendingApprovals; 'desktop.displays': DisplaysInfo; 'desktop.apps': AppsInfo; 'desktop.capture': WindowPicture;
  'desktop.tasks': DesktopTaskSummary[]; 'desktop.task': DesktopTaskReport; 'desktop.integrations': IntegrationsReport; 'hub.health': HubHealthReport;
  'bridge.status': BridgeStatus; 'bridge.conversations': Conversation[]; 'bridge.messages': ConversationMessages;
  'bridge.monitor': MonitorReport; 'bridge.sessions': SessionList; 'bridge.register': Conversation; 'bridge.watch': WatchResult;
}

/** The bridge requests that change something (the registry, what is watched) or take a folder: the main window's only, like the workspace requests. */
export const MAIN_WINDOW_BRIDGE_METHODS = ['bridge.sessions', 'bridge.register', 'bridge.watch'] as const;
export const isMainWindowBridgeRequest = (value: unknown): boolean =>
  value !== null && typeof value === 'object' && (MAIN_WINDOW_BRIDGE_METHODS as readonly unknown[]).includes((value as Record<string, unknown>).method);

const MAX_HANDLE = 2 ** 53 - 1;
const isBool = (value: unknown): value is boolean => typeof value === 'boolean';
// eslint-disable-next-line no-control-regex -- the point is to refuse control characters in a path, a title or a command-line argument
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export const MAX_WORKSPACE_PATH = 500;
export const MAX_SESSION_TITLE = 200;
/**
 * A workspace folder as the owner types it: a full Windows path (drive letter first), at most 500 characters, no control characters and
 * no parent steps. Returns the trimmed path, or null. Whether the daemon may read the folder is the daemon's decision, not this check's.
 */
export function windowsFolder(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_WORKSPACE_PATH || CONTROL_CHARS.test(value)) return null;
  const path = value.trim();
  if (path.length < 3 || !/^[a-zA-Z]:[\\/]/.test(path) || path.split(/[\\/]/).some((part) => part === '..')) return null;
  return path;
}

/** Checks one of the requests above (it came from the renderer). Returns null when the method is one of these but the shape is wrong, undefined when it is not one of these methods. */
export function validateDesktopRequest(raw: Record<string, unknown>): DesktopRequest | null | undefined {
  const id = (): string | null => (typeof raw.id === 'string' && UUID.test(raw.id) ? raw.id : null);
  const refresh = (method: 'desktop.integrations' | 'hub.health'): DesktopRequest | null => {
    if (raw.refresh === undefined) return { method };
    return isBool(raw.refresh) ? { method, refresh: raw.refresh } : null;
  };
  switch (raw.method) {
    case 'desktop.status': case 'approvals.pending': case 'desktop.displays': case 'desktop.apps': case 'desktop.tasks': case 'bridge.status':
      return { method: raw.method };
    case 'desktop.capture':
      return typeof raw.window === 'number' && Number.isInteger(raw.window) && raw.window >= 0 && raw.window <= MAX_HANDLE ? { method: 'desktop.capture', window: raw.window } : null;
    case 'desktop.task': { const ok = id(); return ok ? { method: 'desktop.task', id: ok } : null; }
    case 'bridge.messages': { const ok = id(); return ok ? { method: 'bridge.messages', id: ok } : null; }
    case 'bridge.monitor':
      if (raw.after === undefined) return { method: 'bridge.monitor' };
      return typeof raw.after === 'number' && Number.isInteger(raw.after) && raw.after >= 0 && raw.after <= MAX_HANDLE ? { method: 'bridge.monitor', after: raw.after } : null;
    case 'bridge.sessions': { const workspace = windowsFolder(raw.workspace); return workspace ? { method: 'bridge.sessions', workspace } : null; }
    case 'bridge.register': {
      const workspace = windowsFolder(raw.workspace);
      if (!workspace || typeof raw.sessionId !== 'string' || !UUID.test(raw.sessionId)) return null;
      if (raw.title === undefined) return { method: 'bridge.register', sessionId: raw.sessionId.toLowerCase(), workspace };
      if (typeof raw.title !== 'string' || raw.title.length > MAX_SESSION_TITLE || CONTROL_CHARS.test(raw.title)) return null;
      const title = raw.title.trim();
      return { method: 'bridge.register', sessionId: raw.sessionId.toLowerCase(), workspace, ...(title ? { title } : {}) };
    }
    case 'bridge.watch': {
      const ok = id();
      if (!ok || (raw.stop !== undefined && !isBool(raw.stop))) return null;
      return raw.stop === true ? { method: 'bridge.watch', id: ok, stop: true } : { method: 'bridge.watch', id: ok };
    }
    case 'desktop.integrations': return refresh('desktop.integrations');
    case 'hub.health': return refresh('hub.health');
    case 'bridge.conversations': {
      if (raw.query !== undefined && (typeof raw.query !== 'string' || raw.query.length > 200)) return null;
      if (raw.platform !== undefined && !(BRIDGE_PLATFORMS as readonly unknown[]).includes(raw.platform)) return null;
      return { method: 'bridge.conversations', ...(typeof raw.query === 'string' && raw.query.trim() ? { query: raw.query.trim() } : {}), ...(raw.platform ? { platform: raw.platform as BridgePlatform } : {}) };
    }
    default: return undefined;
  }
}

// ---- owner commands (daemon CLI) -------------------------------------------------------------------------------------------------------

export type DesktopControl =
  | { method: 'desktop-stop'; reason?: string }   // cli.js desktop-stop [reason]
  | { method: 'desktop-resume' }                  // cli.js desktop-resume
  | { method: 'desktop-approve'; id: string }     // cli.js desktop-approve <uuid>
  | { method: 'desktop-deny'; id: string }        // cli.js desktop-deny <uuid>
  | { method: 'dev-mode-off' }                    // cli.js dev-mode off, at once
  | { method: 'dev-mode-on'; hours: number }      // only the length: the main process asks the owner for the folder and the consent (electron/dev-mode.ts), then runs cli.js dev-mode on
  | { method: 'remote-link-off' }                 // cli.js remote-link off, at once: this PC leaves the relay's reach
  | { method: 'remote-link-on' }                  // the main process asks the owner in a native dialog (electron/remote-link.ts), then runs cli.js remote-link on
  | { method: 'approval-rules' }                  // cli.js desktop-grants: the standing approval rules
  | { method: 'approval-history' }                // cli.js desktop-history 100: what was approved and what ran, newest first
  | { method: 'approval-rule-revoke'; origin: RuleOrigin; reason: string }                     // cli.js desktop-revoke-grant, main window only
  | { method: 'approval-rule-expiry'; origin: RuleOrigin; reason: string; limit: RuleLimit }   // cli.js desktop-grant-expiry, main window only
  | { method: 'engine-restart' };                 // the main process restarts the local engine through its scheduled task, main window only
export type RuleOrigin = 'local' | 'remote';
/** The time limits the window offers for a standing rule, in hours, or none. */
export const RULE_LIMITS = [1, 24, 168, 720, 'never'] as const;
export type RuleLimit = (typeof RULE_LIMITS)[number];
/** A rule's reason as the engine wrote it: plain words, never something the command line could read as an option. */
const isRuleReason = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200 && !CONTROL_CHARS.test(value) && !value.startsWith('-') && !value.includes('--');
/** The permission requests (shared/permissions.ts) go through the same channel: the main process handles them, with native dialogs for everything that widens access. */
export type ControlRequest = 'halt' | 'resume' | DesktopControl | PermissionsControl;

export const MAX_STOP_REASON = 200;
/** The longest Developer Mode session the window may ask for (the daemon's own limit, src/developer-mode.ts MAX_DEVELOPER_HOURS). */
export const MAX_DEV_HOURS = 24;

/** Checks an owner command from the renderer. Anything else, including an approval id that is not a UUID, is refused (null). */
export function validateControl(value: unknown): ControlRequest | null {
  if (value === 'halt' || value === 'resume') return value;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const permissions = validatePermissionsControl(raw);
  if (permissions !== undefined) return permissions;
  switch (raw.method) {
    case 'desktop-resume': return { method: 'desktop-resume' };
    case 'dev-mode-off': return { method: 'dev-mode-off' };
    case 'remote-link-off': return { method: 'remote-link-off' };
    case 'remote-link-on': return { method: 'remote-link-on' };
    case 'dev-mode-on': return Number.isInteger(raw.hours) && (raw.hours as number) >= 1 && (raw.hours as number) <= MAX_DEV_HOURS ? { method: 'dev-mode-on', hours: raw.hours as number } : null;
    case 'desktop-stop': {
      if (raw.reason === undefined) return { method: 'desktop-stop' };
      if (typeof raw.reason !== 'string' || raw.reason.length > MAX_STOP_REASON || CONTROL_CHARS.test(raw.reason)) return null;
      const reason = raw.reason.trim();
      return reason ? { method: 'desktop-stop', reason } : { method: 'desktop-stop' };
    }
    case 'desktop-approve': case 'desktop-deny':
      return typeof raw.id === 'string' && UUID.test(raw.id) ? { method: raw.method, id: raw.id.toLowerCase() } : null;
    case 'approval-rules': return { method: 'approval-rules' };
    case 'approval-history': return { method: 'approval-history' };
    case 'engine-restart': return { method: 'engine-restart' };
    case 'approval-rule-revoke':
      return (raw.origin === 'local' || raw.origin === 'remote') && isRuleReason(raw.reason) ? { method: 'approval-rule-revoke', origin: raw.origin, reason: raw.reason } : null;
    case 'approval-rule-expiry':
      return (raw.origin === 'local' || raw.origin === 'remote') && isRuleReason(raw.reason) && (RULE_LIMITS as readonly unknown[]).includes(raw.limit)
        ? { method: 'approval-rule-expiry', origin: raw.origin, reason: raw.reason, limit: raw.limit as RuleLimit } : null;
    default: return null;
  }
}

// ---- answers ---------------------------------------------------------------------------------------------------------------------------

type Obj = Record<string, unknown>;
const isObject = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const strOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
/** A whole number that is not negative (a sequence number, a cursor, a message id, a count). */
const count = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value : []).filter((entry): entry is string => typeof entry === 'string');
const need = (value: unknown, tool: string): Obj => { if (!isObject(value)) throw new Error(`The daemon answered ${tool} with something this window does not understand.`); return value; };

/**
 * Windows PowerShell 5.1 writes an empty list as {} and a one-element list as the element itself. The daemon already corrects this for
 * the lists it knows, and the window reads every list the same way again: a list stays a list, {} is empty, one object is a list of one.
 */
export function list(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return isObject(value) && Object.keys(value).length > 0 ? [value] : [];
}
const objects = (value: unknown): Obj[] => list(value).filter(isObject);

export interface Rect { x: number; y: number; width: number; height: number }
/** A rectangle as the daemon writes it ({x, y, width, height}) or as the host writes it ([x, y, width, height]). */
export function parseRect(value: unknown): Rect | null {
  const [x, y, width, height] = Array.isArray(value) ? value.map(Number) : isObject(value) ? [value.x, value.y, value.width, value.height].map(Number) : [];
  return [x, y, width, height].every((part) => typeof part === 'number' && Number.isFinite(part)) ? { x: x!, y: y!, width: width!, height: height! } : null;
}

export const TIERS = ['observe', 'interact', 'manage'] as const;
export type Tier = (typeof TIERS)[number];
const tier = (value: unknown): Tier | null => ((TIERS as readonly unknown[]).includes(value) ? (value as Tier) : null);

// desktop_status

export interface StopState { stopped: boolean; at: string | null; by: string | null; reason: string | null }
export interface Approval { id: string; origin: string; action: string; detail: string; status: string; createdAt: string; decidedAt: string | null }
export interface HostAction { action: string; count: number; errors: number; lastMs: number | null; p50Ms: number | null; p95Ms: number | null; maxMs: number | null }
export interface HostState { running: boolean; pid: number | null; elevated: boolean | null; starts: number; restarts: number; lastStartupMs: number | null; lastError: string | null; actions: HostAction[] }
export interface DesktopStatus {
  /** False when the owner can inspect safety state but no desktop host is available. */
  controlAvailable?: boolean;
  restartRequired?: boolean;
  host: HostState; imageBudget: number | null;
  /** null: this daemon does not report the stop (no desktop configuration). */
  stop: StopState | null;
  tiers: { app: string; tier: Tier | null }[];
  /** null: not reported (only the PC connection gets the pending approvals). */
  pendingApprovals: Approval[] | null;
}

export function parseStop(value: unknown): StopState | null {
  if (!isObject(value) || !isBool(value.stopped)) return null;
  return { stopped: value.stopped, at: strOrNull(value.at), by: strOrNull(value.by), reason: strOrNull(value.reason) || null };
}

export function parseApproval(value: unknown): Approval | null {
  if (!isObject(value)) return null;
  const id = str(value.id); const createdAt = str(value.createdAt);
  if (!id || !UUID.test(id) || !createdAt) return null;
  return { id, origin: str(value.origin) ?? 'unknown', action: str(value.action) ?? '', detail: str(value.detail) ?? '', status: str(value.status) ?? 'unknown', createdAt, decidedAt: strOrNull(value.decidedAt) };
}

/** approvals_pending: the requests waiting for the owner, as the daemon's approval store lists them (the one list every approval window reads). */
export interface PendingApprovals { pendingApprovals: Approval[] }

export function parsePendingApprovals(value: unknown): PendingApprovals {
  const raw = need(value, 'approvals_pending');
  if (!('pendingApprovals' in raw)) throw new Error('The daemon answered approvals_pending without the list of waiting requests.');
  return { pendingApprovals: objects(raw.pendingApprovals).map(parseApproval).filter((item): item is Approval => item !== null) };
}

export function parseDesktopStatus(value: unknown): DesktopStatus {
  const raw = need(value, 'desktop_status');
  const host = isObject(raw.host) ? raw.host : {};
  const actions = isObject(host.actions) ? Object.entries(host.actions).flatMap(([action, stats]) => (isObject(stats)
    ? [{ action, count: num(stats.count) ?? 0, errors: num(stats.errors) ?? 0, lastMs: num(stats.lastMs), p50Ms: num(stats.p50Ms), p95Ms: num(stats.p95Ms), maxMs: num(stats.maxMs) }] : [])) : [];
  return {
    host: { running: host.running === true, pid: num(host.pid), elevated: isBool(host.elevated) ? host.elevated : null, starts: num(host.starts) ?? 0, restarts: num(host.restarts) ?? 0,
      lastStartupMs: num(host.lastStartupMs), lastError: strOrNull(host.lastError), actions: actions.sort((a, b) => a.action.localeCompare(b.action)) },
    imageBudget: num(raw.imageBudget),
    ...(isBool(raw.controlAvailable) ? { controlAvailable: raw.controlAvailable } : {}),
    ...(isBool(raw.restartRequired) ? { restartRequired: raw.restartRequired } : {}),
    stop: parseStop(raw.stop),
    tiers: isObject(raw.tiers) ? Object.entries(raw.tiers).map(([app, level]) => ({ app, tier: tier(level) })) : [],
    pendingApprovals: 'pendingApprovals' in raw ? objects(raw.pendingApprovals).map(parseApproval).filter((item): item is Approval => item !== null) : null,
  };
}

// desktop_displays

export interface DisplayInfo { index: number; primary: boolean; name: string; scale: number | null; bounds: Rect | null; workArea: Rect | null }
export interface DisplaysInfo { displays: DisplayInfo[]; virtual: Rect | null }

export function parseDisplays(value: unknown): DisplaysInfo {
  const raw = need(value, 'desktop_displays');
  return {
    virtual: parseRect(raw.virtual),
    displays: objects(raw.displays).flatMap((item) => (num(item.index) === null ? [] : [{ index: num(item.index)!, primary: item.primary === true, name: str(item.name) ?? '',
      scale: num(item.scale), bounds: parseRect(item.bounds), workArea: parseRect(item.workArea) }])),
  };
}

// desktop_apps

export interface AppWindow { handle: number; title: string; app: string; pid: number | null; minimized: boolean; maximized: boolean; foreground: boolean; display: number | null; bounds: Rect | null; owner: number | null }
export interface PermittedApp { app: string; tier: Tier | null; launchPath: string | null; running: number; windows: AppWindow[] }
export interface AppsInfo { apps: PermittedApp[] }

export function parseWindow(value: unknown): AppWindow | null {
  if (!isObject(value)) return null;
  const handle = num(value.handle);
  if (handle === null || !Number.isInteger(handle) || handle < 0) return null;
  const display = num(value.display);
  return { handle, title: str(value.title) ?? '', app: (str(value.app) ?? '').toLowerCase(), pid: num(value.pid), minimized: value.minimized === true, maximized: value.maximized === true,
    foreground: value.foreground === true, display: display !== null && display >= 0 ? display : null, bounds: parseRect(value.bounds), owner: num(value.owner) };
}

export function parseApps(value: unknown): AppsInfo {
  const raw = need(value, 'desktop_apps');
  const windows = objects(raw.windows).map(parseWindow).filter((item): item is AppWindow => item !== null);
  const tiers = isObject(raw.tiers) ? raw.tiers : {};
  return {
    apps: objects(raw.apps).flatMap((item) => {
      const app = str(item.app)?.toLowerCase();
      if (!app) return [];
      return [{ app, tier: tier(tiers[app]), launchPath: strOrNull(item.launchPath), running: num(item.running) ?? 0, windows: windows.filter((window) => window.app === app) }];
    }),
  };
}

// desktop_capture

export interface WindowPicture { captureId: string | null; source: string; width: number; height: number; mimeType: 'image/png' | 'image/jpeg'; data: string; masked: string | null; untrusted: boolean }
export interface ToolBlock { type: string; text?: string; data?: string; mimeType?: string }
export const MAX_PICTURE_CHARS = 700_000;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** The picture is shown as an image only: the type must be PNG or JPEG and the data plain base64, so the data URL built from it cannot be anything else. */
export function parseWindowPicture(blocks: ToolBlock[]): WindowPicture {
  const image = blocks.find((block) => block.type === 'image');
  if (!image || (image.mimeType !== 'image/png' && image.mimeType !== 'image/jpeg') || typeof image.data !== 'string' || image.data.length === 0
    || image.data.length > MAX_PICTURE_CHARS || !BASE64.test(image.data)) throw new Error('The daemon did not return a picture this window can show.');
  let meta: Obj = {};
  const text = blocks.find((block) => block.type === 'text' && typeof block.text === 'string')?.text;
  try { const parsed: unknown = text ? JSON.parse(text) : {}; if (isObject(parsed)) meta = parsed; } catch { /* the picture is still shown; its description is missing */ }
  const picture = isObject(meta.picture) ? meta.picture : {};
  return { captureId: strOrNull(meta.captureId), source: str(meta.source) ?? '', width: num(picture.width) ?? 0, height: num(picture.height) ?? 0, mimeType: image.mimeType, data: image.data,
    masked: strOrNull(meta.masked), untrusted: meta.contentTrust === 'untrusted' };
}

// desktop_task_status

export const DESKTOP_TASK_STATUSES = ['running', 'waiting_approval', 'succeeded', 'failed', 'cancelled', 'stopped', 'interrupted'] as const;
export interface DesktopTaskSummary { taskId: string; title: string; status: string; steps: number; nextStep: number; createdAt: string; updatedAt: string; finishedAt: string | null }
export interface Expectation { index: number; type: string; passed: boolean; detail: string; checks: number }
export interface EvidenceItem { kind: string; reason: string; captureId: string | null; window: number | null; tool: string | null; error: string | null; at: string | null }
export interface TaskStep {
  index: number; id: string | null; tool: string; status: string; attempts: number; startedAt: string | null; durationMs: number | null; error: string | null; approvalId: string | null;
  expectations: Expectation[]; evidence: EvidenceItem[]; auditIds: number[]; result: string | null;
}
export interface DesktopTaskReport {
  taskId: string; title: string; status: string; next: string; done: number; total: number; error: string | null;
  waitingFor: { approvalId: string; step: number | null; tool: string | null; approvalStatus: string } | null;
  createdAt: string; updatedAt: string; finishedAt: string | null; steps: TaskStep[]; untrusted: boolean;
}

export function parseDesktopTasks(value: unknown): DesktopTaskSummary[] {
  const raw = need(value, 'desktop_task_status');
  if (!Array.isArray(raw.tasks) && !isObject(raw.tasks)) throw new Error('The daemon answered desktop_task_status without a task list.');
  return objects(raw.tasks).flatMap((item) => {
    const taskId = str(item.taskId); const createdAt = str(item.createdAt);
    if (!taskId || !UUID.test(taskId) || !createdAt) return [];
    return [{ taskId, title: str(item.title) ?? '', status: str(item.status) ?? 'unknown', steps: num(item.steps) ?? 0, nextStep: num(item.nextStep) ?? 0, createdAt,
      updatedAt: str(item.updatedAt) ?? createdAt, finishedAt: strOrNull(item.finishedAt) }];
  });
}

export function parseDesktopTask(value: unknown): DesktopTaskReport {
  const raw = need(value, 'desktop_task_status');
  const taskId = str(raw.taskId); const createdAt = str(raw.createdAt);
  if (!taskId || !UUID.test(taskId) || !createdAt) throw new Error('The daemon answered desktop_task_status with a report this window does not understand.');
  const progress = isObject(raw.progress) ? raw.progress : {};
  const waiting = isObject(raw.waitingFor) && str(raw.waitingFor.approvalId) ? raw.waitingFor : null;
  return {
    taskId, title: str(raw.title) ?? '', status: str(raw.status) ?? 'unknown', next: str(raw.next) ?? '', done: num(progress.done) ?? 0, total: num(progress.total) ?? 0, error: strOrNull(raw.error),
    waitingFor: waiting ? { approvalId: String(waiting.approvalId), step: num(waiting.step), tool: strOrNull(waiting.tool), approvalStatus: str(waiting.approvalStatus) ?? 'unknown' } : null,
    createdAt, updatedAt: str(raw.updatedAt) ?? createdAt, finishedAt: strOrNull(raw.finishedAt), untrusted: raw.contentTrust === 'untrusted',
    steps: objects(raw.steps).flatMap((step) => (num(step.index) === null || !str(step.tool) ? [] : [{
      index: num(step.index)!, id: strOrNull(step.id), tool: String(step.tool), status: str(step.status) ?? 'unknown', attempts: num(step.attempts) ?? 0, startedAt: strOrNull(step.startedAt),
      durationMs: num(step.durationMs), error: strOrNull(step.error), approvalId: strOrNull(step.approvalId),
      expectations: objects(step.expectations).map((item) => ({ index: num(item.index) ?? 0, type: str(item.type) ?? '', passed: item.passed === true, detail: str(item.detail) ?? '', checks: num(item.checks) ?? 0 })),
      evidence: objects(step.evidence).map((item) => ({ kind: str(item.kind) ?? '', reason: str(item.reason) ?? '', captureId: strOrNull(item.captureId), window: num(item.window), tool: strOrNull(item.tool),
        error: strOrNull(item.error), at: strOrNull(item.at) })),
      auditIds: list(step.auditIds).filter((item): item is number => typeof item === 'number'),
      result: typeof step.result === 'string' ? step.result : step.result === undefined || step.result === null ? null : JSON.stringify(step.result),
    }])),
  };
}

// desktop_integrations

export const ROUTE_STATUSES = ['VERIFIED', 'PARTLY VERIFIED', 'FAILED', 'NOT VERIFIED'] as const;
export type RouteStatus = (typeof ROUTE_STATUSES)[number];
/** A status the window does not know is shown as NOT VERIFIED: support is never claimed without a recorded test. */
const routeStatus = (value: unknown): RouteStatus => ((ROUTE_STATUSES as readonly unknown[]).includes(value) ? (value as RouteStatus) : 'NOT VERIFIED');
const triState = (value: unknown): boolean | 'unknown' => (isBool(value) ? value : 'unknown');

export interface IntegrationRoute { route: string; order: number; mechanism: string; available: boolean; availability: string; status: RouteStatus; passed: string[]; failed: string[] }
export interface IntegrationApp {
  id: string; name: string; installed: boolean | 'unknown'; running: boolean | 'unknown'; permitted: boolean; denied: boolean; localTier: Tier | null; remoteTier: Tier | null;
  hubServers: string[]; routes: IntegrationRoute[]; recommended: { route: string; status: RouteStatus; label: string } | null; recommendation: string; notes: string[];
}
export interface IntegrationsReport { checkedAt: string | null; desktopStopped: boolean; notice: string; apps: IntegrationApp[] }

export function parseIntegrations(value: unknown): IntegrationsReport {
  const raw = need(value, 'desktop_integrations');
  return {
    checkedAt: strOrNull(raw.checkedAt), desktopStopped: raw.desktopStopped === true, notice: str(raw.notice) ?? '',
    apps: objects(raw.apps).flatMap((app) => {
      const id = str(app.id); if (!id) return [];
      const use = isObject(app.computerUse) ? app.computerUse : {};
      const recommended = isObject(app.recommended) && str(app.recommended.route) ? { route: String(app.recommended.route), status: routeStatus(app.recommended.status), label: str(app.recommended.label) ?? '' } : null;
      return [{
        id, name: str(app.name) ?? id, installed: triState(app.installed), running: triState(app.running), permitted: use.permitted === true, denied: use.denied === true,
        localTier: tier(use.localTier), remoteTier: tier(use.remoteTier), hubServers: objects(app.hubServers).map((server) => str(server.name)).filter((name): name is string => Boolean(name)),
        routes: objects(app.routes).flatMap((route) => (str(route.route) ? [{ route: String(route.route), order: num(route.order) ?? 0, mechanism: str(route.mechanism) ?? '', available: route.available === true,
          availability: str(route.availability) ?? '', status: routeStatus(route.status), passed: strings(route.passed), failed: strings(route.failed) }] : [])).sort((a, b) => a.order - b.order),
        recommended, recommendation: str(app.recommendation) ?? '', notes: strings(app.notes),
      }];
    }),
  };
}

// mcp_hub_status

export interface HubServerHealth {
  name: string; transport: string; reachable: boolean; toolCount: number | null; permittedAdvertised: number | null; missingTools: string[]; latencyMs: number | null;
  coldStart: boolean; lastError: string | null; checkedAt: string | null; lastHealthyAt: string | null;
}
export interface HubHealthReport { servers: HubServerHealth[]; checkedAt: string | null; cached: boolean; cacheSeconds: number | null; notes: string[] }

export function parseHubHealth(value: unknown): HubHealthReport {
  const raw = need(value, 'mcp_hub_status');
  return {
    checkedAt: strOrNull(raw.checkedAt), cached: raw.cached === true, cacheSeconds: num(raw.cacheSeconds), notes: strings(raw.notes),
    servers: objects(raw.servers).flatMap((server) => (str(server.name) ? [{
      name: String(server.name), transport: str(server.transport) ?? 'unknown', reachable: server.reachable === true, toolCount: num(server.toolCount), permittedAdvertised: num(server.permittedAdvertised),
      missingTools: strings(server.missingTools), latencyMs: num(server.latencyMs), coldStart: server.coldStart === true, lastError: strOrNull(server.lastError),
      checkedAt: strOrNull(server.checkedAt), lastHealthyAt: strOrNull(server.lastHealthyAt),
    }] : [])),
  };
}

// bridge_status, bridge_conversations, bridge_messages

export interface BridgeWebChannel { platform: BridgePlatform; enabled: boolean; profileExists: boolean; note: string }
export const MONITOR_SOURCES = ['claude-code', 'connector', 'web'] as const;
export type MonitorSource = (typeof MONITOR_SOURCES)[number];
export interface BridgeStatus {
  claudeCode: { enabled: boolean; installed: boolean; mode: string };
  web: BridgeWebChannel[]; headless: boolean; limits: { messageCharacters: number | null; minActionDelayMs: number | null; responseTimeoutMs: number | null };
  /** The connector route for ordinary conversations; null when this daemon does not report it. */
  connector: { enabled: boolean; how: string } | null;
  /** Live monitoring; null when this daemon does not report it. `watched` is null when the count is missing. */
  monitoring: { available: boolean; readOnly: boolean; sources: MonitorSource[]; watched: number | null } | null;
}
export interface Conversation {
  id: string; platform: string; channel: string; externalId: string; url: string | null; title: string | null; project: string | null; workspace: string | null;
  status: string; messageCount: number; createdAt: string; updatedAt: string; lastSeenAt: string | null;
}
export interface BridgeMessage { id: number; direction: string; role: string; text: string; at: string }
export interface ConversationMessages { conversation: Conversation; messages: BridgeMessage[]; untrusted: boolean }

export function parseBridgeStatus(value: unknown): BridgeStatus {
  const raw = need(value, 'bridge_status');
  const claude = isObject(raw.claudeCode) ? raw.claudeCode : {};
  const web = isObject(raw.web) ? raw.web : {};
  const limits = isObject(raw.limits) ? raw.limits : {};
  const monitoring = isObject(raw.monitoring) ? raw.monitoring : null;
  const sources = monitoring && isObject(monitoring.sources) ? monitoring.sources : {};
  return {
    claudeCode: { enabled: claude.enabled === true, installed: claude.installed === true, mode: str(claude.mode) ?? '' },
    web: BRIDGE_PLATFORMS.flatMap((platform) => { const entry = web[platform]; return isObject(entry) ? [{ platform, enabled: entry.enabled === true, profileExists: entry.profileExists === true, note: str(entry.note) ?? '' }] : []; }),
    headless: raw.headless === true,
    limits: { messageCharacters: num(limits.messageCharacters), minActionDelayMs: num(limits.minActionDelayMs), responseTimeoutMs: num(limits.responseTimeoutMs) },
    connector: isObject(raw.connector) ? { enabled: raw.connector.enabled === true, how: (str(raw.connector.how) ?? '').slice(0, 600) } : null,
    monitoring: monitoring ? { available: monitoring.available === true, readOnly: monitoring.readOnly === true, sources: MONITOR_SOURCES.filter((source) => source in sources), watched: count(monitoring.watched) } : null,
  };
}

export function parseConversation(value: unknown): Conversation | null {
  if (!isObject(value)) return null;
  const id = str(value.id); const createdAt = str(value.createdAt); const platform = str(value.platform);
  if (!id || !UUID.test(id) || !createdAt || !platform) return null;
  return { id, platform, channel: str(value.channel) ?? '', externalId: str(value.externalId) ?? '', url: strOrNull(value.url), title: strOrNull(value.title), project: strOrNull(value.project),
    workspace: strOrNull(value.workspace), status: str(value.status) ?? '', messageCount: num(value.messageCount) ?? 0, createdAt, updatedAt: str(value.updatedAt) ?? createdAt, lastSeenAt: strOrNull(value.lastSeenAt) };
}

export function parseConversations(value: unknown): Conversation[] {
  const raw = need(value, 'bridge_conversations');
  if (!Array.isArray(raw.conversations) && !isObject(raw.conversations)) throw new Error('The daemon answered bridge_conversations without a list.');
  return objects(raw.conversations).map(parseConversation).filter((item): item is Conversation => item !== null);
}

export function parseConversationMessages(value: unknown): ConversationMessages {
  const raw = need(value, 'bridge_messages');
  const conversation = parseConversation(raw.conversation);
  if (!conversation) throw new Error('The daemon answered bridge_messages with a conversation this window does not understand.');
  return {
    conversation, untrusted: raw.contentTrust === 'untrusted',
    messages: objects(raw.messages).flatMap((item) => (num(item.id) === null || typeof item.text !== 'string' ? [] : [{ id: num(item.id)!, direction: str(item.direction) ?? '', role: str(item.role) ?? '', text: item.text, at: str(item.at) ?? '' }])),
  };
}

// bridge_monitor, bridge_watch, bridge_sessions, bridge_register

/** The states and event types the daemon documents. A word it adds later is kept as it is and shown as its own word. */
export const MONITOR_STATES = ['idle', 'running', 'waiting', 'waiting_approval', 'completed', 'failed', 'interrupted', 'stalled'] as const;
export const MONITOR_EVENT_TYPES = ['watch', 'message', 'progress', 'state', 'error', 'handoff'] as const;
/** Events asked for per poll, and the most the window keeps (the daemon's own maximum for one answer). */
export const MONITOR_EVENT_LIMIT = 200;
/** Sessions asked for per folder. */
export const SESSION_LIMIT = 50;

export interface Monitor {
  conversationId: string; source: string; active: boolean; state: string; detail: string | null; pendingTool: string | null; pendingSince: string | null;
  startedAt: string | null; updatedAt: string | null; lastActivityAt: string | null; lastEventSeq: number | null; title: string | null; platform: string | null; channel: string | null;
}
export interface MonitorEvent { seq: number; conversationId: string; type: string; state: string | null; summary: string; messageId: number | null; at: string | null }
export interface Handoff {
  handoffId: string; conversationId: string | null; sourceConversationId: string | null; workId: string | null; instruction: string; status: string; jobId: string | null;
  responseMessageId: number | null; error: string | null; createdAt: string | null; updatedAt: string | null;
}
export interface MonitorReport {
  monitors: Monitor[];
  /** Oldest first, each sequence number once. */
  events: MonitorEvent[];
  /** The number to pass as `after` next time; null when the daemon sent none. */
  cursor: number | null;
  handoffs: Handoff[]; readOnly: boolean; untrusted: boolean;
}
export interface WatchResult { monitor: Monitor }
export interface ClaudeSession { sessionId: string; title: string | null; modifiedAt: string | null; sizeBytes: number | null; conversationId: string | null; monitored: boolean }
export interface SessionList { workspace: string; sessions: ClaudeSession[] }

const uuidOrNull = (value: unknown): string | null => (typeof value === 'string' && UUID.test(value) ? value : null);
/** Text from a conversation or from the daemon about one: kept as plain text, cut to what the daemon itself promises at most. */
const shortText = (value: unknown, max: number): string | null => (typeof value === 'string' && value.length > 0 ? value.slice(0, max) : null);

export function parseMonitor(value: unknown): Monitor | null {
  if (!isObject(value)) return null;
  const conversationId = uuidOrNull(value.conversationId);
  if (!conversationId) return null;
  return {
    conversationId, source: str(value.source) ?? '', active: value.active === true, state: str(value.state) || 'unknown', detail: shortText(value.detail, 400), pendingTool: shortText(value.pendingTool, 120),
    pendingSince: strOrNull(value.pendingSince), startedAt: strOrNull(value.startedAt), updatedAt: strOrNull(value.updatedAt), lastActivityAt: strOrNull(value.lastActivityAt),
    lastEventSeq: count(value.lastEventSeq), title: shortText(value.title, 200), platform: strOrNull(value.platform), channel: strOrNull(value.channel),
  };
}

export function parseMonitorEvent(value: unknown): MonitorEvent | null {
  if (!isObject(value)) return null;
  const seq = count(value.seq); const conversationId = uuidOrNull(value.conversationId);
  if (seq === null || seq < 1 || !conversationId || typeof value.summary !== 'string') return null;
  return { seq, conversationId, type: str(value.type) || 'unknown', state: str(value.state) || null, summary: value.summary.slice(0, 400), messageId: count(value.messageId), at: strOrNull(value.at) };
}

export function parseHandoff(value: unknown): Handoff | null {
  if (!isObject(value)) return null;
  const handoffId = uuidOrNull(value.handoffId);
  if (!handoffId) return null;
  return {
    handoffId, conversationId: uuidOrNull(value.conversationId), sourceConversationId: uuidOrNull(value.sourceConversationId), workId: uuidOrNull(value.workId),
    instruction: (str(value.instruction) ?? '').slice(0, 400), status: str(value.status) || 'unknown', jobId: uuidOrNull(value.jobId), responseMessageId: count(value.responseMessageId),
    error: shortText(value.error, 400), createdAt: strOrNull(value.createdAt), updatedAt: strOrNull(value.updatedAt),
  };
}

export function parseMonitorReport(value: unknown): MonitorReport {
  const raw = need(value, 'bridge_monitor');
  if (!Array.isArray(raw.monitors) && !isObject(raw.monitors)) throw new Error('The daemon answered bridge_monitor without a list of monitored conversations.');
  // One event per sequence number, oldest first, whatever order the answer came in.
  const bySeq = new Map<number, MonitorEvent>();
  for (const event of objects(raw.events).map(parseMonitorEvent)) if (event && !bySeq.has(event.seq)) bySeq.set(event.seq, event);
  return {
    monitors: objects(raw.monitors).map(parseMonitor).filter((item): item is Monitor => item !== null),
    events: [...bySeq.values()].sort((a, b) => a.seq - b.seq),
    cursor: count(raw.cursor),
    handoffs: objects(raw.handoffs).map(parseHandoff).filter((item): item is Handoff => item !== null),
    readOnly: raw.readOnly === true, untrusted: raw.contentTrust === 'untrusted',
  };
}

export function parseWatch(value: unknown): WatchResult {
  const monitor = parseMonitor(need(value, 'bridge_watch').monitor);
  if (!monitor) throw new Error('The daemon answered bridge_watch without the state of the monitoring.');
  return { monitor };
}

export function parseSessions(value: unknown): SessionList {
  const raw = need(value, 'bridge_sessions');
  const workspace = str(raw.workspace);
  if (!workspace || (!Array.isArray(raw.sessions) && !isObject(raw.sessions))) throw new Error('The daemon answered bridge_sessions without a folder and a list of sessions.');
  return {
    workspace: workspace.slice(0, MAX_WORKSPACE_PATH),
    sessions: objects(raw.sessions).flatMap((item) => {
      const sessionId = uuidOrNull(item.sessionId);
      const size = num(item.sizeBytes);
      return sessionId ? [{ sessionId, title: shortText(item.title, MAX_SESSION_TITLE), modifiedAt: strOrNull(item.modifiedAt), sizeBytes: size !== null && size >= 0 ? size : null,
        conversationId: uuidOrNull(item.conversationId), monitored: item.monitored === true }] : [];
    }),
  };
}

export function parseRegistered(value: unknown): Conversation {
  const conversation = parseConversation(need(value, 'bridge_register'));
  if (!conversation) throw new Error('The daemon answered bridge_register with a conversation this window does not understand.');
  return conversation;
}

/** The daemon's tool errors arrive as {"error": "..."}; show the sentence, not the JSON. */
export function readableError(message: string): string {
  try { const parsed: unknown = JSON.parse(message); if (isObject(parsed) && typeof parsed.error === 'string') return parsed.error.slice(0, 400); } catch { /* not JSON: use it as it is */ }
  return message.slice(0, 400);
}
