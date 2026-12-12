// Contracts shared by the Electron main process and the renderer. The daemon never imports this package: the daemon's own
// definition is src/events.ts (version 1), and the UI re-validates everything it receives at runtime instead of trusting it.

import type { ApiMethod, ApiReply, ApiRequest, ApiResults } from './api.js';
import type { ControlRequest } from './desktop-api.js';
import type { DaemonDiagnostics } from './diagnostics.js';
import { DEFAULT_VOICE, parseVoiceSettings, type VoiceBridge, type VoiceSettings } from './voice.js';

export const EVENT_VERSION = 1;

export const JOB_KINDS = ['verify_file', 'copy_file', 'browser_task', 'agent_task', 'command_task', 'code_task', 'computer_task', 'git_task', 'bridge_task'] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export const JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export type JobOrigin = 'local' | 'remote';

export type PermissionsSource = 'config' | 'approved' | 'lockdown';
export interface PermissionsInfo {
  source: PermissionsSource;
  digest?: string;
  approvedAt?: string;
  error?: string;
  lockdown?: boolean;
  /** Local desktop control as it runs: allowed apps, running with a current policy, an approved change waiting for a local restart. */
  desktop?: { apps: number; running: boolean; restartRequired: boolean };
}

export type AgentEvent =
  | { type: 'daemon.started'; at: string; pid: number }
  | { type: 'daemon.stopping'; at: string }
  | { type: 'task.started'; at: string; id: string; kind: JobKind; origin: JobOrigin; attempt: number }
  | { type: 'task.finished'; at: string; id: string; kind: JobKind; status: JobStatus }
  | { type: 'task.requeued'; at: string; id: string; kind: JobKind; status: JobStatus; reason: string }
  | { type: 'halt.changed'; at: string; halted: boolean }
  | { type: 'relay.changed'; at: string; connected: boolean }
  | { type: 'permissions.changed'; at: string; source: PermissionsSource; digest?: string; error?: string; lockdown?: boolean }
  // Session runs and requests waiting for the owner (src/events.ts, added 2026-11-26): what the live monitor shows.
  | ({ type: 'run.started'; at: string; id: string; sessionId: string; origin: JobOrigin; command: string; workspace: string; detail: string } & RunContext & { via?: RunVia })
  | { type: 'run.output'; at: string; id: string; tail: string }
  | { type: 'run.finished'; at: string; id: string; status: RunStatus; exitCode: number | null; durationMs: number }
  | ({ type: 'approval.requested'; at: string; id: string; origin: JobOrigin; action: string; detail: string } & RunContext & { sessionId?: string; reasons?: string[]; standing?: boolean });

/** What a run or a request belongs to (src/events.ts, added 2026-11-27): the folder's name, the session label a client may set to the conversation's name, the work item's title. */
export interface RunContext { project?: string; label?: string; work?: string }
/** How a script got to run: at once, after the owner approved it, or under an approval of that kind given earlier. */
export type RunVia = 'direct' | 'approved' | 'standing' | 'developer';
const RUN_VIAS: readonly RunVia[] = ['direct', 'approved', 'standing', 'developer'];

export const RUN_STATUSES = ['succeeded', 'failed', 'timeout', 'cancelled'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

const isString = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length < 2_000;
const isKind = (value: unknown): value is JobKind => (JOB_KINDS as readonly unknown[]).includes(value);
const isStatus = (value: unknown): value is JobStatus => (JOB_STATUSES as readonly unknown[]).includes(value);
const isRunStatus = (value: unknown): value is RunStatus => (RUN_STATUSES as readonly unknown[]).includes(value);
const isOrigin = (value: unknown): value is JobOrigin => value === 'local' || value === 'remote';
/** Free text of an event (a script, the end of an output): may be empty, never longer than the daemon's limit with some room. */
const isText = (value: unknown): value is string => typeof value === 'string' && value.length <= 4_000;
/** An optional short label (project, conversation, work item): kept when it is a short non-empty string, otherwise left out. */
const optLabel = (value: unknown): string | undefined => (typeof value === 'string' && value.trim().length > 0 && value.length <= 300 ? value.trim() : undefined);
function contextOf(raw: Record<string, unknown>): RunContext {
  const project = optLabel(raw.project); const label = optLabel(raw.label); const work = optLabel(raw.work);
  return { ...(project ? { project } : {}), ...(label ? { label } : {}), ...(work ? { work } : {}) };
}

/** Returns a validated event, or null for anything unknown, malformed or from a future version. */
export function parseAgentEvent(value: unknown): AgentEvent | null {
  if (value === null || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (!isString(raw.at) || Number.isNaN(Date.parse(raw.at))) return null;
  const at = raw.at;
  switch (raw.type) {
    case 'daemon.started': return typeof raw.pid === 'number' && Number.isInteger(raw.pid) ? { type: 'daemon.started', at, pid: raw.pid } : null;
    case 'daemon.stopping': return { type: 'daemon.stopping', at };
    case 'task.started':
      return isString(raw.id) && isKind(raw.kind) && (raw.origin === 'local' || raw.origin === 'remote') && typeof raw.attempt === 'number'
        ? { type: 'task.started', at, id: raw.id, kind: raw.kind, origin: raw.origin, attempt: raw.attempt } : null;
    case 'task.finished':
      return isString(raw.id) && isKind(raw.kind) && isStatus(raw.status) ? { type: 'task.finished', at, id: raw.id, kind: raw.kind, status: raw.status } : null;
    case 'task.requeued':
      return isString(raw.id) && isKind(raw.kind) && isStatus(raw.status) && isString(raw.reason)
        ? { type: 'task.requeued', at, id: raw.id, kind: raw.kind, status: raw.status, reason: raw.reason } : null;
    case 'halt.changed': return typeof raw.halted === 'boolean' ? { type: 'halt.changed', at, halted: raw.halted } : null;
    case 'relay.changed': return typeof raw.connected === 'boolean' ? { type: 'relay.changed', at, connected: raw.connected } : null;
    case 'permissions.changed': {
      const source = raw.source === 'policy' ? 'approved' : raw.source;
      if (source !== 'config' && source !== 'approved' && source !== 'lockdown') return null;
      return {
        type: 'permissions.changed', at, source,
        ...(typeof raw.digest === 'string' && /^[a-f0-9]{64}$/.test(raw.digest) ? { digest: raw.digest } : {}),
        ...(typeof raw.error === 'string' && raw.error.length > 0 ? { error: raw.error.slice(0, 300) } : {}),
        ...(typeof raw.lockdown === 'boolean' ? { lockdown: raw.lockdown } : {}),
      };
    }
    case 'run.started':
      return isString(raw.id) && isString(raw.sessionId) && isOrigin(raw.origin) && isString(raw.command) && isText(raw.workspace) && isText(raw.detail)
        ? { type: 'run.started', at, id: raw.id, sessionId: raw.sessionId, origin: raw.origin, command: raw.command, workspace: raw.workspace, detail: raw.detail, ...contextOf(raw),
          ...((RUN_VIAS as readonly unknown[]).includes(raw.via) ? { via: raw.via as RunVia } : {}) } : null;
    case 'run.output': return isString(raw.id) && isText(raw.tail) ? { type: 'run.output', at, id: raw.id, tail: raw.tail } : null;
    case 'run.finished':
      return isString(raw.id) && isRunStatus(raw.status) && (raw.exitCode === null || typeof raw.exitCode === 'number') && typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs)
        ? { type: 'run.finished', at, id: raw.id, status: raw.status, exitCode: raw.exitCode, durationMs: raw.durationMs } : null;
    case 'approval.requested':
      return isString(raw.id) && isOrigin(raw.origin) && isString(raw.action) && isText(raw.detail)
        ? { type: 'approval.requested', at, id: raw.id, origin: raw.origin, action: raw.action, detail: raw.detail, ...contextOf(raw),
          ...(typeof raw.sessionId === 'string' && raw.sessionId.length < 100 ? { sessionId: raw.sessionId } : {}),
          ...(Array.isArray(raw.reasons) ? { reasons: raw.reasons.filter((reason): reason is string => typeof reason === 'string' && reason.length <= 200).slice(0, 8) } : {}),
          ...(typeof raw.standing === 'boolean' ? { standing: raw.standing } : {}) } : null;
    default: return null;
  }
}

/** The first message of the event stream. */
export interface HelloEvent { version: number; at: string; halted: boolean; tasks: Record<string, number> }

export function parseHello(value: unknown): HelloEvent | null {
  if (value === null || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.version !== 'number' || !isString(raw.at) || typeof raw.halted !== 'boolean') return null;
  const tasks: Record<string, number> = {};
  if (raw.tasks !== null && typeof raw.tasks === 'object') {
    for (const [key, count] of Object.entries(raw.tasks as Record<string, unknown>)) if (typeof count === 'number' && Number.isFinite(count)) tasks[key] = count;
  }
  return { version: raw.version, at: raw.at, halted: raw.halted, tasks };
}

/** What the daemon reports about itself through get_capabilities (only what the UI shows). */
export interface DaemonCapabilities {
  name: string;
  version: string;
  taskKinds: string[];
  engines: string[];
  commands: string[];
  hubServers: string[];
  computerUse: string[];
  interactiveFeatures: string[];
  attemptsPerTask: number;
}

export function parseCapabilities(value: unknown): DaemonCapabilities | null {
  if (value === null || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.name !== 'string' || typeof raw.version !== 'string') return null;
  const list = (item: unknown): string[] => (Array.isArray(item) ? item.filter((entry): entry is string => typeof entry === 'string') : []);
  const interactive = raw.interactive !== null && typeof raw.interactive === 'object' ? (raw.interactive as Record<string, unknown>) : {};
  const limits = raw.limits !== null && typeof raw.limits === 'object' ? (raw.limits as Record<string, unknown>) : {};
  return {
    name: raw.name, version: raw.version, taskKinds: list(raw.taskKinds), engines: list(raw.engines), commands: list(raw.commands), hubServers: list(raw.hubServers),
    computerUse: list(raw.computerUse), interactiveFeatures: list(interactive.features), attemptsPerTask: typeof limits.attemptsPerTask === 'number' ? limits.attemptsPerTask : 0,
  };
}

export type LinkState = 'unconfigured' | 'connecting' | 'online' | 'offline' | 'unauthorized';
export type RelayState = 'unknown' | 'connected' | 'disconnected';

export interface DaemonState {
  link: LinkState;
  /** Plain-language reason for unconfigured, offline and unauthorized. */
  detail?: string;
  eventVersion?: number;
  halted?: boolean;
  /** Task counts by status as the daemon last reported them (hello, then refreshed after task events). */
  counts: Record<string, number>;
  relay: RelayState;
  capabilities?: DaemonCapabilities;
  lastEventAt?: string;
  port?: number;
  configPath?: string;
  /** Which build this window is, which daemon answers, and what does not match (shared/diagnostics.ts). Filled by the main process from real sources, never constants. */
  diagnostics?: DaemonDiagnostics;
}

export interface FeedEntry { seq: number; event: AgentEvent }

/**
 * Adds an entry to a feed. A run sends the end of its output again and again while it works; only the latest of a run is kept, so a
 * long run cannot push the task events out of the feed.
 */
export function appendFeed(feed: readonly FeedEntry[], entry: FeedEntry, limit = 500): FeedEntry[] {
  const event = entry.event;
  const base = event.type === 'run.output' ? feed.filter((item) => !(item.event.type === 'run.output' && item.event.id === event.id)) : feed;
  return [...base.slice(-(limit - 1)), entry];
}

export const THEMES = ['system', 'light', 'dark'] as const;
export type ThemeChoice = (typeof THEMES)[number];
export const LANGUAGES = ['system', 'ar', 'en'] as const;
export type LanguageChoice = (typeof LANGUAGES)[number];

export type DockEdge = 'left' | 'right' | 'top' | 'bottom';
export type CompanionMode = 'compact' | 'expanded' | 'docked';
export const DOCK_EDGES: readonly DockEdge[] = ['left', 'right', 'top', 'bottom'];

/** The floating Mini & Pets companion. Position is remembered between runs; speak is spoken status through the Windows voices (no cloud). */
export interface CompanionSettings { enabled: boolean; speak: boolean; tray: boolean; x?: number; y?: number; docked: DockEdge | null }
export const NOTIFY_TONES = ['tik', 'tin', 'chime'] as const;
export type NotifyTone = (typeof NOTIFY_TONES)[number];
/** How often a request that is still waiting reminds the owner with the tone again; 0 plays it once. */
export const REMINDER_CHOICES = [0, 30, 60, 120, 300] as const;
/** Where the approval window opens when the owner has not dragged it yet. */
export const APPROVAL_PLACEMENTS = ['bottom-right', 'bottom-left', 'top-right', 'top-left', 'center'] as const;
export type ApprovalPlacement = (typeof APPROVAL_PLACEMENTS)[number];
/** compact: the request, its command and the buttons; detailed: also the project, conversation, reasons and the time it waited. */
export const APPROVAL_LAYOUTS = ['compact', 'detailed'] as const;
export type ApprovalLayout = (typeof APPROVAL_LAYOUTS)[number];
/** focus: the window comes to the front and stays above other windows; quiet: it appears without taking focus and keeps normal stacking. */
export const APPROVAL_NOTICES = ['focus', 'quiet'] as const;
export type ApprovalNotice = (typeof APPROVAL_NOTICES)[number];
/**
 * The countdown on a waiting request. When it ends the request is denied; the duration is fixed. Time running out can never approve:
 * an approval is only ever the owner's own click. (Up to 0.3.x the owner could choose "approve" here; that choice no longer exists.)
 */
export const APPROVAL_COUNTDOWN_SECONDS = 30;
/**
 * The approval window (the pop-up that asks the owner to approve or deny, separate from the live monitor): whether it opens by itself, the tone
 * and its volume, how often a waiting request reminds, where it opens (placement, or the spot the owner dragged it to: x, y), how it looks
 * (layout), how it appears (notice), and whether a request is denied by itself when its countdown ends (countdown).
 */
export interface NotificationSettings {
  popup: boolean; sound: boolean; tone: NotifyTone; volume: number; repeatSeconds: number;
  placement: ApprovalPlacement; layout: ApprovalLayout; notice: ApprovalNotice;
  countdown: { enabled: boolean };
  x?: number; y?: number;
}
export interface UiSettings { theme: ThemeChoice; language: LanguageChoice; companion: CompanionSettings; setup: SetupSettings; voice?: VoiceSettings; notifications?: NotificationSettings }
/** The setup wizard: when it was last completed (ISO time), or null before the first completion. */
export interface SetupSettings { completedAt: string | null }
export const DEFAULT_COMPANION: CompanionSettings = { enabled: true, speak: false, tray: true, docked: null };
export const DEFAULT_NOTIFICATIONS: NotificationSettings = {
  popup: true, sound: true, tone: 'tik', volume: 0.5, repeatSeconds: 60,
  placement: 'top-right', layout: 'detailed', notice: 'focus', countdown: { enabled: false },
};
export const DEFAULT_SETTINGS: UiSettings = { theme: 'system', language: 'system', companion: DEFAULT_COMPANION, setup: { completedAt: null }, voice: DEFAULT_VOICE, notifications: DEFAULT_NOTIFICATIONS };

export interface CompanionLayout { mode: CompanionMode; edge: DockEdge | null }

/** Screens a window may ask the main window to open. */
export const SCREEN_IDS = ['overview', 'workspace', 'tasks', 'mcp', 'bridge', 'computer', 'skills', 'memory', 'activity', 'settings'] as const;
export type ScreenId = (typeof SCREEN_IDS)[number];

const coordinate = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 100_000 ? Math.round(value) : undefined);

export function parseCompanion(value: unknown): CompanionSettings {
  const raw = value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const flag = (key: 'enabled' | 'speak' | 'tray'): boolean => (typeof raw[key] === 'boolean' ? (raw[key] as boolean) : DEFAULT_COMPANION[key]);
  const x = coordinate(raw.x); const y = coordinate(raw.y);
  return { enabled: flag('enabled'), speak: flag('speak'), tray: flag('tray'), docked: (DOCK_EDGES as readonly unknown[]).includes(raw.docked) ? (raw.docked as DockEdge) : null, ...(x !== undefined && y !== undefined ? { x, y } : {}) };
}

export function parseNotifications(value: unknown): NotificationSettings {
  const raw = value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const flag = (key: 'popup' | 'sound'): boolean => (typeof raw[key] === 'boolean' ? (raw[key] as boolean) : DEFAULT_NOTIFICATIONS[key]);
  const volume = typeof raw.volume === 'number' && Number.isFinite(raw.volume) ? Math.round(Math.min(1, Math.max(0, raw.volume)) * 100) / 100 : DEFAULT_NOTIFICATIONS.volume;
  const x = coordinate(raw.x); const y = coordinate(raw.y);
  const countdownRaw = raw.countdown !== null && typeof raw.countdown === 'object' ? (raw.countdown as Record<string, unknown>) : {};
  const pick = <T extends string>(choices: readonly T[], value: unknown, fallback: T): T => (choices as readonly unknown[]).includes(value) ? (value as T) : fallback;
  return {
    popup: flag('popup'), sound: flag('sound'), volume,
    tone: pick(NOTIFY_TONES, raw.tone, DEFAULT_NOTIFICATIONS.tone),
    repeatSeconds: (REMINDER_CHOICES as readonly unknown[]).includes(raw.repeatSeconds) ? (raw.repeatSeconds as number) : DEFAULT_NOTIFICATIONS.repeatSeconds,
    placement: pick(APPROVAL_PLACEMENTS, raw.placement, DEFAULT_NOTIFICATIONS.placement),
    layout: pick(APPROVAL_LAYOUTS, raw.layout, DEFAULT_NOTIFICATIONS.layout),
    notice: pick(APPROVAL_NOTICES, raw.notice, DEFAULT_NOTIFICATIONS.notice),
    countdown: {
      // Settings saved by 0.3.x may say `action: "approve"`. That owner asked for approval by timeout, which no longer exists; turning it
      // into denial by timeout would start refusing their requests after 30 seconds without their asking. The countdown goes off instead.
      enabled: typeof countdownRaw.enabled === 'boolean' && countdownRaw.action !== 'approve' ? countdownRaw.enabled : DEFAULT_NOTIFICATIONS.countdown.enabled,
    },
    ...(x !== undefined && y !== undefined ? { x, y } : {}),
  };
}

/** The notification settings of a settings object, with the defaults for a copy that predates them. */
export const notificationsOf = (settings: UiSettings): NotificationSettings => settings.notifications ?? DEFAULT_NOTIFICATIONS;

export function parseSetup(value: unknown): SetupSettings {
  const raw = value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return { completedAt: typeof raw.completedAt === 'string' && raw.completedAt.length < 40 && !Number.isNaN(Date.parse(raw.completedAt)) ? raw.completedAt : null };
}

export function parseSettings(value: unknown): UiSettings {
  const raw = value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return {
    theme: (THEMES as readonly unknown[]).includes(raw.theme) ? (raw.theme as ThemeChoice) : DEFAULT_SETTINGS.theme,
    language: (LANGUAGES as readonly unknown[]).includes(raw.language) ? (raw.language as LanguageChoice) : DEFAULT_SETTINGS.language,
    companion: parseCompanion(raw.companion),
    setup: parseSetup(raw.setup),
    voice: parseVoiceSettings(raw.voice),
    notifications: parseNotifications(raw.notifications),
  };
}

/** The only surface the renderer gets from the main process (exposed by the preload script as window.nas). */
export interface NasBridge {
  /** firstRun: the setup wizard has never been completed, so the main window opens it once. */
  getSnapshot(): Promise<{ state: DaemonState; feed: FeedEntry[]; settings: UiSettings; systemLanguage: string; firstRun?: boolean }>;
  onState(listener: (state: DaemonState) => void): () => void;
  onEvent(listener: (entry: FeedEntry) => void): () => void;
  /** Settings saved from either window, so both always agree. */
  onSettings(listener: (settings: UiSettings) => void): () => void;
  setSettings(settings: UiSettings): Promise<UiSettings>;
  /** One of the fixed, validated requests in shared/api.ts. */
  request<M extends ApiMethod>(request: Extract<ApiRequest, { method: M }>): Promise<ApiReply<ApiResults[M]>>;
  /** The owner's commands through the daemon's own command line: the halt switch, and the desktop emergency stop, resume and approvals (shared/desktop-api.ts). */
  control(method: ControlRequest): Promise<ApiReply<{ output: string; canceled?: boolean }>>;
  /** Brings the main window forward on a screen. Allowed from the companion. */
  openApp(screen?: ScreenId): void;
  /** Only the companion window may use these; they move and resize the companion window itself. */
  companion: {
    getLayout(): Promise<CompanionLayout>;
    onLayout(listener: (layout: CompanionLayout) => void): () => void;
    moveBy(dx: number, dy: number): void;
    drop(): Promise<CompanionLayout>;
    setMode(mode: 'compact' | 'expanded'): Promise<CompanionLayout>;
    dock(): Promise<CompanionLayout>;
  };
  /** Speech output and push-to-talk input (shared/voice.ts). Optional so a page without it simply shows no voice controls. */
  voice?: VoiceBridge;
  /** The approval window and the monitor tell the main process how many requests wait (the window hides itself at 0) and ask it to bring the window forward. Optional like voice. */
  approval?: { sync(waiting: number): void; show(): void };
}

export const IPC = { snapshot: 'nas:snapshot', state: 'nas:state', event: 'nas:event', setSettings: 'nas:set-settings', api: 'nas:api', control: 'nas:control', openApp: 'nas:open-app',
  settings: 'nas:settings', layout: 'nas:layout', getLayout: 'nas:get-layout', move: 'nas:move', drop: 'nas:drop', setMode: 'nas:set-mode', dock: 'nas:dock', approvalSync: 'nas:approval-sync', approvalShow: 'nas:approval-show' } as const;
