import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentEvent, RunVia } from './events.js';
import type { Config } from './types.js';

/**
 * The activity log: what the agent did, in a form another person or tool (Claude, ChatGPT, Codex) can pick up after a break or a crash.
 *
 * Three files, all written by the daemon from its own event feed (nothing the model says is trusted or needed):
 *   <dir>/<date>.jsonl                  one JSON object per line, every finished run, every approval request and the main system events
 *   <dir>/conversations/<name>-<id>.md  the story of one session in order, in plain Markdown (appended)
 *   <dir>/latest.md                     the newest entries across all sessions, newest first: the file to hand to another tool
 *
 * It lives outside the state directory on purpose (the state directory is never readable by a job, so a log kept there could not be read by
 * the tool that has to continue the work). Secrets are redacted before anything is written. Writing never fails a run.
 */

const SCRIPT_CHARS = 1_500;
const OUTPUT_CHARS = 1_200;
const TEXT_CHARS = 300;
const LATEST_ENTRIES = 40;

export interface ActivityEntry {
  at: string;
  kind: 'run' | 'approval' | 'system';
  id?: string; sessionId?: string; project?: string; label?: string; work?: string; origin?: string; workspace?: string;
  command?: string; via?: RunVia; script?: string; status?: string; exitCode?: number | null; durationMs?: number; startedAt?: string; output?: string;
  action?: string; reasons?: string[]; standing?: boolean; note?: string;
}

/** Where the log goes: NAS_AGENT_ACTIVITY_DIR, else `logs/activity` next to the state directory (inside the project, ignored by Git). */
export function activityLogDir(config: Pick<Config, 'stateDir'>, env: NodeJS.ProcessEnv = process.env): string {
  const chosen = env.NAS_AGENT_ACTIVITY_DIR?.trim();
  return chosen ? chosen : join(dirname(config.stateDir), 'logs', 'activity');
}

const REDACTIONS: readonly [RegExp, string][] = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$1 [redacted]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[redacted jwt]'],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, '[redacted key]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[redacted key]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[redacted key]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[redacted key]'],
  [/\b((?:api[_-]?key|secret|token|password|passwd|pwd|authorization)\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s;,&|]+)/gi, '$1[redacted]'],
];

/** Removes anything that looks like a credential. A tripwire for the ordinary case, like the shell classifier; it cannot prove a text is clean. */
export function redact(text: string): string {
  let out = text;
  for (const [pattern, replacement] of REDACTIONS) out = out.replace(pattern, replacement);
  return out;
}

const cut = (text: string, limit: number, keep: 'start' | 'end'): string => (text.length <= limit ? text : keep === 'start' ? `${text.slice(0, limit)}\n…[cut, ${text.length - limit} more characters]` : `…[cut, ${text.length - limit} earlier characters]\n${text.slice(-limit)}`);
const clean = (text: string | undefined, limit: number, keep: 'start' | 'end' = 'start'): string | undefined => (text === undefined ? undefined : cut(redact(text), limit, keep));
const slug = (value: string): string => value.normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'session';
const localDay = (iso: string): string => { const date = new Date(iso); return Number.isNaN(date.getTime()) ? iso.slice(0, 10) : date.toLocaleDateString('sv-SE'); };
const localTime = (iso: string): string => { const date = new Date(iso); return Number.isNaN(date.getTime()) ? iso : date.toLocaleTimeString('sv-SE'); };
const seconds = (ms: number): string => (ms < 1_000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1_000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1_000)} s`);
const fence = (body: string, language = ''): string => `\`\`\`${language}\n${body.replace(/```/g, '`​``')}\n\`\`\``;

/** One entry as Markdown: what ran or was asked, for which conversation, how it ended, and the end of its output. */
export function renderEntry(entry: ActivityEntry): string {
  const where = [entry.project ? `Project: ${entry.project}` : '', entry.label ? `Conversation: ${entry.label}` : '', entry.work ? `Work item: ${entry.work}` : ''].filter(Boolean).join(' · ');
  const lines: string[] = [];
  if (entry.kind === 'run') {
    const outcome = (entry.status ?? 'unknown').toUpperCase();
    lines.push(`## ${localDay(entry.at)} ${localTime(entry.at)} — ${entry.command ?? 'run'} — ${outcome}${entry.exitCode !== undefined && entry.exitCode !== null ? ` (exit ${entry.exitCode})` : ''}${entry.durationMs !== undefined ? ` in ${seconds(entry.durationMs)}` : ''}`);
    if (where) lines.push(`- ${where}`);
    if (entry.workspace) lines.push(`- Folder: ${entry.workspace}`);
    lines.push(`- Origin: ${entry.origin ?? 'unknown'}${entry.via && entry.via !== 'direct' ? ` · needed the owner: ${entry.via === 'approved' ? 'approved for this script' : 'covered by an earlier approval of this kind'}` : ''}`);
    if (entry.script) lines.push('', 'Script / arguments:', fence(entry.script, entry.command === 'shell' ? 'powershell' : ''));
    if (entry.output) lines.push('', 'End of the output:', fence(entry.output));
  } else if (entry.kind === 'approval') {
    lines.push(`## ${localDay(entry.at)} ${localTime(entry.at)} — approval requested (${entry.action ?? 'unknown'})`);
    if (where) lines.push(`- ${where}`);
    lines.push(`- Origin: ${entry.origin ?? 'unknown'}${entry.reasons?.length ? ` · held because it ${entry.reasons.join('; ')}` : ''}${entry.standing ? ' · an approval also covers later scripts of this kind' : ''}`);
    if (entry.script) lines.push('', 'What it asks to do:', fence(entry.script));
    lines.push('', `Request id: ${entry.id ?? 'unknown'} (the decision is the owner's, on the PC; it is not recorded here)`);
  } else {
    lines.push(`## ${localDay(entry.at)} ${localTime(entry.at)} — ${entry.note ?? 'system event'}`);
  }
  return lines.join('\n');
}

const HEADER = [
  '# NAS Agent Pro — recent activity (handoff)',
  '',
  'Written by the daemon from its own event feed, newest first. Read it to continue work that another tool started, after a break or a failure.',
  'Secrets are redacted; long scripts and outputs are cut. Every finished run is in the daily `.jsonl` file beside this one (one JSON object per line).',
  'A run that is not listed here did not finish (or the daemon stopped first: see the “daemon stopped” entries). The owner decides approvals on the PC; whether a request was approved shows in the run that followed it (“needed the owner”).',
  '',
].join('\n');

type RunStarted = Extract<AgentEvent, { type: 'run.started' }>;
interface Source { subscribe(listener: (event: AgentEvent) => void): () => void }

export class ActivityLog {
  private readonly started = new Map<string, RunStarted>();
  private readonly tails = new Map<string, string>();
  private recent: ActivityEntry[] = [];
  private detach: (() => void)[] = [];

  constructor(readonly dir: string, private readonly report: (message: string) => void = () => undefined) {
    try { mkdirSync(join(dir, 'conversations'), { recursive: true }); this.recent = this.loadRecent(); }
    catch (error) { this.report(`activity log: cannot prepare ${dir}: ${error instanceof Error ? error.message : String(error)}`); }
  }

  /** Listens to one or more event sources (the daemon's events and the session feed). */
  attach(...sources: Source[]): void { for (const source of sources) this.detach.push(source.subscribe((event) => this.handle(event))); }

  /** Stops listening and records the runs that were still going as interrupted. */
  close(): void {
    for (const stop of this.detach) stop();
    this.detach = [];
    for (const run of [...this.started.values()]) this.finish(run, 'interrupted', null, undefined, new Date().toISOString(), 'the daemon stopped while it ran');
  }

  /** The entries held for latest.md, oldest first. */
  entries(): readonly ActivityEntry[] { return this.recent; }

  handle(event: AgentEvent): void {
    try {
      switch (event.type) {
        case 'run.started': this.started.set(event.id, event); break;
        case 'run.output': if (this.started.has(event.id)) this.tails.set(event.id, event.tail); break;
        case 'run.finished': {
          const run = this.started.get(event.id);
          if (run) this.finish(run, event.status, event.exitCode, event.durationMs, event.at);
          break;
        }
        case 'approval.requested':
          this.write({ at: event.at, kind: 'approval', id: event.id, sessionId: event.sessionId, project: event.project, label: clean(event.label, TEXT_CHARS), work: clean(event.work, TEXT_CHARS), origin: event.origin,
            action: event.action, reasons: event.reasons, standing: event.standing, script: clean(event.detail, SCRIPT_CHARS) });
          break;
        case 'daemon.started': this.write({ at: event.at, kind: 'system', note: `daemon started (pid ${event.pid})` }); break;
        case 'daemon.stopping': this.write({ at: event.at, kind: 'system', note: 'daemon stopped' }); break;
        case 'halt.changed': this.write({ at: event.at, kind: 'system', note: event.halted ? 'HALT switch set: every run is stopped' : 'halt switch cleared' }); break;
        case 'task.finished': this.write({ at: event.at, kind: 'system', id: event.id, status: event.status, note: `task ${event.kind} ${event.status}` }); break;
        default: break;
      }
    } catch (error) { this.report(`activity log: ${error instanceof Error ? error.message : String(error)}`); }
  }

  private finish(run: RunStarted, status: string, exitCode: number | null, durationMs: number | undefined, at: string, note?: string): void {
    const tail = this.tails.get(run.id);
    this.started.delete(run.id); this.tails.delete(run.id);
    this.write({ at, kind: 'run', id: run.id, sessionId: run.sessionId, project: run.project, label: clean(run.label, TEXT_CHARS), work: clean(run.work, TEXT_CHARS), origin: run.origin, workspace: run.workspace,
      command: run.command, via: run.via, script: clean(run.detail, SCRIPT_CHARS), status, exitCode, durationMs, startedAt: run.at, output: clean([tail, note ? `[${note}]` : ''].filter(Boolean).join('\n') || undefined, OUTPUT_CHARS, 'end') });
  }

  private write(entry: ActivityEntry): void {
    const compact = Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined)) as unknown as ActivityEntry;
    appendFileSync(join(this.dir, `${localDay(compact.at)}.jsonl`), `${JSON.stringify(compact)}\n`, 'utf8');
    this.recent = [...this.recent, compact].slice(-LATEST_ENTRIES);
    if (compact.sessionId && compact.kind !== 'system') this.appendConversation(compact);
    this.writeLatest();
  }

  private appendConversation(entry: ActivityEntry): void {
    const file = join(this.dir, 'conversations', `${slug(entry.label ?? entry.project ?? 'session')}-${(entry.sessionId ?? '').slice(0, 8)}.md`);
    const fresh = !existsSync(file);
    const title = [entry.label, entry.project, entry.work].filter(Boolean).join(' — ');
    appendFileSync(file, `${fresh ? `# ${title || 'Session'}\n\nSession ${entry.sessionId}${entry.workspace ? ` · folder ${entry.workspace}` : ''}. Oldest first.\n\n` : ''}${renderEntry(entry)}\n\n`, 'utf8');
  }

  private writeLatest(): void {
    const body = `${HEADER}\n${[...this.recent].reverse().map(renderEntry).join('\n\n')}\n`;
    const file = join(this.dir, 'latest.md');
    const temporary = `${file}.tmp`;
    try { writeFileSync(temporary, body, 'utf8'); renameSync(temporary, file); }
    catch { writeFileSync(file, body, 'utf8'); }
  }

  /** After a restart the newest day's file refills latest.md, so the handoff does not start empty. */
  private loadRecent(): ActivityEntry[] {
    const days = readdirSync(this.dir).filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort();
    const out: ActivityEntry[] = [];
    for (const name of days.slice(-2)) {
      for (const line of readFileSync(join(this.dir, name), 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try { const parsed = JSON.parse(line) as ActivityEntry; if (typeof parsed.at === 'string' && typeof parsed.kind === 'string') out.push(parsed); } catch { /* a half-written line */ }
      }
    }
    return out.slice(-LATEST_ENTRIES);
  }
}
