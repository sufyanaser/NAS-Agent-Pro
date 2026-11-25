// Contracts shared by the Electron main process and the renderer. The daemon never imports this package: the daemon's own
// definition is src/events.ts (version 1), and the UI re-validates everything it receives at runtime instead of trusting it.

import type { ApiMethod, ApiReply, ApiRequest, ApiResults } from './api.js';
import type { ControlRequest } from './desktop-api.js';
import { DEFAULT_VOICE, parseVoiceSettings, type VoiceBridge, type VoiceSettings } from './voice.js';

export const EVENT_VERSION = 1;

export const JOB_KINDS = ['verify_file', 'copy_file', 'browser_task', 'agent_task', 'command_task', 'code_task', 'computer_task', 'git_task', 'bridge_task'] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export const JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export type JobOrigin = 'local' | 'remote';

export type AgentEvent =
  | { type: 'daemon.started'; at: string; pid: number }
  | { type: 'daemon.stopping'; at: string }
  | { type: 'task.started'; at: string; id: string; kind: JobKind; origin: JobOrigin; attempt: number }
  | { type: 'task.finished'; at: string; id: string; kind: JobKind; status: JobStatus }
  | { type: 'task.requeued'; at: string; id: string; kind: JobKind; status: JobStatus; reason: string }
  | { type: 'halt.changed'; at: string; halted: boolean }
  | { type: 'relay.changed'; at: string; connected: boolean };

const isString = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length < 2_000;
const isKind = (value: unknown): value is JobKind => (JOB_KINDS as readonly unknown[]).includes(value);
const isStatus = (value: unknown): value is JobStatus => (JOB_STATUSES as readonly unknown[]).includes(value);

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
}

export interface FeedEntry { seq: number; event: AgentEvent }

export const THEMES = ['system', 'light', 'dark'] as const;
export type ThemeChoice = (typeof THEMES)[number];
export const LANGUAGES = ['system', 'ar', 'en'] as const;
export type LanguageChoice = (typeof LANGUAGES)[number];

export type DockEdge = 'left' | 'right' | 'top' | 'bottom';
export type CompanionMode = 'compact' | 'expanded' | 'docked';
export const DOCK_EDGES: readonly DockEdge[] = ['left', 'right', 'top', 'bottom'];

/** The floating Mini & Pets companion. Position is remembered between runs; speak is spoken status through the Windows voices (no cloud). */
export interface CompanionSettings { enabled: boolean; speak: boolean; tray: boolean; x?: number; y?: number; docked: DockEdge | null }
export interface UiSettings { theme: ThemeChoice; language: LanguageChoice; companion: CompanionSettings; setup: SetupSettings; voice?: VoiceSettings }
/** The setup wizard: when it was last completed (ISO time), or null before the first completion. */
export interface SetupSettings { completedAt: string | null }
export const DEFAULT_COMPANION: CompanionSettings = { enabled: true, speak: false, tray: true, docked: null };
export const DEFAULT_SETTINGS: UiSettings = { theme: 'system', language: 'system', companion: DEFAULT_COMPANION, setup: { completedAt: null }, voice: DEFAULT_VOICE };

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
  control(method: ControlRequest): Promise<ApiReply<{ output: string }>>;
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
}

export const IPC = { snapshot: 'nas:snapshot', state: 'nas:state', event: 'nas:event', setSettings: 'nas:set-settings', api: 'nas:api', control: 'nas:control', openApp: 'nas:open-app',
  settings: 'nas:settings', layout: 'nas:layout', getLayout: 'nas:get-layout', move: 'nas:move', drop: 'nas:drop', setMode: 'nas:set-mode', dock: 'nas:dock' } as const;
