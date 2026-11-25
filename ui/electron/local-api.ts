import {
  type ApiReply, type ApiRequest, type ApiResults, UUID, WORK_STATUSES, parseHubTools, parseNote, parseNotes, parseTaskDetail, parseTasks, parseWorkItems,
} from '../shared/api.js';
import { isMainWindowBridgeRequest, validateDesktopRequest, type DesktopRequest } from '../shared/desktop-api.js';
import { readHubServers } from './daemon-reads.js';
import { handleDesktopRequest, type CallBlocks } from './desktop-api.js';
import { handleWorkbenchApi, isWorkbenchRequest, validateWorkbenchRequest } from './workbench-api.js';
import type { WorkbenchRequest } from '../shared/api-workbench.js';
import type { SetupProbes } from './setup-probes.js';
import { handleSkillsApi, isSkillsRequest } from './skills-api.js';

export type CallTool = (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

const SERVER_NAME = /^[\w.-]{1,64}$/;

/**
 * What only the main window may ask, and why the companion is refused it: the workspace and setup requests, and the bridge requests that
 * take a folder or change something (listing sessions, registering one, starting or stopping a watch). Null: either window may ask.
 */
export function mainWindowOnly(request: unknown): string | null {
  if (isWorkbenchRequest(request)) return 'Only the main window may use the workspace and setup requests.';
  if (isMainWindowBridgeRequest(request)) return 'Only the main window may list sessions or change what the bridge watches.';
  if (isSkillsRequest(request)) return 'Only the main window may manage skills.';
  return null;
}

/** Checks an untrusted request (it came from the renderer) against the fixed list. Returns null when it is not exactly one of the allowed shapes. */
export function validateRequest(value: unknown): ApiRequest | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const id = (): string | null => (typeof raw.id === 'string' && UUID.test(raw.id) ? raw.id : null);
  switch (raw.method) {
    case 'tasks.list': return { method: 'tasks.list' };
    case 'hub.servers': return { method: 'hub.servers' };
    case 'tasks.detail': { const ok = id(); return ok ? { method: 'tasks.detail', id: ok } : null; }
    case 'tasks.cancel': { const ok = id(); return ok ? { method: 'tasks.cancel', id: ok } : null; }
    case 'memory.get': { const ok = id(); return ok ? { method: 'memory.get', id: ok } : null; }
    case 'hub.tools': return typeof raw.server === 'string' && SERVER_NAME.test(raw.server) ? { method: 'hub.tools', server: raw.server } : null;
    case 'memory.search':
      if (raw.query === undefined) return { method: 'memory.search' };
      return typeof raw.query === 'string' && raw.query.length <= 200 ? { method: 'memory.search', query: raw.query } : null;
    case 'work.list':
      if (raw.status === undefined) return { method: 'work.list' };
      return (WORK_STATUSES as readonly unknown[]).includes(raw.status) ? { method: 'work.list', status: raw.status as 'open' | 'blocked' | 'done' } : null;
    // Computer control and bridge (shared/desktop-api.ts), then the setup wizard and agent workspace (electron/workbench-api.ts).
    default: return validateDesktopRequest(raw) ?? validateWorkbenchRequest(value);
  }
}

/** Runs one allowed request through the daemon's own tools and returns a validated result, or the reason it failed. */
export async function handleApi(value: unknown, call: CallTool, blocks?: CallBlocks, probes?: SetupProbes): Promise<ApiReply<ApiResults[keyof ApiResults]>> {
  if (isSkillsRequest(value)) return handleSkillsApi(value, call); // skills_* (electron/skills-api.ts)
  const request = validateRequest(value);
  if (!request) return { ok: false, error: 'This request is not one the desktop window is allowed to make.' };
  try {
    switch (request.method) {
      case 'tasks.list': return { ok: true, value: parseTasks(await call('list_tasks', {})) };
      case 'tasks.detail': {
        const [status, result] = await Promise.all([call('get_status', { id: request.id }), call('get_result', { id: request.id })]);
        return { ok: true, value: parseTaskDetail(status, result) };
      }
      case 'tasks.cancel': {
        const answer = await call('cancel_task', { id: request.id });
        return { ok: true, value: { cancelled: (answer as { cancelled?: unknown } | null)?.cancelled === true } };
      }
      case 'hub.servers': return { ok: true, value: await readHubServers(call) };
      case 'hub.tools': return { ok: true, value: parseHubTools(await call('hub_list_tools', { server: request.server })) };
      case 'memory.search': return { ok: true, value: parseNotes(await call('memory_search', request.query ? { query: request.query } : {})) };
      case 'memory.get': return { ok: true, value: parseNote(await call('memory_get', { id: request.id })) };
      case 'work.list': return { ok: true, value: parseWorkItems(await call('work_list', request.status ? { status: request.status } : {})) };
      default:
        if (isWorkbenchRequest(request)) return handleWorkbenchApi(request as WorkbenchRequest, call, probes);
        return { ok: true, value: await handleDesktopRequest(request as DesktopRequest, call, blocks) };
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message.slice(0, 400) : String(error) };
  }
}
