import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { MONITOR_EVENT_LIMIT, type Handoff, type Monitor, type MonitorEvent, type MonitorReport } from '../../shared/desktop-api';
import { useApp } from './app-state';
import { usePageVisible } from './visibility';

/** How often the Monitoring section asks bridge_monitor for news (the daemon has no event for it on the window's feed). */
export const MONITOR_POLL_MS = 3_000;
/** The most events the window keeps; older ones leave as newer ones arrive. */
export const MAX_MONITOR_EVENTS = MONITOR_EVENT_LIMIT;

/** The incoming events the window does not have yet: only those after the newest one it holds, each sequence number once, oldest first. */
export function newEvents(known: readonly MonitorEvent[], incoming: readonly MonitorEvent[]): MonitorEvent[] {
  const last = known.length > 0 ? known[known.length - 1]!.seq : 0;
  const bySeq = new Map<number, MonitorEvent>();
  for (const event of incoming) if (event.seq > last && !bySeq.has(event.seq)) bySeq.set(event.seq, event);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** What is kept after an answer: the events already held, then the new ones, cut to the newest `max`. Nothing is ever listed twice. */
export function mergeEvents(known: readonly MonitorEvent[], incoming: readonly MonitorEvent[], max = MAX_MONITOR_EVENTS): MonitorEvent[] {
  const added = newEvents(known, incoming);
  return (added.length === 0 ? [...known] : [...known, ...added]).slice(-max);
}

/**
 * The number to pass as `after` next time: the daemon's cursor, never behind what was already asked for or received, so an answer that
 * arrives late or without a cursor cannot make the window ask for the same events again.
 */
export function nextCursor(previous: number | null, report: Pick<MonitorReport, 'cursor' | 'events'>): number | null {
  const seen = report.events.length > 0 ? report.events[report.events.length - 1]!.seq : null;
  const values = [previous, report.cursor, seen].filter((value): value is number => value !== null);
  return values.length > 0 ? Math.max(...values) : null;
}

export interface MonitorView {
  /** undefined until the first answer; afterwards the daemon's latest list (kept when a later poll fails). */
  monitors: Monitor[] | undefined;
  handoffs: Handoff[];
  /** Oldest first, at most MAX_MONITOR_EVENTS. */
  events: MonitorEvent[];
  /** Why the latest poll failed; the last good lists stay. */
  error: string | undefined;
  /** How many events the latest poll added (0 on the first answer and when it brought none): the short status that is announced. */
  fresh: number;
  /** When the latest answer arrived (the window's clock); null before the first one. Times of that same day are shown without the date. */
  answeredAt: number | null;
  /** Asks again at once (after starting or stopping a watch). */
  reload: () => void;
}

interface Held { monitors: Monitor[] | undefined; handoffs: Handoff[]; events: MonitorEvent[]; error: string | undefined; fresh: number; answeredAt: number | null }

/**
 * bridge_monitor, polled every three seconds while `enabled` (the Monitoring section is on screen and the daemon is online) and the
 * window is visible; a hidden window does not ask, and asks again as soon as it is shown. Each poll passes the cursor of the last one,
 * so only new events travel and none is listed twice.
 */
export function useBridgeMonitor(enabled: boolean): MonitorView {
  const { request } = useApp();
  const visible = usePageVisible();
  const [held, setHeld] = useState<Held>({ monitors: undefined, handoffs: [], events: [], error: undefined, fresh: 0, answeredAt: null });
  const [kick, setKick] = useState(0);
  const cursor = useRef<number | null>(null);

  const poll = useEffectEvent(async (live: () => boolean): Promise<void> => {
    const after = cursor.current;
    const reply = await request(after === null ? { method: 'bridge.monitor' } : { method: 'bridge.monitor', after });
    if (!live()) return;
    if (!reply.ok) { setHeld((before) => ({ ...before, error: reply.error, fresh: 0 })); return; }
    cursor.current = nextCursor(cursor.current, reply.value);
    const answeredAt = Date.now();
    setHeld((before) => ({
      monitors: reply.value.monitors, handoffs: reply.value.handoffs, events: mergeEvents(before.events, reply.value.events), error: undefined, answeredAt,
      // The first answer is the state of things, not news.
      fresh: before.monitors === undefined ? 0 : newEvents(before.events, reply.value.events).length,
    }));
  });

  useEffect(() => {
    if (!enabled || !visible) return;
    let live = true; let asking = false;
    const ask = (): void => {
      if (asking) return; // a slow answer is not asked for twice
      asking = true;
      void poll(() => live).finally(() => { asking = false; });
    };
    ask();
    const timer = setInterval(ask, MONITOR_POLL_MS);
    return () => { live = false; clearInterval(timer); };
  }, [enabled, visible, kick]);

  return { ...held, reload: () => setKick((value) => value + 1) };
}
