import { describe, expect, it } from 'vitest';
import { appendFeed, parseAgentEvent, type AgentEvent, type FeedEntry } from '../../shared/contracts';
import { buildRuns, formatDuration } from '../../src/monitor/runs';
import { describeEvent } from '../../src/state/activity-format';

const at = '2026-11-26T02:00:00.000Z';
const started: AgentEvent = { type: 'run.started', at, id: 'r1', sessionId: 's1', origin: 'remote', command: 'shell', workspace: 'G:\\PROJECTS', detail: 'Get-Process' };
const feedOf = (events: AgentEvent[]): FeedEntry[] => events.map((event, index) => ({ seq: index + 1, event }));

describe('run and approval events (src/events.ts, added 2026-11-26)', () => {
  it('are accepted when well formed and refused otherwise', () => {
    expect(parseAgentEvent(started)).toEqual(started);
    expect(parseAgentEvent({ ...started, detail: '' })).toMatchObject({ detail: '' });
    expect(parseAgentEvent({ type: 'run.output', at, id: 'r1', tail: 'line' })).toMatchObject({ tail: 'line' });
    expect(parseAgentEvent({ type: 'run.finished', at, id: 'r1', status: 'timeout', exitCode: null, durationMs: 120000 })).toMatchObject({ status: 'timeout', exitCode: null });
    expect(parseAgentEvent({ type: 'approval.requested', at, id: 'a1', origin: 'remote', action: 'shell', detail: 'Remove-Item x -Recurse' })).toMatchObject({ action: 'shell' });
    expect(parseAgentEvent({ ...started, origin: 'elsewhere' })).toBeNull();
    expect(parseAgentEvent({ type: 'run.finished', at, id: 'r1', status: 'exploded', exitCode: 1, durationMs: 5 })).toBeNull();
    expect(parseAgentEvent({ type: 'run.output', at, id: 'r1', tail: 'x'.repeat(5000) })).toBeNull();
    expect(parseAgentEvent({ type: 'approval.requested', at, id: 'a1', origin: 'remote', action: '', detail: '' })).toBeNull();
  });

  it('have a line in the Activity list in both languages', () => {
    for (const lang of ['en', 'ar'] as const) {
      expect(describeEvent(lang, started).text).toContain('shell');
      expect(describeEvent(lang, { type: 'run.finished', at, id: 'r1', status: 'timeout', exitCode: null, durationMs: 1 }).tone).toBe('bad');
      expect(describeEvent(lang, { type: 'approval.requested', at, id: 'a1', origin: 'remote', action: 'shell', detail: '' }).tone).toBe('warn');
    }
  });
});

describe('appendFeed', () => {
  it('keeps only the latest output of each run and never more than the limit', () => {
    let feed: FeedEntry[] = [];
    feed = appendFeed(feed, { seq: 1, event: started });
    for (let seq = 2; seq <= 40; seq += 1) feed = appendFeed(feed, { seq, event: { type: 'run.output', at, id: seq % 2 ? 'r1' : 'r2', tail: `t${seq}` } });
    expect(feed.map((entry) => entry.seq)).toEqual([1, 39, 40]);
    for (let seq = 41; seq <= 60; seq += 1) feed = appendFeed(feed, { seq, event: { type: 'daemon.stopping', at } }, 5);
    expect(feed).toHaveLength(5);
  });
});

describe('buildRuns', () => {
  it('follows a run from start to end with its last output', () => {
    const runs = buildRuns(feedOf([started, { type: 'run.output', at, id: 'r1', tail: 'one' }, { type: 'run.output', at, id: 'unknown', tail: 'ignored' },
      { type: 'run.finished', at, id: 'r1', status: 'failed', exitCode: 7, durationMs: 3200 }]));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ id: 'r1', command: 'shell', tail: 'one', status: 'failed', exitCode: 7, durationMs: 3200 });
  });

  it('shows a run cut off by a daemon restart as stopped, and a later one as running', () => {
    const runs = buildRuns(feedOf([started, { type: 'daemon.started', at, pid: 1 }, { ...started, id: 'r2' }]));
    expect(runs.map((run) => run.status)).toEqual(['cancelled', 'running']);
  });
});

describe('formatDuration', () => {
  it('is short and stable', () => {
    expect(formatDuration(0)).toBe('0s');
    expect(formatDuration(8_400)).toBe('8s');
    expect(formatDuration(185_000)).toBe('3m 05s');
    expect(formatDuration(3_720_000)).toBe('1h 02m');
    expect(formatDuration(-5)).toBe('0s');
  });
});
