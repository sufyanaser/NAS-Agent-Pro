import { describe, expect, it } from 'vitest';
import type { AgentEvent, DaemonState, FeedEntry } from '../../shared/contracts';
import { deriveMascot, nextExpiry, RECENT_MS } from '../../src/state/mascot-state';

const NOW = Date.parse('2026-11-25T12:00:00.000Z');
const iso = (offsetMs: number): string => new Date(NOW + offsetMs).toISOString();
const online = (patch: Partial<DaemonState> = {}): DaemonState => ({ link: 'online', counts: {}, relay: 'connected', halted: false, ...patch });
const feedOf = (...events: AgentEvent[]): FeedEntry[] => events.map((event, index) => ({ seq: index + 1, event }));

// Rows follow docs/ROADMAP.md, "Mapping to real agent states".
describe('deriveMascot', () => {
  it('idle: base pose with the float loop', () => {
    expect(deriveMascot(online(), [], NOW)).toMatchObject({ pose: 'mascot', loop: 'float', enter: 'none', heading: 'hero.idle' });
  });

  it('queued: base pose, arrive, then float', () => {
    expect(deriveMascot(online({ counts: { queued: 2 } }), [], NOW)).toMatchObject({ pose: 'mascot', enter: 'arrive', loop: 'float', heading: 'hero.queued' });
  });

  it('agent_task running: thinking pose with the breathe loop', () => {
    const feed = feedOf({ type: 'task.started', at: iso(-1000), id: 'a', kind: 'agent_task', origin: 'local', attempt: 1 });
    expect(deriveMascot(online({ counts: { running: 1 } }), feed, NOW)).toMatchObject({ pose: 'thinking', loop: 'breathe' });
  });

  it('copy, verify and browser tasks running: working pose and working loop', () => {
    for (const kind of ['copy_file', 'verify_file', 'browser_task'] as const) {
      const feed = feedOf({ type: 'task.started', at: iso(-1000), id: 'a', kind, origin: 'local', attempt: 1 });
      expect(deriveMascot(online({ counts: { running: 1 } }), feed, NOW)).toMatchObject({ pose: 'working', loop: 'working' });
    }
  });

  it('a task that already finished is not counted as active', () => {
    const feed = feedOf(
      { type: 'task.started', at: iso(-9000), id: 'a', kind: 'agent_task', origin: 'local', attempt: 1 },
      { type: 'task.finished', at: iso(-8000), id: 'a', kind: 'agent_task', status: 'succeeded' },
      { type: 'task.started', at: iso(-500), id: 'b', kind: 'copy_file', origin: 'local', attempt: 1 });
    expect(deriveMascot(online({ counts: { running: 1 } }), feed, NOW).pose).toBe('working');
  });

  it('succeeded: success pose with the celebrate entrance, then idle once the reaction expires', () => {
    const feed = feedOf({ type: 'task.finished', at: iso(-1000), id: 'a', kind: 'copy_file', status: 'succeeded' });
    expect(deriveMascot(online(), feed, NOW)).toMatchObject({ pose: 'success', enter: 'celebrate' });
    expect(deriveMascot(online(), feed, NOW + RECENT_MS)).toMatchObject({ pose: 'mascot', loop: 'float' });
  });

  it('failed: attention pose with the status text', () => {
    const feed = feedOf({ type: 'task.finished', at: iso(-1000), id: 'a', kind: 'copy_file', status: 'failed' });
    expect(deriveMascot(online(), feed, NOW)).toMatchObject({ pose: 'attention', enter: 'arrive', heading: 'hero.failed', tone: 'bad' });
  });

  it('cancelled: base pose; requeued or recovered: working pose', () => {
    expect(deriveMascot(online(), feedOf({ type: 'task.finished', at: iso(-500), id: 'a', kind: 'copy_file', status: 'cancelled' }), NOW)).toMatchObject({ pose: 'mascot', enter: 'arrive' });
    expect(deriveMascot(online(), feedOf({ type: 'task.requeued', at: iso(-500), id: 'a', kind: 'copy_file', status: 'queued', reason: 'recovered' }), NOW)).toMatchObject({ pose: 'working', heading: 'hero.recovered' });
  });

  it('halt, relay down and an unreachable daemon: attention, static', () => {
    expect(deriveMascot(online({ halted: true }), [], NOW)).toMatchObject({ pose: 'attention', loop: 'none', heading: 'hero.halted' });
    expect(deriveMascot(online({ relay: 'disconnected' }), [], NOW)).toMatchObject({ pose: 'attention', loop: 'none', heading: 'hero.relayDown' });
    for (const link of ['offline', 'connecting', 'unauthorized', 'unconfigured'] as const) {
      expect(deriveMascot({ link, counts: {}, relay: 'unknown' }, [], NOW)).toMatchObject({ pose: 'attention', loop: 'none', heading: 'hero.offline' });
    }
  });

  it('an unknown relay state is not treated as a fault', () => {
    expect(deriveMascot(online({ relay: 'unknown' }), [], NOW).pose).toBe('mascot');
  });

  it('nextExpiry says when a reaction will end', () => {
    const feed = feedOf({ type: 'task.finished', at: iso(-1000), id: 'a', kind: 'copy_file', status: 'succeeded' });
    expect(nextExpiry(feed, NOW)).toBe(RECENT_MS - 1000);
    expect(nextExpiry(feed, NOW + RECENT_MS)).toBeNull();
    expect(nextExpiry([], NOW)).toBeNull();
  });
});
