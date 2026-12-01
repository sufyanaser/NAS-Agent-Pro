import { APPROVAL_COUNTDOWN_SECONDS } from '../../shared/contracts';

/** Whole seconds left before a waiting request is decided by its countdown; 0 when the time is up or the time cannot be read. */
export function countdownLeft(createdAt: string, now: number, seconds: number = APPROVAL_COUNTDOWN_SECONDS): number {
  const started = Date.parse(createdAt);
  if (!Number.isFinite(started)) return 0;
  return Math.max(0, Math.ceil(seconds - (now - started) / 1_000));
}
