import {
  type DesktopRequest, type DesktopResults, type ToolBlock, MONITOR_EVENT_LIMIT, SESSION_LIMIT, parseApps, parseBridgeStatus, parseConversationMessages, parseConversations, parseDesktopTask,
  parseDesktopTasks, parseDisplays, parseIntegrations, parseMonitorReport, parseRegistered, parseSessions, parseWatch, parseWindowPicture, readableError, validateControl,
} from '../shared/desktop-api.js';
import { controlSpec, type ControlSpec } from './control.js';
import { daemonCliOf } from './daemon-cli.js';
import { readDesktopStatus, readHubHealth } from './daemon-reads.js';

/** Calls one tool of the daemon's local MCP endpoint and returns its JSON answer (the first text block). */
export type CallTool = (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;
/** The same call, returning every content block (a picture comes as an image block next to its description). */
export type CallBlocks = (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<ToolBlock[]>;

// Detection of installed programs starts processes; it gets more time than a plain read (the hub health check: electron/daemon-reads.ts).
const SLOW_MS = 60_000;
const CAPTURE_MS = 30_000;

/** Runs one computer-control or bridge request through the daemon's own tool for it (read-only, except bridge_register and bridge_watch) and validates the answer. */
export async function handleDesktopRequest(request: DesktopRequest, call: CallTool, blocks?: CallBlocks): Promise<DesktopResults[keyof DesktopResults]> {
  const read = async (name: string, args: Record<string, unknown> = {}, timeoutMs?: number): Promise<unknown> => {
    try { return await call(name, args, timeoutMs); } catch (error) { throw new Error(readableError(error instanceof Error ? error.message : String(error))); }
  };
  switch (request.method) {
    case 'desktop.status': return readDesktopStatus(call);
    case 'desktop.displays': return parseDisplays(await read('desktop_displays'));
    case 'desktop.apps': return parseApps(await read('desktop_apps'));
    case 'desktop.capture': {
      if (!blocks) throw new Error('Pictures are not available in this window.');
      try { return parseWindowPicture(await blocks('desktop_capture', { target: { type: 'window', window: request.window } }, CAPTURE_MS)); }
      catch (error) { throw new Error(readableError(error instanceof Error ? error.message : String(error))); }
    }
    case 'desktop.tasks': return parseDesktopTasks(await read('desktop_task_status', {}));
    case 'desktop.task': return parseDesktopTask(await read('desktop_task_status', { taskId: request.id }));
    case 'desktop.integrations': return parseIntegrations(await read('desktop_integrations', request.refresh ? { refresh: true } : {}, SLOW_MS));
    case 'hub.health': return readHubHealth(call, request.refresh === true);
    case 'bridge.status': return parseBridgeStatus(await read('bridge_status'));
    case 'bridge.conversations': return parseConversations(await read('bridge_conversations', { ...(request.query ? { query: request.query } : {}), ...(request.platform ? { platform: request.platform } : {}), limit: 100 }));
    case 'bridge.messages': return parseConversationMessages(await read('bridge_messages', { conversationId: request.id, limit: 200 }));
    // Never with waitSeconds: the window polls, so one request never holds the endpoint. Without `after` the daemon answers with its latest events.
    case 'bridge.monitor': return parseMonitorReport(await read('bridge_monitor', { ...(request.after !== undefined ? { after: request.after } : {}), limit: MONITOR_EVENT_LIMIT }));
    case 'bridge.sessions': return parseSessions(await read('bridge_sessions', { workspace: request.workspace, limit: SESSION_LIMIT }));
    // The two bridge requests that change something: a Claude Code session enters the registry, and read-only monitoring starts or stops.
    case 'bridge.register': return parseRegistered(await read('bridge_register', { sessionId: request.sessionId, workspace: request.workspace, ...(request.title ? { title: request.title } : {}) }));
    case 'bridge.watch': return parseWatch(await read('bridge_watch', { conversationId: request.id, ...(request.stop ? { stop: true } : {}) }));
  }
}

/**
 * The owner's commands, built here from a validated request: the halt switch (control.ts) and the desktop emergency stop, resume, approve
 * and deny of the daemon's command line (cli.js desktop-*). These are the owner's actions on the PC and never go through MCP, where a
 * local AI client could call them too. --config comes before the command so that no stop reason can be read as the config option.
 */
/** The daemon command line for Developer Mode's own two words only (status, on), with --config first. Used by the main process after the owner chose the folder. */
export function devModeSpec(args: string[], projectRoot: string, configPath: string, node = process.env.NAS_AGENT_NODE ?? 'node'): ControlSpec | null {
  if (args[0] !== 'dev-mode' || (args[1] !== 'status' && args[1] !== 'on')) return null;
  return { command: node, args: [daemonCliOf(projectRoot), '--config', configPath, ...args], timeoutMs: 15_000 };
}

export function ownerControlSpec(value: unknown, projectRoot: string, configPath: string, node = process.env.NAS_AGENT_NODE ?? 'node'): ControlSpec | null {
  const command = validateControl(value);
  if (!command) return null;
  if (command === 'halt' || command === 'resume') return controlSpec(command, projectRoot, configPath, node);
  const cli = daemonCliOf(projectRoot);
  const base = [cli, '--config', configPath, command.method];
  switch (command.method) {
    case 'desktop-stop': return { command: node, args: command.reason ? [...base, command.reason] : base, timeoutMs: 15_000 };
    case 'desktop-resume': return { command: node, args: base, timeoutMs: 15_000 };
    case 'dev-mode-off': return { command: node, args: [cli, '--config', configPath, 'dev-mode', 'off'], timeoutMs: 15_000 };
    // Switching on needs the owner's folder and consent, which only the main process can ask for (electron/dev-mode.ts): never a plain command.
    case 'dev-mode-on': return null;
    case 'desktop-approve': case 'desktop-deny': return { command: node, args: [...base, command.id], timeoutMs: 15_000 };
  }
}
