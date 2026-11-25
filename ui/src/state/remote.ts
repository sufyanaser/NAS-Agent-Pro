import { useEffect, useEffectEvent, useState } from 'react';
import type { ApiReply } from '../../shared/api';

export interface Remote<T> {
  /** The answer for the current key; with keepPrevious, the last answer that worked until a newer one arrives. */
  data: T | undefined;
  /** Why the latest request failed. With keepPrevious it is reported next to the last good `data`, which stays on screen. */
  error: string | undefined;
  /** A request for the current key is in flight. */
  loading: boolean;
  reload: () => void;
}

/**
 * Loads something from the daemon. A new key (or reload) fetches again; with keepPrevious the last good answer stays on screen
 * meanwhile, and also when a refresh fails (the failure is reported in `error` beside it), so a list that refreshes after every task
 * event, or a status that is polled, never flashes empty and one failed poll never removes what was shown. Answers that arrive for an
 * old key are dropped.
 */
export function useRemote<T>(key: string, load: () => Promise<ApiReply<T>>, enabled: boolean, keepPrevious = false): Remote<T> {
  const [tick, setTick] = useState(0);
  // The latest answer, and the latest one that worked (kept across failed refreshes).
  const [answer, setAnswer] = useState<{ id: string; reply: ApiReply<T>; good: { value: T } | null } | null>(null);
  const id = `${key}#${tick}`;
  const run = useEffectEvent(load);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void run().then((reply) => {
      if (active) setAnswer((before) => ({ id, reply, good: reply.ok ? { value: reply.value } : before?.good ?? null }));
    });
    return () => { active = false; };
  }, [id, enabled]);

  const usable = answer !== null && (answer.id === id || keepPrevious) ? answer.reply : null;
  const data = usable?.ok ? usable.value : keepPrevious ? answer?.good?.value : undefined;
  return {
    data,
    error: usable && !usable.ok ? usable.error : undefined,
    loading: enabled && answer?.id !== id,
    reload: () => setTick((value) => value + 1),
  };
}

/** The value after it has stopped changing for `ms` (used for search boxes and for refetches after bursts of task events). */
export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
