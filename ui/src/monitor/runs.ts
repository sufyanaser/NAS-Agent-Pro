import type { FeedEntry, JobOrigin, RunStatus, RunVia } from '../../shared/contracts';

/** One command run as the live monitor shows it, put together from the daemon's run events. */
export interface RunView {
  id: string; command: string; origin: JobOrigin; workspace: string; detail: string; startedAt: string;
  /** Which project, conversation and work item the run belongs to, when the daemon said (null: it did not). */
  project: string | null; label: string | null; work: string | null;
  /** How the run was allowed: straight away, after the owner approved it, or by a standing grant. */
  via: RunVia | null;
  /** The end of the output as last reported. */
  tail: string;
  status: 'running' | RunStatus;
  exitCode: number | null; durationMs: number | null; finishedAt: string | null;
}

/**
 * The runs the feed knows about, oldest first. A run that started before this window opened has no start event and is not shown.
 * No command survives a daemon restart, so a run still open when the daemon starts again is shown as stopped.
 */
export function buildRuns(feed: readonly FeedEntry[]): RunView[] {
  const runs = new Map<string, RunView>();
  for (const { event } of feed) {
    if (event.type === 'run.started') {
      runs.set(event.id, { id: event.id, command: event.command, origin: event.origin, workspace: event.workspace, detail: event.detail, startedAt: event.at,
        project: event.project ?? null, label: event.label ?? null, work: event.work ?? null, via: event.via ?? null,
        tail: '', status: 'running', exitCode: null, durationMs: null, finishedAt: null });
    } else if (event.type === 'run.output') {
      const run = runs.get(event.id);
      if (run) run.tail = event.tail;
    } else if (event.type === 'run.finished') {
      const run = runs.get(event.id);
      if (run) { run.status = event.status; run.exitCode = event.exitCode; run.durationMs = event.durationMs; run.finishedAt = event.at; }
    } else if (event.type === 'daemon.started') {
      for (const run of runs.values()) if (run.status === 'running') { run.status = 'cancelled'; run.finishedAt = event.at; }
    }
  }
  return [...runs.values()];
}

/** 8s, 3m 05s, 1h 02m: short enough for a narrow window, the same in both languages (Latin digits). */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600); const minutes = Math.floor((total % 3600) / 60); const seconds = total % 60;
  const two = (value: number): string => String(value).padStart(2, '0');
  if (hours > 0) return `${hours}h ${two(minutes)}m`;
  if (minutes > 0) return `${minutes}m ${two(seconds)}s`;
  return `${seconds}s`;
}
