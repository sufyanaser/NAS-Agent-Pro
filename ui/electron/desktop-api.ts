import {
  type DesktopRequest, type DesktopResults, type ToolBlock, MONITOR_EVENT_LIMIT, SESSION_LIMIT, parseApps, parseBridgeStatus, parseConversationMessages, parseConversations, parseDesktopTask,
  parseDesktopTasks, parseDisplays, parseIntegrations, parseMonitorReport, parsePendingApprovals, parseRegistered, parseSessions, parseWatch, parseWindowPicture, readableError, validateControl,
} from '../shared/desktop-api.js';
import { PERMISSION_TOOLS, ROOT_SCOPES, absoluteFolder, isDigest } from '../shared/permissions.js';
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
    case 'approvals.pending': return parsePendingApprovals(await read('approvals_pending'));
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
  return { command: node, args: [daemonCliOf(projectRoot), '--config', configPath, ...args], timeoutMs: 15_000, maxOutput: 64 * 1024 };
}

/**
 * The daemon command line for the remote link's own words only (remote-identity, remote-link on|off|status), with --config first.
 * Used by the main process: reading is free, switching on comes only after the owner's native confirmation (electron/remote-link.ts).
 */
export function remoteLinkSpec(args: string[], projectRoot: string, configPath: string, node = process.env.NAS_AGENT_NODE ?? 'node'): ControlSpec | null {
  const ok = (args.length === 1 && args[0] === 'remote-identity') || (args.length === 2 && args[0] === 'remote-link' && (args[1] === 'on' || args[1] === 'off' || args[1] === 'status'));
  return ok ? { command: node, args: [daemonCliOf(projectRoot), '--config', configPath, ...args], timeoutMs: 15_000, maxOutput: 2_000 } : null;
}

const PERMISSIONS_OUTPUT = 64 * 1024;
const TOOLS_ARG = (PERMISSION_TOOLS as readonly string[]);
const SCOPES_ARG = (ROOT_SCOPES as readonly string[]);

/**
 * The daemon command line for the permission words only (cli.js permissions ...), with --config first. Every argument is checked here again,
 * whatever called: a fixed word, a tool name, on/off, a read|write kind, an optional --scope both|local|remote, a full folder path,
 * a .json file, a 64-hex digest, and an optional --via ui|cli. The main process builds the arguments after the owner chose the folder
 * or the file in a native dialog; the renderer never supplies a path.
 */
export function permissionsSpec(args: string[], projectRoot: string, configPath: string, node = process.env.NAS_AGENT_NODE ?? 'node'): ControlSpec | null {
  const [head, action, ...rest] = args;
  if (head !== 'permissions') return null;
  let ok = false;
  switch (action) {
    case 'status': case 'discard': case 'revoke': ok = rest.length === 0; break;
    case 'app':
      ok = rest.length === 2 && /^[a-z0-9][a-z0-9 ._-]{0,59}\.exe$/i.test(rest[0] ?? '') && (rest[1] === 'observe' || rest[1] === 'interact' || rest[1] === 'remove');
      break;
    case 'tool': ok = rest.length === 2 && TOOLS_ARG.includes(rest[0] ?? '') && (rest[1] === 'on' || rest[1] === 'off'); break;
    case 'root': {
      const [first, second, folder, flag, scope] = rest;
      const validOrder = ((first === 'add' || first === 'remove') && (second === 'read' || second === 'write'))
        || ((first === 'read' || first === 'write') && (second === 'add' || second === 'remove'));
      const validScope = rest.length === 3 || (rest.length === 5 && flag === '--scope' && SCOPES_ARG.includes(scope ?? ''));
      ok = validOrder && validScope && absoluteFolder(folder) === folder;
      break;
    }
    case 'ack-broad': ok = rest.length === 1 && absoluteFolder(rest[0]) === rest[0]; break;
    case 'import': ok = rest.length === 1 && absoluteFolder(rest[0]) === rest[0] && /\.json$/i.test(rest[0] ?? ''); break;
    case 'approve':
      ok = (rest.length === 1 && isDigest(rest[0]))
        || (rest.length === 3 && isDigest(rest[0]) && rest[1] === '--via' && (rest[2] === 'ui' || rest[2] === 'cli'));
      break;
    default: ok = false;
  }
  return ok ? { command: node, args: [daemonCliOf(projectRoot), '--config', configPath, ...args], timeoutMs: 15_000, maxOutput: PERMISSIONS_OUTPUT } : null;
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
    // Turning the remote link off narrows what can reach this PC, so it is a plain command. Turning it on tells the relay this PC
    // exists and lets linked connectors reach it: that needs the owner's native confirmation (electron/remote-link.ts).
    case 'remote-link-off': return remoteLinkSpec(['remote-link', 'off'], projectRoot, configPath, node);
    case 'remote-link-on': return null;
    // The permission requests widen or narrow what the daemon may do: they need the owner's native dialogs, so they are the main process's flow (electron/permissions.ts), never a plain command.
    case 'permissions-status': case 'permissions-import': case 'permissions-app': case 'permissions-app-apply': case 'permissions-tool': case 'permissions-root-add': case 'permissions-root-remove':
    case 'permissions-discard': case 'permissions-approve': case 'permissions-revoke': return null;
    case 'desktop-approve': case 'desktop-deny': return { command: node, args: [...base, command.id], timeoutMs: 15_000 };
    // Standing approval rules: reading them and the history is a plain command; the reason is one validated argument, never split.
    case 'approval-rules': return { command: node, args: [cli, '--config', configPath, 'desktop-grants'], timeoutMs: 15_000, maxOutput: PERMISSIONS_OUTPUT };
    case 'approval-history': return { command: node, args: [cli, '--config', configPath, 'desktop-history', '100'], timeoutMs: 15_000, maxOutput: PERMISSIONS_OUTPUT };
    case 'approval-rule-revoke': return { command: node, args: [cli, '--config', configPath, 'desktop-revoke-grant', command.origin, command.reason], timeoutMs: 15_000 };
    case 'approval-rule-expiry': return { command: node, args: [cli, '--config', configPath, 'desktop-grant-expiry', command.origin, String(command.limit), command.reason], timeoutMs: 15_000 };
    // Restarting the engine is the main process's flow (electron/engine-restart.ts), never a plain command.
    case 'engine-restart': return null;
  }
}
