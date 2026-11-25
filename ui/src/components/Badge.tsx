import type { ReactNode } from 'react';
import type { Tone } from '../state/mascot-state';

/**
 * The one tone map of the window, used for every status word the daemon reports (tasks, desktop tasks and steps, command runs, work
 * items, sessions, routes, hub servers, skills, the setup wizard). Green: healthy or finished. Active (neutral, outlined): in progress.
 * Amber: needs the owner (halted, blocked, waiting for an approval, partly verified, interrupted). Red: failed or dangerous. Idle (grey):
 * nothing to do (queued, cancelled, skipped, not run, not verified, off). A word the daemon adds later falls back to idle.
 */
export const STATUS_TONE: Readonly<Record<string, Tone>> = {
  // healthy, finished
  succeeded: 'ok', done: 'ok', completed: 'ok', VERIFIED: 'ok', connected: 'ok', reachable: 'ok', available: 'ok', enabled: 'ok', verified: 'ok',
  // in progress
  running: 'active', sending: 'active', open: 'active',
  // needs the owner
  waiting_approval: 'warn', blocked: 'warn', halted: 'warn', interrupted: 'warn', needs_human: 'warn', 'PARTLY VERIFIED': 'warn', equivalent: 'warn', script: 'warn',
  // failed, danger
  failed: 'bad', FAILED: 'bad', timeout: 'bad', stopped: 'bad', unreachable: 'bad', unavailable: 'bad', invalid: 'bad', denied: 'bad',
  // nothing to do
  queued: 'idle', pending: 'idle', cancelled: 'idle', skipped: 'idle', 'NOT VERIFIED': 'idle', closed: 'idle', disabled: 'idle', idle: 'idle',
};

export const toneOf = (status: string): Tone => STATUS_TONE[status] ?? 'idle';

/** A small status label. The meaning is always in the text; colour only reinforces it. */
export function Badge({ tone, children }: { tone: Tone; children: ReactNode }): ReactNode {
  return (
    <span className="pill" data-tone={tone}>
      <span className="dot" aria-hidden="true" />
      <span className="pill-text">{children}</span>
    </span>
  );
}

/** A badge whose colour comes from the status word itself, through the one map above. */
export function StatusBadge({ status, children }: { status: string; children: ReactNode }): ReactNode {
  return <Badge tone={toneOf(status)}>{children}</Badge>;
}
