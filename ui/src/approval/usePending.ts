import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Approval } from '../../shared/desktop-api';
import { useApp } from '../state/app-state';
import type { ApprovalMeta } from './context';

/** How often a window asks which requests wait for the owner (it also asks at once when the daemon announces a new one). */
export const PENDING_POLL_MS = 4_000;

export interface PendingState {
  pending: Approval[];
  /** False until the daemon has answered once, so a window never mistakes "not asked yet" for "nothing waits". */
  ready: boolean;
  online: boolean;
  /** Why the daemon's list could not be read at the last try (null when it could). The window says so instead of staying blank. */
  readError: string | null;
  refresh: () => Promise<void>;
  /** What the approval.requested events said about each request, by id. */
  announced: ReadonlyMap<string, ApprovalMeta>;
}

/** The requests waiting for the owner, from the daemon's own list (approvals_pending, which exists with or without computer use); the event only says "ask now" and carries the context. */
export function usePending(): PendingState {
  const { feed, state, request } = useApp();
  const online = state.link === 'online';
  const ask = useRef(request);
  useEffect(() => { ask.current = request; }, [request]);
  const [pending, setPending] = useState<Approval[]>([]);
  const [ready, setReady] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    const reply = await ask.current({ method: 'approvals.pending' });
    if (reply.ok) { setPending(reply.value.pendingApprovals); setReady(true); setReadError(null); }
    else setReadError(reply.error);
  }, []);

  const announced = useMemo(() => {
    const metas = new Map<string, ApprovalMeta>();
    let last = 0;
    for (const { seq, event } of feed) {
      if (event.type !== 'approval.requested') continue;
      metas.set(event.id, { detail: event.detail, project: event.project, label: event.label, work: event.work, reasons: event.reasons, standing: event.standing });
      last = seq;
    }
    return { metas, last };
  }, [feed]);

  useEffect(() => {
    if (!online) return;
    void refresh();
    const timer = setInterval(() => { void refresh(); }, PENDING_POLL_MS);
    return () => clearInterval(timer);
  }, [online, refresh, announced.last]);

  return { pending, ready, online, readError, refresh, announced: announced.metas };
}
