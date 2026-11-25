import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiReply, ApiRequest } from '../../shared/api';
import { DEFAULT_SETTINGS, type DaemonState, type NasBridge } from '../../shared/contracts';
import type { ClaudeSession, Handoff, Monitor, MonitorEvent, MonitorReport } from '../../shared/desktop-api';
import { STATUS_TONE, monitorTone, toneOf } from '../../src/components/Badge';
import { translate } from '../../src/i18n';
import { bridgeAr } from '../../src/i18n/bridge.ar';
import { bridgeEn } from '../../src/i18n/bridge.en';
import { AppShell } from '../../src/shell/AppShell';
import { AppStateProvider } from '../../src/state/app-state';
import { MAX_MONITOR_EVENTS, MONITOR_POLL_MS, mergeEvents, newEvents, nextCursor } from '../../src/state/bridge-monitor';
import { bridgeStatusName, channelName, fileSize, isolate, monitorEventName, monitorStateName, platformChannel, platformName, registrableTitle } from '../../src/state/labels';

const ONLINE: DaemonState = { link: 'online', halted: false, relay: 'connected', counts: {} };
const A = '102022f5-c883-4874-9a73-839d177a867c';
const B = '97f70ae8-0ac4-4b68-a837-717f6c5f5a76';
const JOB = '4f645283-17a0-49ad-ad12-84f30ad90b4e';
const S1 = '07341d51-a92d-4998-baef-b97772c412bd';
const S2 = '650881cc-c13f-48d0-a362-8401e58258a6';
const NEW_CONV = '7ba3711d-3fdc-48e4-955e-afd9d06e10a5';
const FOLDER = 'G:\\PROJECTS\\NAS Agent Pro';
const AT = '2026-11-25T02:00:00.000Z';
const ok = <T,>(value: T): ApiReply<T> => ({ ok: true, value });
const en = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>): string => translate('en', key, params);

const monitorA: Monitor = { conversationId: A, source: 'claude-code', active: true, state: 'running', detail: 'Using the tool Bash', pendingTool: 'Bash', pendingSince: AT, startedAt: AT, updatedAt: AT,
  lastActivityAt: AT, lastEventSeq: 7, title: 'NAS Agent Pro', platform: 'claude', channel: 'claude-code' };
const monitorB: Monitor = { conversationId: B, source: 'connector', active: false, state: 'waiting_approval', detail: 'ينتظر موافقة المستخدم', pendingTool: null, pendingSince: null, startedAt: AT, updatedAt: AT,
  lastActivityAt: null, lastEventSeq: 5, title: null, platform: 'chatgpt', channel: 'connector' };
const event = (seq: number, extra: Partial<MonitorEvent> = {}): MonitorEvent => ({ seq, conversationId: A, type: 'progress', state: 'running', summary: `Tool call: step ${seq}`, messageId: null, at: AT, ...extra });
const handoff = (id: string, status: string, extra: Partial<Handoff> = {}): Handoff => ({ handoffId: id, conversationId: A, sourceConversationId: null, workId: null, instruction: `Instruction for ${status}`, status, jobId: null,
  responseMessageId: null, error: null, createdAt: AT, updatedAt: AT, ...extra });
const firstReport: MonitorReport = {
  monitors: [monitorA, monitorB], cursor: 7, readOnly: true, untrusted: true,
  events: [event(5, { conversationId: B, type: 'state', state: 'waiting_approval', summary: 'The conversation reports: waiting_approval' }), event(6, { type: 'message', messageId: 66, summary: 'assistant: <b>done</b> with the review' }), event(7)],
  handoffs: [handoff(S1, 'completed', { jobId: JOB }), handoff(S2, 'needs_human', { error: 'needs_human: sign-in page', conversationId: null }), handoff(NEW_CONV, 'waiting_pickup', { conversationId: B })],
};
const sessions: ClaudeSession[] = [
  { sessionId: S1, title: 'NAS Agent Pro', modifiedAt: AT, sizeBytes: 53_178_575, conversationId: A, monitored: true },
  { sessionId: S2, title: 'Second <i>session</i>', modifiedAt: AT, sizeBytes: 2048, conversationId: null, monitored: false },
];
const conversationA = { id: A, platform: 'claude', channel: 'claude-code', externalId: S1, url: null, title: 'NAS Agent Pro', project: null, workspace: FOLDER, status: 'active', messageCount: 2, createdAt: AT, updatedAt: AT, lastSeenAt: null };

interface Fake { requests: ApiRequest[]; bridge: NasBridge; monitorCalls: () => ApiRequest[] }
type Handler = (request: ApiRequest, calls: number) => ApiReply<unknown> | undefined;

/** A daemon that answers bridge_monitor like the real one: its latest events first, then only what is after the cursor. `more` overrides any request. */
function fake(more: Handler = () => undefined, lang: 'en' | 'ar' = 'en'): Fake {
  const requests: ApiRequest[] = [];
  const answer = (request: ApiRequest): ApiReply<unknown> => {
    const custom = more(request, requests.filter((item) => item.method === request.method).length);
    if (custom) return custom;
    switch (request.method) {
      case 'bridge.status': return ok({ claudeCode: { enabled: true, installed: true, mode: 'read-only tools' }, web: [], headless: false, limits: { messageCharacters: null, minActionDelayMs: null, responseTimeoutMs: null }, connector: null, monitoring: null });
      case 'bridge.conversations': return ok([conversationA]);
      case 'setup.local': return ok({ name: 'nas-agent', version: '0.3.0', connection: 'local', readRoots: ['G:\\'], writeRoots: ['G:\\'], computerUse: [], hubServers: [], commands: [], seconds: 0.01 });
      case 'bridge.monitor':
        if (request.after === undefined) return ok(firstReport);
        // One poll brings two new events and, as a careless daemon might, repeats one the window already has.
        if (request.after === 7) return ok({ ...firstReport, events: [event(7), event(8, { type: 'message', messageId: 67, summary: 'user: next step please' }), event(9, { type: 'state', state: 'completed', summary: 'The assistant finished its answer' })], cursor: 9 });
        return ok({ ...firstReport, events: [], cursor: request.after });
      case 'bridge.sessions': return ok({ workspace: FOLDER, sessions });
      case 'bridge.register': return ok({ ...conversationA, id: NEW_CONV, externalId: request.sessionId, title: request.title ?? null });
      case 'bridge.watch': return ok({ monitor: { ...monitorA, conversationId: request.id, active: request.stop !== true } });
      case 'bridge.messages': return ok({ conversation: conversationA, untrusted: true, messages: [{ id: 65, direction: 'observed', role: 'user', text: 'please review', at: AT }, { id: 66, direction: 'observed', role: 'assistant', text: '<b>done</b> with the review', at: AT }] });
      default: return { ok: false, error: 'unexpected' };
    }
  };
  const bridge: NasBridge = {
    getSnapshot: async () => ({ state: ONLINE, feed: [], settings: { ...DEFAULT_SETTINGS, language: lang }, systemLanguage: 'en-US' }),
    onState: () => () => undefined, onEvent: () => () => undefined, onSettings: () => () => undefined, setSettings: async (next) => next, openApp: () => undefined,
    control: async () => ({ ok: true, value: { output: '{}' } }),
    companion: { getLayout: async () => ({ mode: 'compact' as const, edge: null }), onLayout: () => () => undefined, moveBy: () => undefined, drop: async () => ({ mode: 'compact' as const, edge: null }), setMode: async () => ({ mode: 'compact' as const, edge: null }), dock: async () => ({ mode: 'docked' as const, edge: 'right' as const }) },
    request: (async (request: ApiRequest) => { const reply = answer(request); requests.push(request); return reply; }) as NasBridge['request'],
  };
  return { requests, bridge, monitorCalls: () => requests.filter((request) => request.method === 'bridge.monitor') };
}

async function openMonitoring(f: Fake, section = 'Monitoring'): Promise<void> {
  window.location.hash = '#/bridge';
  render(<AppStateProvider bridge={f.bridge}><AppShell /></AppStateProvider>);
  await screen.findByRole('navigation');
  await act(async () => { await Promise.resolve(); });
  fireEvent.click(await screen.findByRole('radio', { name: section }));
  await act(async () => { await Promise.resolve(); });
}

const setHidden = (hidden: boolean): void => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
};
const tick = async (ms: number): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
/** The summary of an event row: the last piece of outside text in its row header (the conversation's name comes before it). */
const summaryOf = (row: HTMLElement): string => [...within(row).getByRole('rowheader').querySelectorAll('bdi')].at(-1)?.textContent ?? '';

beforeEach(() => { window.location.hash = ''; });
afterEach(() => { vi.useRealTimers(); setHidden(false); });

describe('the cursor: only new events, none twice, never more than the newest 200', () => {
  it('takes only events after the newest one held, each number once, oldest first', () => {
    const known = [event(5), event(6), event(7)];
    expect(newEvents(known, [event(9), event(7), event(8), event(9), event(3)]).map((item) => item.seq)).toEqual([8, 9]);
    expect(newEvents([], [event(2), event(1)]).map((item) => item.seq)).toEqual([1, 2]);
    expect(newEvents(known, [])).toEqual([]);
  });

  it('merging the same answer twice changes nothing, and the list is cut to the newest 200', () => {
    const known = [event(5), event(6), event(7)];
    const once = mergeEvents(known, [event(7), event(8), event(9)]);
    expect(once.map((item) => item.seq)).toEqual([5, 6, 7, 8, 9]);
    expect(mergeEvents(once, [event(7), event(8), event(9)])).toEqual(once);
    expect(mergeEvents(known, [])).toEqual(known);
    const many = Array.from({ length: 450 }, (_, index) => event(index + 10));
    const kept = mergeEvents(known, many);
    expect(kept).toHaveLength(MAX_MONITOR_EVENTS);
    expect(MAX_MONITOR_EVENTS).toBe(200);
    expect([kept[0]!.seq, kept[199]!.seq]).toEqual([260, 459]);
    expect(new Set(kept.map((item) => item.seq)).size).toBe(200);
  });

  it('the next cursor is the daemon\'s, and never goes back', () => {
    expect(nextCursor(null, { cursor: 7, events: [event(7)] })).toBe(7);
    expect(nextCursor(7, { cursor: 9, events: [event(8), event(9)] })).toBe(9);
    expect(nextCursor(9, { cursor: 9, events: [] })).toBe(9);
    expect(nextCursor(9, { cursor: 3, events: [] })).toBe(9); // a late or odd answer does not make the window ask again for what it has
    expect(nextCursor(9, { cursor: null, events: [event(12)] })).toBe(12); // no cursor in the answer: the last event received
    expect(nextCursor(null, { cursor: null, events: [] })).toBeNull();
    expect(nextCursor(null, { cursor: 0, events: [] })).toBe(0);
  });
});

describe('state to tone, and identifiers in words', () => {
  it('monitor states: running active, waiting states need the owner, completed ok, failed and interrupted danger, idle neutral', () => {
    expect(monitorTone('running')).toBe('active');
    for (const state of ['waiting', 'waiting_approval', 'stalled']) expect(monitorTone(state), state).toBe('warn');
    expect(monitorTone('completed')).toBe('ok');
    for (const state of ['failed', 'interrupted']) expect(monitorTone(state), state).toBe('bad');
    expect(monitorTone('idle')).toBe('idle');
    expect(monitorTone('a-state-the-daemon-adds-later')).toBe('idle');
    // Everything but "interrupted" is the shared map itself; a desktop task that was interrupted still waits for the owner there.
    for (const state of ['idle', 'running', 'waiting', 'waiting_approval', 'completed', 'failed', 'stalled']) expect(monitorTone(state), state).toBe(STATUS_TONE[state]);
    expect(toneOf('interrupted')).toBe('warn');
  });

  it('hand-off states use the shared map', () => {
    expect(['queued', 'waiting_pickup', 'sending', 'delivered', 'completed', 'timeout', 'needs_human', 'failed'].map(toneOf)).toEqual(['idle', 'idle', 'active', 'active', 'ok', 'bad', 'warn', 'bad']);
  });

  it('says platforms, channels, states, event types and sizes in words; unknown words stay as they are', () => {
    expect(platformChannel(en, 'claude', 'claude-code')).toBe('Claude · Claude Code session');
    expect(platformChannel(en, 'chatgpt', 'connector')).toBe('ChatGPT · connector');
    expect(platformChannel(en, null, null)).toBe('');
    expect([platformName('gemini'), channelName(en, 'desktop-app')]).toEqual(['gemini', 'desktop-app']);
    expect(['idle', 'running', 'waiting', 'waiting_approval', 'completed', 'failed', 'interrupted', 'stalled', 'thinking'].map((state) => monitorStateName(en, state)))
      .toEqual(['Idle', 'Running', 'Waiting on a tool', 'Waiting for approval', 'Finished', 'Failed', 'Interrupted', 'Stalled', 'thinking']);
    expect(['watch', 'message', 'progress', 'state', 'error', 'handoff', 'ping'].map((type) => monitorEventName(en, type))).toEqual(['Monitoring', 'Message', 'Progress', 'State change', 'Error', 'Hand-off', 'ping']);
    expect(['waiting_pickup', 'delivered'].map((status) => bridgeStatusName(en, status))).toEqual(['waiting to be picked up', 'delivered']);
    const num = (value: number): string => String(value);
    expect([0, 1023, 2048, 5 * 1024 * 1024 + 300_000, 53_178_575].map((bytes) => fileSize(en, num, bytes))).toEqual(['0 bytes', '1023 bytes', '2 KB', '5.3 MB', '51 MB']);
  });

  it('a title is made safe for the registry, and a name inside a sentence keeps its own direction', () => {
    expect(registrableTitle('  Fix\tthe\nbuild  ')).toBe('Fix the build');
    expect(registrableTitle('x'.repeat(300))).toHaveLength(200);
    expect([registrableTitle(null), registrableTitle(''), registrableTitle(' \n ')]).toEqual([undefined, undefined, undefined]);
    expect([...isolate('NAS')].map((char) => char.charCodeAt(0))).toEqual([0x2068, 78, 65, 83, 0x2069]);
  });

  it('the bridge dictionaries have the same keys and placeholders', () => {
    expect(Object.keys(bridgeAr).sort()).toEqual(Object.keys(bridgeEn).sort());
    const placeholders = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!).sort();
    for (const key of Object.keys(bridgeEn) as (keyof typeof bridgeEn)[]) expect(placeholders(bridgeAr[key]), key).toEqual(placeholders(bridgeEn[key]));
  });
});

describe('Conversation bridge: the Monitoring section', () => {
  it('shows the monitored conversations, the events newest first and the hand-offs with their real state', async () => {
    const f = fake();
    await openMonitoring(f);
    const monitors = await screen.findByRole('table', { name: 'Monitored conversations' });
    expect(within(monitors).getAllByRole('row')).toHaveLength(3); // header + the two monitors the daemon reported
    const first = within(monitors).getAllByRole('row')[1]!;
    expect(first).toHaveTextContent('NAS Agent Pro');
    expect(first).toHaveTextContent('Claude · Claude Code session');
    expect(within(first).getByText('Running').closest('.pill')).toHaveAttribute('data-tone', 'active');
    expect(first).toHaveTextContent('Using the tool Bash');
    expect(within(first).getByText('Bash')).toHaveClass('ltr');
    expect(first).toHaveTextContent(/since /);
    const second = within(monitors).getAllByRole('row')[2]!;
    expect(second).toHaveTextContent('Untitled conversation 97f70ae8');
    expect(second).toHaveTextContent('ChatGPT · connector');
    expect(within(second).getByText('Waiting for approval').closest('.pill')).toHaveAttribute('data-tone', 'warn');
    expect(second).toHaveTextContent('Not watched any more');
    expect(screen.getByText('Read-only: monitoring never writes into a conversation.')).toBeInTheDocument();
    expect(screen.getByText(/Only conversations used from this PC are shown/)).toBeInTheDocument(); // the scope note stays

    const events = screen.getByRole('table', { name: 'Live events' });
    const rows = within(events).getAllByRole('row').slice(1);
    expect(rows.map(summaryOf)).toEqual(['Tool call: step 7', 'assistant: <b>done</b> with the review', 'The conversation reports: waiting_approval']);
    expect(within(events).getAllByRole('columnheader')).toHaveLength(3); // when, what kind, what happened: it fits beside the detail pane
    expect(rows[0]).toHaveTextContent('NAS Agent Pro'); // which conversation, while all are shown
    expect(rows[1]).toHaveTextContent('Message');
    expect(within(rows[1]!).getByText('Running').closest('.pill')).toHaveAttribute('data-tone', 'active');
    expect(rows[2]).toHaveTextContent('State change');
    expect(rows[2]).toHaveTextContent('Untitled conversation 97f70ae8');
    expect(within(rows[2]!).getByText('Waiting for approval').closest('.pill')).toHaveAttribute('data-tone', 'warn');
    expect(events.querySelector('b')).toBeNull(); // summaries are text, never markup
    expect(screen.getAllByText(/produced outside the daemon/).length).toBeGreaterThan(0);
    // The list is not a live region; only one short status line is.
    expect(events.closest('[aria-live]')).toBeNull();
    expect(events.closest('section')!.querySelectorAll('[role="status"]')).toHaveLength(1);

    const handoffs = screen.getByRole('table', { name: 'Hand-offs' });
    expect(within(handoffs).getAllByRole('row')).toHaveLength(4);
    expect(within(handoffs).getByText('completed').closest('.pill')).toHaveAttribute('data-tone', 'ok');
    expect(within(handoffs).getByText('needs a person').closest('.pill')).toHaveAttribute('data-tone', 'warn');
    expect(within(handoffs).getByText('waiting to be picked up')).toBeInTheDocument();
    expect(within(handoffs).getByText('Needs a person: sign-in page')).toBeInTheDocument();
    expect(within(handoffs).getByText('4f645283')).toBeInTheDocument(); // the task that carried it, as secondary information
    expect(within(handoffs).getByText('a new conversation')).toBeInTheDocument();
    expect(screen.queryByText(/no daemon tool/i)).toBeNull();
    expect(screen.queryByText(/100 most recent tasks/)).toBeNull();
    expect(f.requests.some((request) => request.method === 'tasks.list')).toBe(false);
    expect(f.monitorCalls()[0]).toEqual({ method: 'bridge.monitor' });
    expect(screen.queryByRole('button', { name: /send|hand off|extract/i })).toBeNull();
  });

  it('polls every three seconds with the cursor, adds only new events, announces a short count, and stops while the window is hidden', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const f = fake();
    await openMonitoring(f);
    const events = await screen.findByRole('table', { name: 'Live events' });
    const status = events.closest('section')!.querySelector('[role="status"]')!;
    expect(within(events).getAllByRole('row')).toHaveLength(4);
    expect(status).toHaveTextContent(''); // the first answer is not news
    expect(MONITOR_POLL_MS).toBe(3_000);

    await tick(MONITOR_POLL_MS);
    expect(f.monitorCalls()[1]).toEqual({ method: 'bridge.monitor', after: 7 });
    const rows = within(events).getAllByRole('row').slice(1).map(summaryOf);
    expect(rows).toEqual(['The assistant finished its answer', 'user: next step please', 'Tool call: step 7', 'assistant: <b>done</b> with the review', 'The conversation reports: waiting_approval']);
    expect(status).toHaveTextContent('New events: 2'); // event 7 came again and is not counted or listed twice
    expect(status).toHaveClass('visually-hidden');

    await tick(MONITOR_POLL_MS);
    expect(f.monitorCalls()[2]).toEqual({ method: 'bridge.monitor', after: 9 });
    expect(within(events).getAllByRole('row')).toHaveLength(6);
    expect(status).toHaveTextContent('');

    setHidden(true);
    const before = f.monitorCalls().length;
    await tick(MONITOR_POLL_MS * 4);
    expect(f.monitorCalls()).toHaveLength(before); // a hidden window does not ask
    setHidden(false);
    await tick(10);
    expect(f.monitorCalls()).toHaveLength(before + 1); // and asks at once when it is shown again
    expect(f.monitorCalls().at(-1)).toEqual({ method: 'bridge.monitor', after: 9 });
  });

  it('does not poll while the other section is on screen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const f = fake();
    await openMonitoring(f);
    await screen.findByRole('table', { name: 'Monitored conversations' });
    fireEvent.click(screen.getByRole('radio', { name: 'Channels and conversations' }));
    const before = f.monitorCalls().length;
    await tick(MONITOR_POLL_MS * 3);
    expect(f.monitorCalls()).toHaveLength(before);
  });

  it('selecting a conversation shows only its events; "show all" brings the rest back and keeps the focus', async () => {
    const f = fake();
    await openMonitoring(f);
    const monitors = await screen.findByRole('table', { name: 'Monitored conversations' });
    const pick = within(monitors).getByRole('button', { name: /^Untitled conversation 97f70ae8$/ });
    expect(pick).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(pick);
    expect(pick).toHaveAttribute('aria-pressed', 'true');
    const events = screen.getByRole('table', { name: 'Live events' });
    expect(within(events).getAllByRole('row')).toHaveLength(2);
    expect(within(events).getAllByRole('row')[1]).not.toHaveTextContent('Untitled conversation'); // the name is in the line above the list now
    expect(screen.getByText(/^Only .*Untitled conversation 97f70ae8.*, newest first\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show all conversations' }));
    expect(within(events).getAllByRole('row')).toHaveLength(4);
    expect(screen.queryByRole('button', { name: 'Show all conversations' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Live events' })).toHaveFocus();
    expect(f.monitorCalls().every((request) => !('conversationId' in request))).toBe(true); // filtering is done here, not by another request
  });

  it('a message event opens the recorded messages of its conversation, with the focus on the detail heading', async () => {
    const f = fake();
    await openMonitoring(f);
    const events = await screen.findByRole('table', { name: 'Live events' });
    expect(screen.getByText('Select a message event to read the recorded messages of its conversation.')).toBeInTheDocument();
    expect(within(events).getAllByRole('button')).toHaveLength(1); // only the message event opens something
    const open = within(events).getByRole('button', { name: 'assistant: <b>done</b> with the review' });
    fireEvent.click(open);
    await waitFor(() => expect(f.requests).toContainEqual({ method: 'bridge.messages', id: A }));
    expect(open).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: 'Conversation' })).toHaveFocus();
    const picked = await screen.findByRole('list', { name: 'Selected message' });
    expect(within(picked).getByText('<b>done</b> with the review')).toBeInTheDocument();
    const all = screen.getByRole('list', { name: 'Recorded messages' });
    expect(within(all).getAllByRole('listitem')).toHaveLength(2);
    expect(within(all).getAllByRole('listitem')[1]).toHaveAttribute('aria-current', 'true');
    expect(within(all).getAllByRole('listitem')[0]).not.toHaveAttribute('aria-current');
  });

  it('stopping a watch asks first (the safe answer keeps watching), then calls bridge_watch with stop; watching again does not ask', async () => {
    const f = fake();
    await openMonitoring(f);
    const stop = await screen.findByRole('button', { name: 'Stop watching: NAS Agent Pro' });
    fireEvent.click(stop);
    const dialog = screen.getByRole('alertdialog', { name: 'Stop watching' });
    expect(dialog).toHaveTextContent(/Stop watching “.NAS Agent Pro.”\? The conversation itself is not touched/);
    expect(within(dialog).getByRole('button', { name: 'Keep watching' })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep watching' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(f.requests.some((request) => request.method === 'bridge.watch')).toBe(false);
    expect(screen.getByRole('button', { name: 'Stop watching: NAS Agent Pro' })).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Stop watching: NAS Agent Pro' }));
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' }); // Escape is the safe answer too
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(f.requests.some((request) => request.method === 'bridge.watch')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Stop watching: NAS Agent Pro' }));
    const polls = f.monitorCalls().length;
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Yes, stop watching' }));
    await waitFor(() => expect(f.requests).toContainEqual({ method: 'bridge.watch', id: A, stop: true }));
    expect(await screen.findByText('Watching stopped.')).toBeInTheDocument();
    await waitFor(() => expect(f.monitorCalls().length).toBeGreaterThan(polls)); // the table is read again at once

    fireEvent.click(screen.getByRole('button', { name: 'Watch again: Untitled conversation 97f70ae8' }));
    await waitFor(() => expect(f.requests).toContainEqual({ method: 'bridge.watch', id: B }));
    expect(screen.queryByRole('alertdialog')).toBeNull(); // watching only reads: no question
    expect(await screen.findByText('Watching started.')).toBeInTheDocument();
  });

  it('a refused stop shows the daemon\'s own words', async () => {
    const f = fake((request) => (request.method === 'bridge.watch' ? { ok: false, error: 'This conversation is not being monitored' } : undefined));
    await openMonitoring(f);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop watching: NAS Agent Pro' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Yes, stop watching' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Not done. The reason given: This conversation is not being monitored');
  });

  it('discovery: suggested folders are real buttons, sessions are listed with size in words, and Watch registers first when needed', async () => {
    const f = fake();
    await openMonitoring(f);
    expect(await screen.findByText(/the prompts and the assistant's text of a watched session are stored in the bridge's registry on this PC/)).toBeInTheDocument();
    const field = screen.getByRole('textbox', { name: 'Workspace folder (full path)' });
    const list = screen.getByRole('button', { name: 'List sessions' });
    expect(list).toBeDisabled();
    expect(await screen.findByRole('button', { name: 'Use this folder: G:\\' })).toBeInTheDocument(); // a root the daemon may read
    fireEvent.click(await screen.findByRole('button', { name: `Use this folder: ${FOLDER}` })); // the folder of a registered Claude Code conversation
    expect(field).toHaveValue(FOLDER);
    expect(f.requests.some((request) => request.method === 'bridge.sessions')).toBe(false); // choosing a folder asks nothing yet
    fireEvent.click(list);
    const table = await screen.findByRole('table', { name: 'Claude Code sessions in a folder' });
    expect(f.requests).toContainEqual({ method: 'bridge.sessions', workspace: FOLDER });
    const [, watched, fresh] = within(table).getAllByRole('row');
    expect(watched).toHaveTextContent('NAS Agent Pro');
    expect(watched).toHaveTextContent('51 MB');
    expect(watched).toHaveTextContent('Watched');
    expect(within(watched!).getByRole('button', { name: 'Stop watching: NAS Agent Pro' })).toBeInTheDocument();
    expect(fresh).toHaveTextContent('Second <i>session</i>'); // a title is text
    expect(fresh).toHaveTextContent('2 KB');
    expect(fresh).toHaveTextContent('Not registered');
    expect(table.querySelector('i')).toBeNull();

    fireEvent.click(within(fresh!).getByRole('button', { name: 'Watch: Second <i>session</i>' }));
    await waitFor(() => expect(f.requests).toContainEqual({ method: 'bridge.watch', id: NEW_CONV }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    const order = f.requests.filter((request) => request.method === 'bridge.register' || request.method === 'bridge.watch');
    expect(order).toEqual([{ method: 'bridge.register', sessionId: S2, workspace: FOLDER, title: 'Second <i>session</i>' }, { method: 'bridge.watch', id: NEW_CONV }]);
    await waitFor(() => expect(f.requests.filter((request) => request.method === 'bridge.sessions').length).toBeGreaterThan(1)); // the list is read again

    // Stopping from the list asks first, like everywhere.
    fireEvent.click(within(screen.getByRole('table', { name: 'Claude Code sessions in a folder' })).getByRole('button', { name: 'Stop watching: NAS Agent Pro' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Yes, stop watching' }));
    await waitFor(() => expect(f.requests).toContainEqual({ method: 'bridge.watch', id: A, stop: true }));
  });

  it('discovery: a folder the daemon refuses shows its sentence word for word, and a path that is not a full path is not sent', async () => {
    const refusal = 'Path is outside the permitted roots: C:\\Users\\owner\\.ssh';
    const f = fake((request) => (request.method === 'bridge.sessions' && request.workspace.includes('.ssh') ? { ok: false, error: refusal } : undefined));
    await openMonitoring(f);
    const field = await screen.findByRole('textbox', { name: 'Workspace folder (full path)' });
    fireEvent.change(field, { target: { value: 'projects\\x' } });
    fireEvent.click(screen.getByRole('button', { name: 'List sessions' }));
    expect(await screen.findByText('Enter the full path of a folder, starting with its drive letter.')).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(f.requests.some((request) => request.method === 'bridge.sessions')).toBe(false);

    fireEvent.change(field, { target: { value: 'C:\\Users\\owner\\.ssh' } });
    expect(field).not.toHaveAttribute('aria-invalid');
    fireEvent.click(screen.getByRole('button', { name: 'List sessions' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(`The sessions could not be listed. The reason given: ${refusal}`);
    expect(within(alert).getByText(refusal)).toBeInTheDocument(); // the daemon's sentence, unchanged
    expect(screen.queryByRole('table', { name: 'Claude Code sessions in a folder' })).toBeNull();

    // A folder that is permitted afterwards replaces the refusal; the earlier folder's answer is never shown for the new one.
    fireEvent.change(field, { target: { value: FOLDER } });
    fireEvent.click(screen.getByRole('button', { name: 'List sessions' }));
    expect(await screen.findByRole('table', { name: 'Claude Code sessions in a folder' })).toBeInTheDocument();
    expect(screen.queryByText(refusal)).toBeNull();
  });

  it('when the daemon does not answer, it says so and claims nothing is empty; the last good lists stay after a later failure', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let failing = true;
    const f = fake((request) => (request.method === 'bridge.monitor' && failing ? { ok: false, error: 'Monitoring is not available' } : undefined));
    await openMonitoring(f);
    expect(await screen.findByText(/Monitoring is not available/)).toBeInTheDocument();
    expect(screen.queryByText('No conversation from this PC is monitored yet.')).toBeNull();
    expect(screen.queryByText('No event has been recorded yet.')).toBeNull();
    expect(screen.queryByText('No hand-off from this PC is recorded.')).toBeNull();
    failing = false;
    await tick(MONITOR_POLL_MS);
    expect(await screen.findByRole('table', { name: 'Monitored conversations' })).toBeInTheDocument();
    expect(screen.queryByText(/Monitoring is not available/)).toBeNull();
    failing = true;
    await tick(MONITOR_POLL_MS);
    expect(screen.getByText(/Monitoring is not available/)).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Monitored conversations' })).toBeInTheDocument(); // kept
    expect(within(screen.getByRole('table', { name: 'Live events' })).getAllByRole('row').length).toBeGreaterThan(1);
  });

  it('empty answers say so in words', async () => {
    const f = fake((request) => (request.method === 'bridge.monitor' ? ok({ monitors: [], events: [], cursor: 0, handoffs: [], readOnly: true, untrusted: true })
      : request.method === 'bridge.sessions' ? ok({ workspace: FOLDER, sessions: [] }) : undefined));
    await openMonitoring(f);
    expect(await screen.findByText('No conversation from this PC is monitored yet.')).toBeInTheDocument();
    expect(screen.getByText('No event has been recorded yet.')).toBeInTheDocument();
    expect(screen.getByText('No hand-off from this PC is recorded.')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Workspace folder (full path)' }), { target: { value: FOLDER } });
    fireEvent.click(screen.getByRole('button', { name: 'List sessions' }));
    expect(await screen.findByText('Claude Code keeps no session for this folder.')).toBeInTheDocument();
  });

  it('renders right-to-left in Arabic, with ids, tool names and paths left-to-right and outside text in its own direction', async () => {
    const f = fake(undefined, 'ar');
    await openMonitoring(f, 'المراقبة');
    expect(document.documentElement).toHaveAttribute('dir', 'rtl');
    expect(document.documentElement).toHaveAttribute('lang', 'ar');
    const monitors = await screen.findByRole('table', { name: 'المحادثات المراقَبة' });
    const [, first, second] = within(monitors).getAllByRole('row');
    expect(within(first!).getByText('تعمل').closest('.pill')).toHaveAttribute('data-tone', 'active');
    expect(first).toHaveTextContent('Claude · جلسة Claude Code');
    expect(within(first!).getByText('Bash')).toHaveClass('ltr', 'mono'); // a tool name stays left-to-right
    expect(within(first!).getByText('NAS Agent Pro').tagName).toBe('BDI'); // an outside title keeps its own direction inside an Arabic row
    expect(within(second!).getByText('97f70ae8')).toHaveClass('ltr');
    expect(within(second!).getByText('ينتظر موافقة المستخدم').tagName).toBe('BDI');
    expect(within(second!).getByText('تنتظر الموافقة')).toBeInTheDocument();
    expect(screen.getByText('للقراءة فقط: المراقبة لا تكتب في أي محادثة أبدًا.')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'الأحداث الحيّة' })).toHaveTextContent('رسالة');
    expect(within(screen.getByRole('table', { name: 'عمليات التسليم' })).getByText('تنتظر الاستلام')).toBeInTheDocument();
    fireEvent.click(within(first!).getByRole('button', { name: 'أوقف المراقبة: NAS Agent Pro' }));
    const dialog = screen.getByRole('alertdialog', { name: 'أوقف المراقبة' });
    expect(within(dialog).getByRole('button', { name: 'واصل المراقبة' })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole('button', { name: 'واصل المراقبة' }));
    const field = screen.getByRole('textbox', { name: 'مجلد العمل (المسار الكامل)' });
    expect(field).toHaveClass('ltr'); // a Windows path is typed left-to-right
    fireEvent.click(await screen.findByRole('button', { name: `استخدم هذا المجلد: ${FOLDER}` }));
    fireEvent.click(screen.getByRole('button', { name: 'اعرض الجلسات' }));
    const table = await screen.findByRole('table', { name: 'جلسات Claude Code في مجلد' });
    expect(table).toHaveTextContent('51 ميغابايت');
    expect(within(table).getByText('07341d51')).toHaveClass('ltr', 'mono');
    expect(screen.getByText(FOLDER, { selector: 'bdi' })).toHaveClass('ltr');
  });
});
