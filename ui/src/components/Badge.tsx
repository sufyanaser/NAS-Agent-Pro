import type { ReactNode } from 'react';
import type { JobStatus } from '../../shared/contracts';
import type { Tone } from '../state/mascot-state';

export const TASK_TONE: Record<JobStatus, Tone> = { queued: 'idle', running: 'warn', succeeded: 'ok', failed: 'bad', cancelled: 'idle' };

/** A small status label. The meaning is always in the text; colour only reinforces it. */
export function Badge({ tone, children }: { tone: Tone; children: ReactNode }): ReactNode {
  return (
    <span className="pill" data-tone={tone}>
      <span className="dot" aria-hidden="true" />
      <span className="pill-text">{children}</span>
    </span>
  );
}
