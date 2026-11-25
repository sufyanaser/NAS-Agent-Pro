import type { DaemonState, FeedEntry } from '../../shared/contracts';
import type { MessageKey } from '../i18n';

// Maps real daemon state to the original NASai poses and animation sequences, exactly as listed in docs/ROADMAP.md ("Mapping to real agent states").
export type Pose = 'mascot' | 'thinking' | 'working' | 'success' | 'attention';
export type Enter = 'arrive' | 'celebrate' | 'none';
export type Loop = 'float' | 'breathe' | 'working' | 'none';
/** ok: healthy or finished; active: in progress; warn: needs the owner; bad: failed or danger; idle: nothing to do. */
export type Tone = 'ok' | 'active' | 'warn' | 'bad' | 'idle';

export interface MascotView { pose: Pose; enter: Enter; loop: Loop; heading: MessageKey; text: MessageKey; tone: Tone }

/** How long a finished task keeps the character reacting before it returns to idle. */
export const RECENT_MS = 6_000;

function activeKinds(feed: FeedEntry[]): Set<string> {
  const active = new Map<string, string>();
  for (const { event } of feed) {
    if (event.type === 'task.started') active.set(event.id, event.kind);
    else if (event.type === 'task.finished' || event.type === 'task.requeued') active.delete(event.id);
  }
  return new Set(active.values());
}

export function deriveMascot(state: DaemonState, feed: FeedEntry[], nowMs: number): MascotView {
  if (state.link !== 'online') return { pose: 'attention', enter: 'arrive', loop: 'none', heading: 'hero.offline', text: 'hero.offlineText', tone: 'bad' };
  if (state.halted) return { pose: 'attention', enter: 'arrive', loop: 'none', heading: 'hero.halted', text: 'hero.haltedText', tone: 'warn' };
  if (state.relay === 'disconnected') return { pose: 'attention', enter: 'arrive', loop: 'none', heading: 'hero.relayDown', text: 'hero.relayDownText', tone: 'warn' };

  if ((state.counts.running ?? 0) > 0) {
    return activeKinds(feed).has('agent_task')
      ? { pose: 'thinking', enter: 'arrive', loop: 'breathe', heading: 'hero.thinking', text: 'hero.thinkingText', tone: 'active' }
      : { pose: 'working', enter: 'arrive', loop: 'working', heading: 'hero.working', text: 'hero.workingText', tone: 'active' };
  }

  const last = [...feed].reverse().find(({ event }) => event.type === 'task.finished' || event.type === 'task.requeued');
  if (last && nowMs - Date.parse(last.event.at) < RECENT_MS) {
    const event = last.event;
    if (event.type === 'task.requeued') return { pose: 'working', enter: 'arrive', loop: 'working', heading: 'hero.recovered', text: 'hero.recoveredText', tone: 'active' };
    if (event.type === 'task.finished') {
      if (event.status === 'succeeded') return { pose: 'success', enter: 'celebrate', loop: 'none', heading: 'hero.success', text: 'hero.successText', tone: 'ok' };
      if (event.status === 'failed') return { pose: 'attention', enter: 'arrive', loop: 'none', heading: 'hero.failed', text: 'hero.failedText', tone: 'bad' };
      if (event.status === 'cancelled') return { pose: 'mascot', enter: 'arrive', loop: 'float', heading: 'hero.cancelled', text: 'hero.cancelledText', tone: 'idle' };
    }
  }

  if ((state.counts.queued ?? 0) > 0) return { pose: 'mascot', enter: 'arrive', loop: 'float', heading: 'hero.queued', text: 'hero.queuedText', tone: 'idle' };
  return { pose: 'mascot', enter: 'none', loop: 'float', heading: 'hero.idle', text: 'hero.idleText', tone: 'ok' };
}

/** The moment, in ms from nowMs, at which the current reaction expires and the view must be derived again; null if none is pending. */
export function nextExpiry(feed: FeedEntry[], nowMs: number): number | null {
  const last = [...feed].reverse().find(({ event }) => event.type === 'task.finished' || event.type === 'task.requeued');
  if (!last) return null;
  const left = Date.parse(last.event.at) + RECENT_MS - nowMs;
  return left > 0 ? left : null;
}
