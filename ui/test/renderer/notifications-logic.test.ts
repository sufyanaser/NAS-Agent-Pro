import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_NOTIFICATIONS, DEFAULT_SETTINGS, REMINDER_CHOICES, notificationsOf, parseAgentEvent, parseNotifications, parseSettings, type AgentEvent, type FeedEntry } from '../../shared/contracts';
import { parseShellDetail, viewOf } from '../../src/approval/context';
import { MAX_GAIN, TONES, gainFor, playTone } from '../../src/approval/sound';
import { buildRuns } from '../../src/monitor/runs';

const at = '2026-11-27T09:00:00.000Z';

describe('notification settings', () => {
  it('fall back to the defaults for a settings file that predates them, and for anything malformed', () => {
    expect(parseNotifications(undefined)).toEqual(DEFAULT_NOTIFICATIONS);
    expect(parseNotifications({ popup: 'yes', sound: 1, tone: 'bong', volume: 'loud', repeatSeconds: 7 })).toEqual(DEFAULT_NOTIFICATIONS);
    expect(parseSettings({ theme: 'dark' }).notifications).toEqual(DEFAULT_NOTIFICATIONS);
    expect(notificationsOf({ ...DEFAULT_SETTINGS })).toEqual(DEFAULT_NOTIFICATIONS);
  });

  it('keep only the two tones, the offered reminder intervals, a volume inside 0..1 and a position that is a whole pair', () => {
    expect(parseNotifications({ tone: 'tin', repeatSeconds: 120, volume: 7 })).toMatchObject({ tone: 'tin', repeatSeconds: 120, volume: 1 });
    expect(parseNotifications({ volume: -3 }).volume).toBe(0);
    for (const seconds of REMINDER_CHOICES) expect(parseNotifications({ repeatSeconds: seconds }).repeatSeconds).toBe(seconds);
    expect(parseNotifications({ x: 100, y: 200 })).toMatchObject({ x: 100, y: 200 });
    expect(parseNotifications({ x: 100 })).not.toHaveProperty('x');
    expect(parseNotifications({ x: 'a', y: 5 })).not.toHaveProperty('y');
  });

  it('survive a round trip through parseSettings, position included', () => {
    const saved = parseSettings({ ...DEFAULT_SETTINGS, notifications: { ...DEFAULT_NOTIFICATIONS, tone: 'tin', popup: false, x: -1200, y: 40 } });
    expect(notificationsOf(parseSettings(JSON.parse(JSON.stringify(saved))))).toEqual({ ...DEFAULT_NOTIFICATIONS, tone: 'tin', popup: false, x: -1200, y: 40 });
  });
});

describe('the approval tones', () => {
  const fakeContext = () => {
    const nodes: { kind: string; frequency?: number }[] = [];
    const param = () => ({ value: 0, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() });
    const ctx = {
      currentTime: 1, state: 'running' as const, resume: vi.fn(), destination: { kind: 'destination' },
      createGain: () => ({ gain: param(), connect: vi.fn() }),
      createBiquadFilter: () => ({ type: 'allpass', frequency: { value: 0 }, connect: vi.fn() }),
      createOscillator: () => { const node = { type: 'square', frequency: { value: 0 }, connect: vi.fn(), start: vi.fn(), stop: vi.fn() }; nodes.push({ kind: 'osc', get frequency() { return node.frequency.value; } }); return node; },
    };
    return { ctx: ctx as unknown as Parameters<typeof playTone>[2], nodes };
  };

  it('are quiet by construction: the loudest setting stays at MAX_GAIN and the curve is monotonic', () => {
    expect(gainFor(1)).toBeCloseTo(MAX_GAIN);
    expect(gainFor(0)).toBe(0);
    expect(gainFor(Number.NaN)).toBe(0);
    expect(gainFor(9)).toBeCloseTo(MAX_GAIN);
    expect(gainFor(0.25)).toBeLessThan(gainFor(0.5));
    expect(gainFor(0.5)).toBeLessThan(gainFor(1));
  });

  it('tik is one short click, tin a longer bell with fading partials', () => {
    const tik = TONES.tik; const tin = TONES.tin;
    expect(Math.max(...tik.map((step) => step.decay))).toBeLessThan(0.1);
    expect(Math.max(...tin.map((step) => step.decay))).toBeGreaterThan(0.3);
    expect(Math.max(...tin.map((step) => step.decay))).toBeLessThan(0.6);
    for (const tone of [tik, tin]) for (const step of tone) expect(step.frequency).toBeGreaterThan(1_000);
  });

  it('plays one oscillator per partial, and nothing at volume 0 or without an audio output', () => {
    const { ctx, nodes } = fakeContext();
    expect(playTone('tin', 0.5, ctx)).toBe(true);
    expect(nodes.map((node) => node.frequency)).toEqual(TONES.tin.map((step) => step.frequency));
    const silent = fakeContext();
    expect(playTone('tik', 0, silent.ctx)).toBe(false);
    expect(silent.nodes).toHaveLength(0);
    expect(playTone('tik', 0.5, null)).toBe(false);
  });

  it('never throws when the audio API does', () => {
    const broken = { currentTime: 0, state: 'running', resume: vi.fn(), destination: {}, createGain: () => { throw new Error('no device'); } } as unknown as Parameters<typeof playTone>[2];
    expect(playTone('tik', 0.5, broken)).toBe(false);
  });
});

describe('what an approval says about itself', () => {
  const detail = '[deletes recursively; approving also allows later scripts of this kind] in G:\\PROJECTS\\NNS-Reels: Remove-Item .\\out -Recurse';
  const approval = { id: 'a1', action: 'shell', origin: 'remote', createdAt: at, detail, status: 'pending', decidedAt: null };

  it('is read back from the stored shell text when the event is gone', () => {
    expect(parseShellDetail(detail)).toEqual({ reasons: ['deletes recursively'], standing: true, workspace: 'G:\\PROJECTS\\NNS-Reels', script: 'Remove-Item .\\out -Recurse' });
    expect(parseShellDetail('[a; b] in C:\\x: Get-Process')).toMatchObject({ reasons: ['a', 'b'], standing: false });
    expect(parseShellDetail('click the button')).toBeNull();
    expect(viewOf(approval)).toMatchObject({ project: 'NNS-Reels', script: 'Remove-Item .\\out -Recurse', reasons: ['deletes recursively'], standing: true });
  });

  it('prefers what the daemon announced, and keeps the conversation and work item', () => {
    const view = viewOf(approval, { detail, project: 'Reels', label: 'Reels عاجل', work: 'Export 9:16', reasons: ['changes the registry'], standing: false });
    expect(view).toMatchObject({ project: 'Reels', label: 'Reels عاجل', work: 'Export 9:16', reasons: ['changes the registry'], standing: false });
  });

  it('shows a request that is not a shell script as it is, with no invented reasons', () => {
    expect(viewOf({ id: 'a2', action: 'desktop-click', origin: 'local', createdAt: at, detail: 'click Save', status: 'pending', decidedAt: null })).toMatchObject({ script: 'click Save', reasons: [], standing: null });
  });
});

describe('events with project and conversation context', () => {
  const started = { type: 'run.started', at, id: 'r1', sessionId: 's1', origin: 'remote', command: 'shell', workspace: 'G:\\PROJECTS\\NNS-Reels', detail: 'Get-Process', project: 'NNS-Reels', label: 'Reels عاجل', work: 'Export', via: 'approved' } as const;

  it('are parsed, and a bad via is dropped rather than trusted', () => {
    expect(parseAgentEvent(started)).toMatchObject({ project: 'NNS-Reels', label: 'Reels عاجل', work: 'Export', via: 'approved' });
    expect(parseAgentEvent({ ...started, via: 'because' })).not.toHaveProperty('via');
    expect(parseAgentEvent({ type: 'approval.requested', at, id: 'a1', origin: 'remote', action: 'shell', detail: 'x', sessionId: 's1', project: 'P', label: 'L', reasons: ['r'], standing: true }))
      .toMatchObject({ project: 'P', label: 'L', reasons: ['r'], standing: true });
  });

  it('reach the monitor: a run carries its project, conversation, work item and how it was allowed', () => {
    const feed: FeedEntry[] = [{ seq: 1, event: parseAgentEvent(started) as AgentEvent }];
    expect(buildRuns(feed)[0]).toMatchObject({ project: 'NNS-Reels', label: 'Reels عاجل', work: 'Export', via: 'approved' });
    const plain = { ...started } as Record<string, unknown>; delete plain.project; delete plain.label; delete plain.work; delete plain.via;
    expect(buildRuns([{ seq: 1, event: parseAgentEvent(plain) as AgentEvent }])[0]).toMatchObject({ project: null, label: null, work: null, via: null });
  });
});
