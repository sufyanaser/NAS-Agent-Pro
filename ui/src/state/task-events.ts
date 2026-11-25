import { useMemo } from 'react';
import { useApp } from './app-state';
import { useDebounced } from './remote';

/** Refetches after task events wait for a burst to settle, so ten events in a second cost one request. */
export const TASK_EVENT_SETTLE_MS = 500;

/** The sequence number of the latest task event, settled: the lists that follow the daemon's tasks refetch when it changes. */
export function useTaskEventKey(): number {
  const { feed } = useApp();
  const last = useMemo(() => [...feed].reverse().find(({ event }) => event.type.startsWith('task.'))?.seq ?? 0, [feed]);
  return useDebounced(last, TASK_EVENT_SETTLE_MS);
}
