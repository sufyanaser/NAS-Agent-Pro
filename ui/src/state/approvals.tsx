import { createContext, useContext, useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import type { DaemonState } from '../../shared/contracts';
import { useApp } from './app-state';
import { usePageVisible } from './visibility';

/** How often the window asks whether a desktop request is waiting for the owner (the daemon has no event for it). */
export const APPROVALS_POLL_MS = 15_000;

/** The approvals are asked for only while the daemon is online and reports computer use (permitted applications) at all. */
export const asksForApprovals = (state: DaemonState): boolean => state.link === 'online' && (state.capabilities?.computerUse.length ?? 0) > 0;

/**
 * The number of desktop requests waiting for the owner's decision, read from desktop_status every 15 seconds while the window is
 * visible; null when it is not known (computer use off, daemon offline, not reported, or not asked yet). A failed poll keeps the last
 * number: it is the daemon's count, not a guess, and the next poll replaces it.
 */
export function usePendingApprovals(): number | null {
  const { state, request } = useApp();
  const visible = usePageVisible();
  const enabled = asksForApprovals(state);
  const [count, setCount] = useState<number | null>(null);
  const poll = useEffectEvent(async (): Promise<number | null | undefined> => {
    const reply = await request({ method: 'desktop.status' });
    if (!reply.ok) return undefined;
    return reply.value.pendingApprovals === null ? null : reply.value.pendingApprovals.length;
  });

  useEffect(() => {
    if (!enabled || !visible) return;
    let live = true;
    const ask = (): void => { void poll().then((next) => { if (live && next !== undefined) setCount(next); }); };
    ask();
    const timer = setInterval(ask, APPROVALS_POLL_MS);
    return () => { live = false; clearInterval(timer); };
  }, [enabled, visible]);
  return enabled ? count : null;
}

const Context = createContext<number | null>(null);

/** One poll per window, shared by the navigation badge, the Overview and the companion. */
export function ApprovalsProvider({ children }: { children: ReactNode }): ReactNode {
  const count = usePendingApprovals();
  return <Context.Provider value={count}>{children}</Context.Provider>;
}

/** Waiting desktop approvals, or null when not known. Outside a provider it is always null. */
export const useApprovals = (): number | null => useContext(Context);
