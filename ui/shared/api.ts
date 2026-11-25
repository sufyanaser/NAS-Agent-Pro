// The only requests the renderer may make of the daemon. They are fixed, validated in the main process, and each result is re-validated
// before it is handed back. Every one maps to one existing tool of the daemon's local MCP endpoint (names in comments).
import { JOB_STATUSES, type JobOrigin, type JobStatus } from './contracts.js';
import type { DesktopRequest, DesktopResults } from './desktop-api.js';
import type { WorkbenchRequest, WorkbenchResults } from './api-workbench.js';
import type { SkillsRequest, SkillsResults } from './skills-api.js';

export interface TaskSummary {
  id: string; kind: string; origin: JobOrigin; status: JobStatus; source: string; destination: string | null; engine: string | null; expectedSha256: string | null;
  createdAt: string; updatedAt: string; error: string | null; cancelRequested: boolean; attempts: number;
}
export interface TaskDetail { task: TaskSummary; result: unknown; resultError: string | null; untrusted: boolean }
export interface HubServer { name: string; transport: string; allowedTools: string[]; connected: boolean }
export interface HubTool { name: string; description: string }
export interface NoteSummary { id: string; title: string; tags: string[]; workspace: string | null; workId: string | null; updatedAt: string; snippet: string; length: number }
export interface Note extends NoteSummary { body: string; createdAt: string }
export type WorkStatus = 'open' | 'blocked' | 'done';
export const WORK_STATUSES: readonly WorkStatus[] = ['open', 'blocked', 'done'];
export interface WorkItem { id: string; title: string; status: string; workspace: string | null; updatedAt: string }

export type ApiRequest =
  | { method: 'tasks.list' }                                       // list_tasks
  | { method: 'tasks.detail'; id: string }                         // get_status + get_result
  | { method: 'tasks.cancel'; id: string }                         // cancel_task
  | { method: 'hub.servers' }                                      // hub_list_servers
  | { method: 'hub.tools'; server: string }                        // hub_list_tools (starts the server if it is not running)
  | { method: 'memory.search'; query?: string }                    // memory_search
  | { method: 'memory.get'; id: string }                           // memory_get
  | { method: 'work.list'; status?: WorkStatus }                   // work_list
  | DesktopRequest                                                 // computer control and bridge: shared/desktop-api.ts
  | WorkbenchRequest                                               // setup wizard and agent workspace: shared/api-workbench.ts
  | SkillsRequest;                                                 // skills manager: shared/skills-api.ts

export interface ApiResults extends DesktopResults, WorkbenchResults, SkillsResults {
  'tasks.list': TaskSummary[]; 'tasks.detail': TaskDetail; 'tasks.cancel': { cancelled: boolean }; 'hub.servers': HubServer[]; 'hub.tools': HubTool[];
  'memory.search': NoteSummary[]; 'memory.get': Note | null; 'work.list': WorkItem[];
}
export type ApiMethod = keyof ApiResults;
export type ApiReply<T> = { ok: true; value: T } | { ok: false; error: string };

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const strOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []);

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseTask(value: unknown): TaskSummary | null {
  if (!isObject(value)) return null;
  const id = str(value.id); const kind = str(value.kind); const createdAt = str(value.createdAt); const updatedAt = str(value.updatedAt); const source = str(value.source);
  if (!id || !UUID.test(id) || !kind || !createdAt || !updatedAt || source === undefined) return null;
  if (!(JOB_STATUSES as readonly unknown[]).includes(value.status)) return null;
  if (value.origin !== 'local' && value.origin !== 'remote') return null;
  return {
    id, kind, origin: value.origin, status: value.status as JobStatus, source, destination: strOrNull(value.destination), engine: strOrNull(value.engine), expectedSha256: strOrNull(value.expectedSha256),
    createdAt, updatedAt, error: strOrNull(value.error), cancelRequested: value.cancelRequested === true, attempts: typeof value.attempts === 'number' ? value.attempts : 0,
  };
}

export function parseTasks(value: unknown): TaskSummary[] {
  if (!Array.isArray(value)) throw new Error('The daemon answered list_tasks with something that is not a list.');
  return value.map(parseTask).filter((task): task is TaskSummary => task !== null);
}

export function parseTaskDetail(status: unknown, result: unknown): TaskDetail {
  const task = parseTask(status);
  if (!task) throw new Error('The daemon answered get_status with something this window does not understand.');
  const body = isObject(result) ? result : {};
  return { task, result: 'result' in body ? body.result : null, resultError: strOrNull(body.error), untrusted: body.contentTrust === 'untrusted' };
}

export function parseHubServers(value: unknown): HubServer[] {
  if (!Array.isArray(value)) throw new Error('The daemon answered hub_list_servers with something that is not a list.');
  return value.flatMap((entry) => (isObject(entry) && str(entry.name) ? [{ name: entry.name as string, transport: str(entry.transport) ?? 'unknown', allowedTools: strings(entry.allowedTools), connected: entry.connected === true }] : []));
}

export function parseHubTools(value: unknown): HubTool[] {
  if (!Array.isArray(value)) throw new Error('The daemon answered hub_list_tools with something that is not a list.');
  return value.flatMap((entry) => (isObject(entry) && str(entry.name) ? [{ name: entry.name as string, description: (str(entry.description) ?? '').trim() }] : []));
}

export function parseNoteSummary(value: unknown): NoteSummary | null {
  if (!isObject(value)) return null;
  const id = str(value.id); const title = str(value.title); const updatedAt = str(value.updatedAt);
  if (!id || !UUID.test(id) || title === undefined || !updatedAt) return null;
  return { id, title, tags: strings(value.tags), workspace: strOrNull(value.workspace), workId: strOrNull(value.workId), updatedAt, snippet: str(value.snippet) ?? '', length: typeof value.length === 'number' ? value.length : 0 };
}

export function parseNotes(value: unknown): NoteSummary[] {
  if (!Array.isArray(value)) throw new Error('The daemon answered memory_search with something that is not a list.');
  return value.map(parseNoteSummary).filter((note): note is NoteSummary => note !== null);
}

export function parseNote(value: unknown): Note | null {
  if (value === null) return null;
  const summary = parseNoteSummary(value);
  if (!summary || !isObject(value) || typeof value.body !== 'string') throw new Error('The daemon answered memory_get with something this window does not understand.');
  return { ...summary, body: value.body, createdAt: str(value.createdAt) ?? summary.updatedAt };
}

export function parseWorkItems(value: unknown): WorkItem[] {
  if (!Array.isArray(value)) throw new Error('The daemon answered work_list with something that is not a list.');
  return value.flatMap((entry) => {
    if (!isObject(entry)) return [];
    const id = str(entry.id); const title = str(entry.title); const updatedAt = str(entry.updatedAt);
    return id && UUID.test(id) && title !== undefined && updatedAt ? [{ id, title, status: str(entry.status) ?? 'open', workspace: strOrNull(entry.workspace), updatedAt }] : [];
  });
}
