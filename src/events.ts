import { EventEmitter } from 'node:events';
import type { JobKind, JobOrigin, JobStatus } from './types.js';

/** Everything a desktop UI, a character animation or a monitor needs to follow the daemon. Version the union, never repurpose a member. */
export type AgentEvent =
  | { type: 'daemon.started'; at: string; pid: number }
  | { type: 'daemon.stopping'; at: string }
  | { type: 'task.started'; at: string; id: string; kind: JobKind; origin: JobOrigin; attempt: number }
  | { type: 'task.finished'; at: string; id: string; kind: JobKind; status: JobStatus }
  | { type: 'task.requeued'; at: string; id: string; kind: JobKind; status: JobStatus; reason: string }
  | { type: 'halt.changed'; at: string; halted: boolean }
  | { type: 'relay.changed'; at: string; connected: boolean }
  | { type: 'permissions.changed'; at: string; source: 'config' | 'approved' | 'lockdown'; digest?: string; error?: string; lockdown?: boolean }
  // Session runs (run_command, verify, shell_run) and requests that wait for the owner: what a live monitor shows. Added 2026-11-26.
  // project / label / work (added 2026-11-27) say what the run belongs to: the folder's name, the session label (a client may put the conversation's name there) and the work item's title; via says whether it needed the owner.
  | { type: 'run.started'; at: string; id: string; sessionId: string; origin: JobOrigin; command: string; workspace: string; detail: string } & RunContext & { via?: RunVia }
  | { type: 'run.output'; at: string; id: string; tail: string }
  | { type: 'run.finished'; at: string; id: string; status: 'succeeded' | 'failed' | 'timeout' | 'cancelled'; exitCode: number | null; durationMs: number }
  | { type: 'approval.requested'; at: string; id: string; origin: JobOrigin; action: string; detail: string } & RunContext & { sessionId?: string; reasons?: string[]; standing?: boolean };

/** What a run or a request belongs to, as far as the daemon knows it. All parts are optional: a client that names nothing leaves only the folder. */
export interface RunContext { project?: string; label?: string; work?: string }
/** How a script got to run: at once, after the owner approved this script, under an approval of that kind the owner gave earlier, or under Developer Mode (added 2026-12-01; a client that does not know it shows no badge). */
export type RunVia = 'direct' | 'approved' | 'standing' | 'developer';

export const AGENT_EVENT_VERSION = 1;

/** Longest text an event carries; a monitor shows the end of the output, the whole of it stays in the run record. */
export const EVENT_TEXT_CHARS = 1_500;

export class AgentEvents {
  private readonly emitter = new EventEmitter();
  emit(event: AgentEvent): void { this.emitter.emit('event', event); }
  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.emitter.on('event', listener);
    return () => { this.emitter.off('event', listener); };
  }
}

/**
 * The feed of session runs. Sessions are created deep inside the workbench and have no reference to the daemon's emitter, so they publish here
 * and the local event stream (src/mcp-http.ts) forwards both. Only runs of the process that serves the stream are seen.
 */
export const sessionFeed = new AgentEvents();

/** Publishing must never break the work it reports on. */
export function publish(event: AgentEvent): void { try { sessionFeed.emit(event); } catch { /* a listener failed; the run goes on */ } }
