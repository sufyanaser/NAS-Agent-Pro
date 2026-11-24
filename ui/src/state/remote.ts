import { useEffect, useEffectEvent, useState } from 'react';
import type { ApiReply } from '../../shared/api';

export interface Remote<T> {
  data: T | undefined;
  error: string | undefined;
  /** A request for the current key is in flight. */
  loading: boolean;
  reload: () => void;
}

/**
 * Loads something from the daemon. A new key (or reload) fetches again; the previous answer stays on screen meanwhile when keepPrevious is set,
 * so a list that refreshes after every task event does not flash empty. Answers that arrive for an old key are dropped.
 */
export function useRemote<T>(key: string, load: () => Promise<ApiReply<T>>, enabled: boolean, keepPrevious = false): Remote<T> {
  const [tick, setTick] = useState(0);
  const [answer, setAnswer] = useState<{ id: string; reply: ApiReply<T> } | null>(null);
  const id = `${key}#${tick}`;
  const run = useEffectEvent(load);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void run().then((reply) => { if (active) setAnswer({ id, reply }); });
    return () => { active = false; };
  }, [id, enabled]);

  const usable = answer !== null && (answer.id === id || keepPrevious) ? answer.reply : null;
  return {
    data: usable?.ok ? usable.value : undefined,
    error: usable && !usable.ok ? usable.error : undefined,
    loading: enabled && answer?.id !== id,
    reload: () => setTick((value) => value + 1),
  };
}

/** The value after it has stopped changing for `ms` (used for search boxes). */
export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
