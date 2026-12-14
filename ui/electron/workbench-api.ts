import type { ApiReply } from '../shared/api.js';
import {
  type GitOperation, type UpdatePolicyChoice, UPDATE_POLICY_CHOICES, type WorkbenchRequest, type WorkbenchResults, WORKBENCH_METHODS, parseFileText, parseGit, parseListing, parseLocalCapabilities,
  parseActivity, parseActivityRun, parseApproval, parseConnectorIdentity, parseInstalledApps, parseRemoteStatus, parseRun, parseScheduledTask, parseSearch, parseSession, parseSessionInfo, parseSessionList,
  parseUpdateApply, parseUpdatePolicy, parseUpdateStatus,
} from '../shared/api-workbench.js';
import { readDesktopStatus, readHubHealth, readHubServers } from './daemon-reads.js';
import type { SetupProbes } from './setup-probes.js';

type CallTool = (name: string, args: Record<string, unknown>) => Promise<unknown>;
type Raw = Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const COMMAND = /^[a-z0-9_-]{1,40}$/;
const SHA = /^[a-f0-9]{64}$/i;
const REF = /^[A-Za-z0-9._/~^@{}-]{1,100}$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,100}$/;
/** The longest a run may be waited for in one call: the main process gives a daemon call 20 seconds. */
export const MAX_WAIT_SECONDS = 15;

const text = (value: unknown, max: number, min = 0): value is string => typeof value === 'string' && value.length >= min && value.length <= max && !value.includes('\0');
const flag = (value: unknown): value is boolean | undefined => value === undefined || typeof value === 'boolean';
const id = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

/** A path inside the session workspace: relative, no parent steps, no drive or root. The daemon checks it again against its path guard. */
export function relativePath(value: unknown, max = 500): value is string {
  if (!text(value, max, 1)) return false;
  if (/^[a-zA-Z]:/.test(value) || /^[\\/]/.test(value)) return false;
  return !value.split(/[\\/]/).some((part) => part === '..');
}

/** A workspace folder for session_open: an absolute Windows or POSIX path. Whether it is permitted is the daemon's decision. */
export function absolutePath(value: unknown): value is string {
  if (!text(value, 500, 1)) return false;
  const isWin = value.length >= 3 && /^[a-zA-Z]:[\\/]/.test(value);
  const isPosix = /^\/(?!\/)/.test(value);
  return (isWin || isPosix) && !value.split(/[\\/]/).some((part) => part === '..');
}

const lineNumber = (value: unknown): value is number | undefined => value === undefined || (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 10_000_000);
const wait = (value: unknown): number => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? Math.min(value, MAX_WAIT_SECONDS) : 0);

/** The Git operations of the daemon's git tool (src/git.ts GitOpSchema), checked the same way. There is no push, fetch, pull, reset or remote. */
export function validateGit(value: unknown): GitOperation | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Raw;
  switch (raw.op) {
    case 'init': return { op: 'init' };
    case 'status': return { op: 'status' };
    case 'diff':
      if (!(raw.path === undefined || relativePath(raw.path, 400)) || !flag(raw.staged) || !flag(raw.stat)) return null;
      return { op: 'diff', ...(raw.path !== undefined ? { path: raw.path as string } : {}), staged: raw.staged === true, stat: raw.stat === true };
    case 'log': {
      const limit = raw.limit === undefined ? 20 : raw.limit;
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 100 || !(raw.path === undefined || relativePath(raw.path, 400))) return null;
      return { op: 'log', limit, ...(raw.path !== undefined ? { path: raw.path as string } : {}) };
    }
    case 'show': return typeof raw.rev === 'string' && REF.test(raw.rev) && !raw.rev.startsWith('-') ? { op: 'show', rev: raw.rev } : null;
    case 'branch':
      if (raw.name === undefined) return { op: 'branch' };
      if (typeof raw.name !== 'string' || !BRANCH.test(raw.name) || raw.name.startsWith('-') || raw.name.includes('..') || !flag(raw.create)) return null;
      return { op: 'branch', name: raw.name, create: raw.create !== false };
    case 'add':
      return Array.isArray(raw.paths) && raw.paths.length >= 1 && raw.paths.length <= 100 && raw.paths.every((path) => relativePath(path, 400)) ? { op: 'add', paths: raw.paths as string[] } : null;
    case 'commit': return text(raw.message, 5_000, 1) ? { op: 'commit', message: raw.message } : null;
    default: return null;
  }
}

/** Checks an untrusted request from the renderer against the fixed list of workbench requests. Null when it is not exactly one of them. */
export function validateWorkbenchRequest(value: unknown): WorkbenchRequest | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Raw;
  if (!(WORKBENCH_METHODS as readonly unknown[]).includes(raw.method)) return null;
  const session = id(raw.sessionId) ? raw.sessionId : null;
  switch (raw.method) {
    case 'ws.sessions': return { method: 'ws.sessions' };
    case 'ws.session': return session ? { method: 'ws.session', sessionId: session } : null;
    case 'ws.close': return session ? { method: 'ws.close', sessionId: session } : null;
    case 'ws.open':
      if (!absolutePath(raw.workspace) || !(raw.label === undefined || text(raw.label, 120))) return null;
      return { method: 'ws.open', workspace: raw.workspace, ...(raw.label ? { label: raw.label as string } : {}) };
    case 'ws.list':
      if (!session || !(raw.path === undefined || relativePath(raw.path))) return null;
      return { method: 'ws.list', sessionId: session, ...(raw.path !== undefined ? { path: raw.path as string } : {}) };
    case 'ws.read':
      if (!session || !relativePath(raw.path) || !lineNumber(raw.startLine) || !lineNumber(raw.endLine)) return null;
      return { method: 'ws.read', sessionId: session, path: raw.path, ...(raw.startLine !== undefined ? { startLine: raw.startLine as number } : {}), ...(raw.endLine !== undefined ? { endLine: raw.endLine as number } : {}) };
    case 'ws.search':
      if (!session || !text(raw.text, 500, 1) || !flag(raw.regex) || !flag(raw.ignoreCase) || !(raw.path === undefined || relativePath(raw.path)) || !(raw.include === undefined || text(raw.include, 100, 1))) return null;
      return { method: 'ws.search', sessionId: session, text: raw.text, regex: raw.regex === true, ignoreCase: raw.ignoreCase === true,
        ...(raw.path !== undefined ? { path: raw.path as string } : {}), ...(raw.include !== undefined ? { include: raw.include as string } : {}) };
    case 'ws.write':
      if (!session || !relativePath(raw.path) || typeof raw.content !== 'string' || raw.content.length > 1_000_000 || !(raw.expectedSha256 === undefined || (typeof raw.expectedSha256 === 'string' && SHA.test(raw.expectedSha256)))) return null;
      return { method: 'ws.write', sessionId: session, path: raw.path, content: raw.content, ...(raw.expectedSha256 !== undefined ? { expectedSha256: raw.expectedSha256 as string } : {}) };
    case 'ws.edit':
      if (!session || !relativePath(raw.path) || !text(raw.oldText, 1_000_000, 1) || typeof raw.newText !== 'string' || raw.newText.length > 1_000_000 || !flag(raw.replaceAll)) return null;
      return { method: 'ws.edit', sessionId: session, path: raw.path, oldText: raw.oldText, newText: raw.newText, replaceAll: raw.replaceAll === true };
    case 'ws.patch': return session && text(raw.patch, 500_000, 1) ? { method: 'ws.patch', sessionId: session, patch: raw.patch } : null;
    case 'ws.delete': return session && relativePath(raw.path) ? { method: 'ws.delete', sessionId: session, path: raw.path } : null;
    case 'ws.run':
      if (!session || typeof raw.command !== 'string' || !COMMAND.test(raw.command)) return null;
      if (!(raw.args === undefined || (Array.isArray(raw.args) && raw.args.length <= 64 && raw.args.every((arg) => text(arg, 8_000))))) return null;
      return { method: 'ws.run', sessionId: session, command: raw.command, args: (raw.args as string[] | undefined) ?? [], waitSeconds: wait(raw.waitSeconds) };
    case 'ws.verify':
      if (!session || !Array.isArray(raw.checks) || raw.checks.length < 1 || raw.checks.length > 8 || !raw.checks.every((check) => typeof check === 'string' && COMMAND.test(check))) return null;
      return { method: 'ws.verify', sessionId: session, checks: raw.checks as string[], waitSeconds: wait(raw.waitSeconds) };
    case 'ws.runStatus': return id(raw.runId) ? { method: 'ws.runStatus', runId: raw.runId, waitSeconds: wait(raw.waitSeconds) } : null;
    case 'ws.runCancel': return id(raw.runId) ? { method: 'ws.runCancel', runId: raw.runId } : null;
    case 'ws.checkpoint': return session && text(raw.name, 100, 1) && raw.name.trim().length > 0 ? { method: 'ws.checkpoint', sessionId: session, name: raw.name } : null;
    case 'ws.rollback': {
      if (!session || !flag(raw.all) || !flag(raw.force)) return null;
      const checkpoint = raw.checkpointId;
      if (checkpoint !== undefined && (typeof checkpoint !== 'number' || !Number.isInteger(checkpoint) || checkpoint < 1)) return null;
      if ((checkpoint === undefined) === (raw.all !== true)) return null; // exactly one target: a checkpoint, or the start of the session
      return { method: 'ws.rollback', sessionId: session, ...(checkpoint !== undefined ? { checkpointId: checkpoint } : { all: true }), force: raw.force === true };
    }
    case 'ws.git': { const operation = validateGit(raw.operation); return session && operation ? { method: 'ws.git', sessionId: session, operation } : null; }
    case 'activity.list': return { method: 'activity.list' };
    case 'activity.run': return id(raw.runId) ? { method: 'activity.run', runId: raw.runId } : null;
    case 'activity.close': return session ? { method: 'activity.close', sessionId: session } : null;
    case 'setup.local': return { method: 'setup.local' };
    case 'setup.config': return { method: 'setup.config' };
    case 'setup.remote': return { method: 'setup.remote' };
    case 'setup.desktop': return { method: 'setup.desktop' };
    case 'setup.task': return { method: 'setup.task' };
    case 'setup.testWorkspace': {
      if (raw.workspace === undefined) return { method: 'setup.testWorkspace' };
      return absolutePath(raw.workspace) ? { method: 'setup.testWorkspace', workspace: raw.workspace } : null;
    }
    case 'setup.hub': return { method: 'setup.hub', health: raw.health === true };
    case 'connector.identity': return { method: 'connector.identity' };
    case 'connector.approve': {
      const code = typeof raw.code === 'string' ? raw.code.toUpperCase().replace(/-/g, '') : '';
      return /^[A-Z0-9]{8}$/.test(code) ? { method: 'connector.approve', code } : null;
    }
    case 'update.status': return { method: 'update.status' };
    case 'update.check': return { method: 'update.check' };
    case 'update.policy': return (UPDATE_POLICY_CHOICES as readonly unknown[]).includes(raw.policy) ? { method: 'update.policy', policy: raw.policy as UpdatePolicyChoice } : null;
    case 'update.apply': return { method: 'update.apply' };
    case 'settings.installedApps': return { method: 'settings.installedApps' };
    default: return null;
  }
}

/** Workbench requests are for the main window only; the companion has no use for them. */
export const isWorkbenchRequest = (value: unknown): boolean => value !== null && typeof value === 'object' && (WORKBENCH_METHODS as readonly unknown[]).includes((value as Raw).method);

/** The daemon reports a refused tool call as {"error": "..."}; the window shows that sentence as it is. */
export function daemonMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  try { const parsed = JSON.parse(message) as unknown; if (parsed && typeof parsed === 'object' && typeof (parsed as Raw).error === 'string') return ((parsed as Raw).error as string).slice(0, 400); } catch { /* not JSON */ }
  return message.slice(0, 400);
}

/** True when the daemon does not have a tool at all (an older build), as opposed to refusing a call. */
export const toolMissing = (message: string): boolean => /\bnot found\b|unknown tool/i.test(message) && /\btool\b/i.test(message);

/** The tool arguments of a request: everything but the method name (already checked field by field). */
const argsOf = (request: WorkbenchRequest): Raw => { const copy: Raw = { ...request }; delete copy.method; return copy; };

type Reply = ApiReply<WorkbenchResults[keyof WorkbenchResults]>;

/** Runs one validated workbench request through the daemon's own tools (or a read-only probe) and returns a validated answer. */
export async function handleWorkbenchApi(request: WorkbenchRequest, call: CallTool, probes?: SetupProbes): Promise<Reply> {
  const answer = async (tool: string, args: Raw): Promise<Reply> => ({ ok: true, value: { answer: await call(tool, args) } });
  try {
    switch (request.method) {
      case 'ws.sessions': return { ok: true, value: parseSessionList(await call('session_info', {})) };
      case 'ws.session': return { ok: true, value: parseSessionInfo(await call('session_info', { sessionId: request.sessionId })) };
      case 'ws.open': case 'ws.close': {
        const raw = request.method === 'ws.open' ? await call('session_open', { workspace: request.workspace, ...(request.label ? { label: request.label } : {}) }) : await call('session_close', { sessionId: request.sessionId });
        const session = parseSession(raw);
        if (!session) throw new Error('The daemon answered with a session this window does not understand.');
        return { ok: true, value: session };
      }
      case 'ws.list': return { ok: true, value: parseListing(await call('fs_list', { sessionId: request.sessionId, ...(request.path ? { path: request.path } : {}) })) };
      case 'ws.read': { return { ok: true, value: parseFileText(await call('fs_read', argsOf(request))) }; }
      case 'ws.search': { return { ok: true, value: parseSearch(await call('fs_search', argsOf(request))) }; }
      case 'ws.write': { return answer('fs_write', argsOf(request)); }
      case 'ws.edit': { return answer('fs_edit', argsOf(request)); }
      case 'ws.patch': return answer('fs_patch', { sessionId: request.sessionId, patch: request.patch });
      case 'ws.delete': return answer('fs_delete', { sessionId: request.sessionId, path: request.path });
      case 'ws.run': { return { ok: true, value: parseRun(await call('run_command', argsOf(request))) }; }
      case 'ws.verify': { return { ok: true, value: parseRun(await call('verify', argsOf(request))) }; }
      case 'ws.runStatus': return { ok: true, value: parseRun(await call('run_status', { runId: request.runId, waitSeconds: request.waitSeconds })) };
      case 'ws.runCancel': { const raw = await call('run_cancel', { runId: request.runId }); return { ok: true, value: { cancelled: (raw as Raw | null)?.cancelled === true } }; }
      case 'ws.checkpoint': return answer('checkpoint_create', { sessionId: request.sessionId, name: request.name });
      case 'ws.rollback': { return answer('rollback', argsOf(request)); }
      case 'ws.git': return { ok: true, value: parseGit(await call('git', { sessionId: request.sessionId, operation: request.operation })) };
      case 'activity.list': return { ok: true, value: parseActivity(await call('activity_list', {})) };
      case 'activity.run': return { ok: true, value: parseActivityRun(await call('activity_run', { runId: request.runId })) };
      case 'activity.close': {
        const session = parseSession(await call('activity_close_session', { sessionId: request.sessionId }));
        if (!session) throw new Error('The daemon answered with a session this window does not understand.');
        return { ok: true, value: session };
      }
      case 'setup.local': {
        const started = Date.now();
        const raw = await call('get_capabilities', {});
        return { ok: true, value: parseLocalCapabilities(raw, Date.now() - started) };
      }
      case 'setup.hub': {
        if (request.health) {
          try { return { ok: true, value: { kind: 'health', ...(await readHubHealth(call)) } }; }
          catch (error) {
            const message = daemonMessage(error);
            if (!toolMissing(message)) throw error;
            return { ok: true, value: { kind: 'list', servers: await readHubServers(call), healthUnavailable: message } };
          }
        }
        return { ok: true, value: { kind: 'list', servers: await readHubServers(call), healthUnavailable: null } };
      }
      case 'setup.desktop': {
        try { return { ok: true, value: { available: true, status: await readDesktopStatus(call) } }; }
        catch (error) {
          const message = daemonMessage(error);
          if (toolMissing(message)) return { ok: true, value: { available: false, reason: message } };
          throw error;
        }
      }
      case 'connector.approve': {
        if (!probes) throw new Error('This check is not available in this window.');
        const reply = await probes.approve(request.code);
        if (!reply.ok) return reply;
        return { ok: true, value: parseApproval(reply.value.output) };
      }
      case 'connector.identity': {
        if (!probes) throw new Error('This check is not available in this window.');
        const reply = await probes.identity();
        if (!reply.ok) return reply;
        return { ok: true, value: parseConnectorIdentity(reply.value.output) };
      }
      case 'update.status': {
        if (!probes?.updateStatus) throw new Error('Updates are not available in this window.');
        const reply = await probes.updateStatus();
        if (!reply.ok) return reply;
        return { ok: true, value: parseUpdateStatus(reply.value.output) };
      }
      case 'update.check': {
        if (!probes?.updateCheck) throw new Error('Updates are not available in this window.');
        const reply = await probes.updateCheck();
        if (!reply.ok) return reply;
        return { ok: true, value: parseUpdateStatus(reply.value.output) };
      }
      case 'update.policy': {
        if (!probes?.updatePolicy) throw new Error('Updates are not available in this window.');
        const reply = await probes.updatePolicy(request.policy);
        if (!reply.ok) return reply;
        return { ok: true, value: parseUpdatePolicy(reply.value.output) };
      }
      case 'update.apply': {
        if (!probes?.updateApply) throw new Error('Updates are not available in this window.');
        const reply = await probes.updateApply();
        if (!reply.ok) return reply;
        return { ok: true, value: parseUpdateApply(reply.value.output) };
      }
      case 'settings.installedApps': {
        if (!probes?.installedApps) throw new Error('Installed application detection is not available in this window.');
        const reply = await probes.installedApps();
        if (!reply.ok) return reply;
        return { ok: true, value: parseInstalledApps(reply.value.output) };
      }
      case 'setup.testWorkspace': {
        let workspace: string | null = request.workspace ?? null;
        if (!workspace) {
          const caps = parseLocalCapabilities(await call('get_capabilities', {}), 0);
          workspace = caps.readRoots[0] ?? null;
        }
        let protectedTarget = process.platform === 'win32' ? 'C:\\Windows\\System32' : '/etc';
        if (probes) {
          try {
            const cfg = probes.config();
            if (cfg.configPath) protectedTarget = cfg.configPath;
          } catch { /* fallback protected path */ }
        }
        let authorized: { passed: boolean; entriesCount: number | null; detail: string };
        if (!workspace) {
          authorized = { passed: false, entriesCount: null, detail: 'No authorized workspace folder is configured yet.' };
        } else {
          let openedId: string | null = null;
          try {
            const opened = parseSession(await call('session_open', { workspace, label: 'setup-workspace-test' }));
            if (!opened) throw new Error('The daemon answered with a session this window does not understand.');
            openedId = opened.id;
            const listing = parseListing(await call('fs_list', { sessionId: opened.id }));
            authorized = { passed: true, entriesCount: listing.entries.length, detail: `Listed ${listing.entries.length} item(s).` };
          } catch (error) {
            authorized = { passed: false, entriesCount: null, detail: daemonMessage(error) };
          } finally {
            if (openedId) {
              try { await call('session_close', { sessionId: openedId }); } catch { /* best-effort cleanup */ }
            }
          }
        }
        let protectedDenied: { passed: boolean; target: string; detail: string };
        try {
          const unexpected = parseSession(await call('session_open', { workspace: protectedTarget, label: 'setup-negative-test' }));
          if (unexpected) {
            try { await call('session_close', { sessionId: unexpected.id }); } catch { /* best-effort cleanup */ }
          }
          protectedDenied = { passed: false, target: protectedTarget, detail: 'Protected path was unexpectedly permitted.' };
        } catch (error) {
          protectedDenied = { passed: true, target: protectedTarget, detail: daemonMessage(error) };
        }
        return { ok: true, value: { passed: authorized.passed && protectedDenied.passed, workspace, authorized, protectedDenied } };
      }
      case 'setup.config': case 'setup.remote': case 'setup.task': {
        if (!probes) throw new Error('This check is not available in this window.');
        if (request.method === 'setup.config') return { ok: true, value: probes.config() };
        const reply = request.method === 'setup.remote' ? await probes.remoteStatus() : await probes.scheduledTask();
        if (!reply.ok) return reply;
        return { ok: true, value: request.method === 'setup.remote' ? parseRemoteStatus(reply.value.output) : parseScheduledTask(reply.value.output) };
      }
    }
  } catch (error) {
    return { ok: false, error: daemonMessage(error) };
  }
}
