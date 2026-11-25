import type { TaskSummary } from '../../shared/api';
import { MAX_STOP_REASON, parseStop } from '../../shared/desktop-api';
import { SCREEN_IDS, type DaemonState, type NasBridge, type ScreenId } from '../../shared/contracts';
import { pillOf } from '../components/StatusPill';
import type { MessageKey } from '../i18n';

export interface CommandEnv {
  state: DaemonState;
  t: (key: MessageKey, params?: Record<string, string | number>) => string;
  num: (value: number) => string;
  request: NasBridge['request'];
  control: NasBridge['control'];
  openApp: (screen?: ScreenId) => void;
}

export interface CommandResult { lines: string[]; tone: 'ok' | 'bad' | 'info' }

export const MIN_ID_CHARS = 4;
const ACTIVE = new Set(['queued', 'running']);

/** "/status", "status" and "  /STATUS  " are the same command; everything after the first word is its argument text. */
export function parseCommand(input: string): { name: string; args: string[] } | null {
  const words = input.trim().replace(/^\//, '').split(/\s+/).filter(Boolean);
  const name = words[0]?.toLowerCase();
  return name ? { name, args: words.slice(1) } : null;
}

const line = (task: TaskSummary, env: CommandEnv): string =>
  env.t('cmd.tasksLine', { kind: task.kind, id: task.id.slice(0, 8), status: env.t(`status.${task.status}`) });

function fail(env: CommandEnv, reason: string): CommandResult { return { tone: 'bad', lines: [env.t('cmd.failed', { reason })] }; }

const CONFIRM_WORDS = new Set(['yes', 'confirm']);
/** The rule for every command that changes something (/cancel, /halt, /resume, /stop): it runs only with the word yes. */
export const confirmed = (args: string[]): boolean => args.some((word) => CONFIRM_WORDS.has(word.toLowerCase()));
const withoutYes = (args: string[]): string[] => args.filter((word) => !CONFIRM_WORDS.has(word.toLowerCase()));

/**
 * Runs one compact command. There is no language model behind this: a word that is not a command is answered as such. Every command maps to
 * something the daemon already offers (its tools, or its own halt and resume commands); nothing here can do more than the Tasks screen or the CLI.
 * A command that changes something asks first and runs only when it is typed again with yes, like the confirmations of the main window.
 */
export async function runCommand(input: string, env: CommandEnv): Promise<CommandResult> {
  const parsed = parseCommand(input);
  if (!parsed) return { tone: 'info', lines: [] };
  const { name, args } = parsed;
  const online = env.state.link === 'online';

  switch (name) {
    case 'help': case '?':
      return { tone: 'info', lines: [...env.t('cmd.helpText').split('\n'), ...env.t('cmd.helpDesktop').split('\n')] };

    case 'status': {
      const pill = pillOf(env.state.link, env.state.halted, env.state.relay);
      const word = (key: 'running' | 'queued' | 'succeeded' | 'failed' | 'cancelled'): string => `${env.t(`status.${key}`)} ${online ? env.num(env.state.counts[key] ?? 0) : '—'}`;
      const lines = [env.t('cmd.daemon', { state: env.t(pill.text) })];
      if (online) {
        lines.push(['running', 'queued', 'succeeded', 'failed', 'cancelled'].map((key) => word(key as 'running')).join(' · '));
        if (env.state.relay !== 'unknown') lines.push(env.t('cmd.relay', { state: env.t(env.state.relay === 'connected' ? 'relay.connected' : 'relay.disconnected') }));
        lines.push(env.t('cmd.halt', { state: env.t(env.state.halted ? 'halt.on' : 'halt.off') }));
      }
      return { tone: online ? 'ok' : 'bad', lines };
    }

    case 'tasks': {
      if (!online) return { tone: 'bad', lines: [env.t('cmd.notConnected')] };
      const reply = await env.request({ method: 'tasks.list' });
      if (!reply.ok) return fail(env, reply.error);
      const all = args[0]?.toLowerCase() === 'all';
      const shown = (all ? reply.value : reply.value.filter((task) => ACTIVE.has(task.status))).slice(0, all ? 8 : 12);
      if (shown.length === 0) return { tone: 'info', lines: [env.t(all ? 'cmd.tasksEmpty' : 'cmd.tasksNone')] };
      return { tone: 'ok', lines: shown.map((task) => line(task, env)) };
    }

    case 'open': {
      const target = args[0]?.toLowerCase();
      if (!target) { env.openApp(); return { tone: 'ok', lines: [env.t('cmd.openDone', { screen: 'NAS Agent Pro' })] }; }
      if (!(SCREEN_IDS as readonly string[]).includes(target)) return { tone: 'bad', lines: [env.t('cmd.openUnknown', { screen: target, screens: SCREEN_IDS.join(', ') })] };
      env.openApp(target as ScreenId);
      return { tone: 'ok', lines: [env.t('cmd.openDone', { screen: target })] };
    }

    case 'cancel': {
      const prefix = (withoutYes(args)[0] ?? '').toLowerCase();
      if (prefix.length < MIN_ID_CHARS) return { tone: 'bad', lines: [env.t('cmd.cancelUsage')] };
      if (!online) return { tone: 'bad', lines: [env.t('cmd.notConnected')] };
      const reply = await env.request({ method: 'tasks.list' });
      if (!reply.ok) return fail(env, reply.error);
      const matches = reply.value.filter((task) => ACTIVE.has(task.status) && task.id.toLowerCase().startsWith(prefix));
      if (matches.length === 0) return { tone: 'bad', lines: [env.t('cmd.cancelNone', { id: prefix })] };
      if (matches.length > 1) return { tone: 'bad', lines: [env.t('cmd.cancelMany', { n: env.num(matches.length), id: prefix })] };
      const task = matches[0]!;
      if (!confirmed(args)) return { tone: 'info', lines: [env.t('cmd.cancelAsk', { kind: task.kind, id: task.id.slice(0, 8), prefix })] };
      const result = await env.request({ method: 'tasks.cancel', id: task.id });
      if (!result.ok) return fail(env, result.error);
      return result.value.cancelled ? { tone: 'ok', lines: [env.t('cmd.cancelDone', { kind: task.kind, id: task.id.slice(0, 8) })] } : { tone: 'bad', lines: [env.t('cmd.cancelRefused')] };
    }

    case 'halt': case 'resume': {
      if (!confirmed(args)) return { tone: 'info', lines: [env.t(name === 'halt' ? 'cmd.haltAsk' : 'cmd.resumeAsk')] };
      const result = await env.control(name);
      if (!result.ok) return fail(env, result.error);
      return { tone: 'ok', lines: [env.t(name === 'halt' ? 'cmd.haltDone' : 'cmd.resumeDone')] };
    }

    case 'stop': return stopDesktop(args, env);
    case 'approvals': return approvals(env);

    default:
      return { tone: 'bad', lines: [env.t('cmd.unknown', { name })] };
  }
}

/**
 * /stop asks first; /stop yes [reason] throws the desktop emergency stop through the daemon's command line (cli.js desktop-stop), the
 * owner's own command, never an MCP tool. It works while the daemon is unreachable too: the stop is a file the daemon reads. The answer
 * is the command line's own: the stop is reported as on only when the command printed a stop state that says so.
 */
async function stopDesktop(args: string[], env: CommandEnv): Promise<CommandResult> {
  if (!CONFIRM_WORDS.has(args[0]?.toLowerCase() ?? '')) return { tone: 'info', lines: [env.t('cmd.stopAsk')] };
  // The reason is everything after yes (so a reason may itself contain the word).
  const reason = args.slice(1).join(' ').trim();
  if (reason.length > MAX_STOP_REASON) return { tone: 'bad', lines: [env.t('cmd.stopUsage', { n: env.num(MAX_STOP_REASON) })] };
  const result = await env.control(reason ? { method: 'desktop-stop', reason } : { method: 'desktop-stop' });
  if (!result.ok) return fail(env, result.error);
  let stop: ReturnType<typeof parseStop> = null;
  try { stop = parseStop(JSON.parse(result.value.output)); } catch { /* not the stop state: reported below as unconfirmed */ }
  if (!stop?.stopped) return { tone: 'bad', lines: [env.t('cmd.stopUnclear', { output: result.value.output.slice(0, 200) || '—' })] };
  return { tone: 'ok', lines: [env.t('cmd.stopDone', { at: stop.at ?? '—' })] };
}

/** /approvals lists the requests waiting for the owner, as desktop_status reports them to the PC. Deciding is done on the Computer control screen. */
async function approvals(env: CommandEnv): Promise<CommandResult> {
  if (env.state.link !== 'online') return { tone: 'bad', lines: [env.t('cmd.notConnected')] };
  const reply = await env.request({ method: 'desktop.status' });
  if (!reply.ok) return fail(env, reply.error);
  const pending = reply.value.pendingApprovals;
  if (pending === null) return { tone: 'bad', lines: [env.t('cmd.approvalsUnavailable')] };
  if (pending.length === 0) return { tone: 'ok', lines: [env.t('cmd.approvalsNone')] };
  const lines = pending.slice(0, 8).map((item) => env.t('cmd.approvalsLine', { action: item.action, detail: item.detail, origin: item.origin, id: item.id.slice(0, 8) }));
  return { tone: 'ok', lines: [...lines, env.t('cmd.approvalsHint')] };
}
