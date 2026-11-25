// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { handleApi, mainWindowOnly, validateRequest } from '../../electron/local-api';
import {
  MONITOR_EVENT_LIMIT, SESSION_LIMIT, isMainWindowBridgeRequest, parseBridgeStatus, parseHandoff, parseMonitor, parseMonitorEvent, parseMonitorReport, parseRegistered, parseSessions, parseWatch,
  windowsFolder,
} from '../../shared/desktop-api';

const A = '102022f5-c883-4874-9a73-839d177a867c';
const B = '7a1b6820-ef79-4321-88b0-36a83ff6e933';
const SESSION = '07341d51-a92d-4998-baef-b97772c412bd';
const FOLDER = 'G:\\PROJECTS\\NAS Agent Pro';
const AT = '2026-11-25T02:00:00.000Z';

const monitor = { conversationId: A, source: 'claude-code', active: true, state: 'running', detail: 'Using the tool Bash', pendingTool: 'Bash', pendingSince: AT, startedAt: AT, updatedAt: AT,
  lastActivityAt: AT, lastEventSeq: 139, title: 'NAS Agent Pro', platform: 'claude', channel: 'claude-code' };
const event = (seq: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ seq, conversationId: A, type: 'progress', state: 'running', summary: `Tool call ${seq}`, messageId: null, at: AT, ...extra });
const handoff = { handoffId: B, conversationId: A, sourceConversationId: null, workId: null, instruction: 'Reply with one word.', status: 'completed', jobId: SESSION, responseMessageId: 38, error: null, createdAt: AT, updatedAt: AT };

describe('validateRequest: monitoring, discovery, registering and watching', () => {
  it('accepts the four shapes, drops extra fields and normalises ids and paths', () => {
    expect(validateRequest({ method: 'bridge.monitor' })).toEqual({ method: 'bridge.monitor' });
    // No way to ask the daemon to wait, to pick another limit or another conversation scope: the main process fixes those.
    expect(validateRequest({ method: 'bridge.monitor', after: 139, waitSeconds: 18, limit: 1, conversationId: A })).toEqual({ method: 'bridge.monitor', after: 139 });
    expect(validateRequest({ method: 'bridge.monitor', after: 0 })).toEqual({ method: 'bridge.monitor', after: 0 });
    expect(validateRequest({ method: 'bridge.sessions', workspace: `  ${FOLDER} `, limit: 100 })).toEqual({ method: 'bridge.sessions', workspace: FOLDER });
    expect(validateRequest({ method: 'bridge.sessions', workspace: 'c:/work' })).toEqual({ method: 'bridge.sessions', workspace: 'c:/work' });
    expect(validateRequest({ method: 'bridge.register', sessionId: SESSION.toUpperCase(), workspace: FOLDER, title: '  NAS Agent Pro ', project: 'x', url: 'https://chatgpt.com/c/abc' }))
      .toEqual({ method: 'bridge.register', sessionId: SESSION, workspace: FOLDER, title: 'NAS Agent Pro' });
    expect(validateRequest({ method: 'bridge.register', sessionId: SESSION, workspace: FOLDER, title: '   ' })).toEqual({ method: 'bridge.register', sessionId: SESSION, workspace: FOLDER });
    expect(validateRequest({ method: 'bridge.watch', id: A, backfill: 50 })).toEqual({ method: 'bridge.watch', id: A });
    expect(validateRequest({ method: 'bridge.watch', id: A, stop: false })).toEqual({ method: 'bridge.watch', id: A });
    expect(validateRequest({ method: 'bridge.watch', id: A, stop: true })).toEqual({ method: 'bridge.watch', id: A, stop: true });
  });

  it('refuses wrong ids, cursors, paths and titles', () => {
    for (const bad of [
      { method: 'bridge.monitor', after: -1 }, { method: 'bridge.monitor', after: 1.5 }, { method: 'bridge.monitor', after: '139' }, { method: 'bridge.monitor', after: 2 ** 53 },
      { method: 'bridge.sessions' }, { method: 'bridge.sessions', workspace: '' }, { method: 'bridge.sessions', workspace: 'projects\\x' }, { method: 'bridge.sessions', workspace: '\\\\server\\share' },
      { method: 'bridge.sessions', workspace: 'G:\\PROJECTS\\..\\Windows' }, { method: 'bridge.sessions', workspace: 'G:\\a\nb' }, { method: 'bridge.sessions', workspace: 'G:\\a\u0000b' },
      { method: 'bridge.sessions', workspace: `G:\\${'x'.repeat(500)}` }, { method: 'bridge.sessions', workspace: 7 }, { method: 'bridge.sessions', workspace: 'G:' },
      { method: 'bridge.register', workspace: FOLDER }, { method: 'bridge.register', sessionId: 'abc', workspace: FOLDER }, { method: 'bridge.register', sessionId: SESSION },
      { method: 'bridge.register', sessionId: SESSION, workspace: 'relative' }, { method: 'bridge.register', sessionId: SESSION, workspace: FOLDER, title: 'x'.repeat(201) },
      { method: 'bridge.register', sessionId: SESSION, workspace: FOLDER, title: 'a\tb' }, { method: 'bridge.register', sessionId: SESSION, workspace: FOLDER, title: 5 },
      { method: 'bridge.register', url: 'https://chatgpt.com/c/abc' },
      { method: 'bridge.watch' }, { method: 'bridge.watch', id: 'x' }, { method: 'bridge.watch', id: `${A} ` }, { method: 'bridge.watch', id: A, stop: 'yes' },
      // Nothing that writes into a conversation is a request of this window.
      { method: 'bridge.send' }, { method: 'bridge.handoff' }, { method: 'bridge.checkin' }, { method: 'bridge.report' }, { method: 'bridge.extract' }, { method: 'bridge.discover' },
    ]) expect(validateRequest(bad), JSON.stringify(bad)).toBeNull();
  });

  it('a workspace is a full Windows path without control characters or parent steps', () => {
    expect(windowsFolder('G:\\PROJECTS\\NAS Agent Pro')).toBe('G:\\PROJECTS\\NAS Agent Pro');
    expect(windowsFolder(' d:/x ')).toBe('d:/x');
    for (const bad of ['', 'G:', 'x', '/usr/bin', '..\\x', 'G:\\x\\..', 'G:\\x\r', 'G:\\x\u007f', null, 5, {}]) expect(windowsFolder(bad), JSON.stringify(bad)).toBeNull();
  });

  it('listing sessions, registering and watching are the main window\'s only; reading the monitor is not restricted', () => {
    for (const method of ['bridge.sessions', 'bridge.register', 'bridge.watch']) {
      expect(isMainWindowBridgeRequest({ method })).toBe(true);
      expect(mainWindowOnly({ method })).toMatch(/Only the main window/);
    }
    expect(mainWindowOnly({ method: 'ws.open' })).toMatch(/Only the main window/);
    for (const other of [{ method: 'bridge.monitor' }, { method: 'bridge.status' }, { method: 'tasks.list' }, null, 'bridge.watch']) expect(mainWindowOnly(other)).toBeNull();
  });
});

describe('handleApi: the monitoring requests call exactly their tools', () => {
  const route = async (request: unknown, answer: unknown): Promise<{ name: string; args: Record<string, unknown>; reply: unknown }> => {
    let seen: { name: string; args: Record<string, unknown> } = { name: '', args: {} };
    const reply = await handleApi(request, async (name, args) => { seen = { name, args }; return answer; });
    return { ...seen, reply };
  };

  it('bridge_monitor is asked without waitSeconds, with the cursor and a fixed limit', async () => {
    const first = await route({ method: 'bridge.monitor' }, { monitors: [monitor], events: [event(138), event(139)], cursor: 139, handoffs: [handoff], readOnly: true, contentTrust: 'untrusted' });
    expect(first).toMatchObject({ name: 'bridge_monitor', args: { limit: MONITOR_EVENT_LIMIT }, reply: { ok: true, value: { cursor: 139, readOnly: true, untrusted: true } } });
    expect(first.args).toEqual({ limit: 200 });
    const next = await route({ method: 'bridge.monitor', after: 139 }, { monitors: [], events: [], cursor: 139, handoffs: [] });
    expect(next.args).toEqual({ after: 139, limit: 200 });
    expect('waitSeconds' in next.args).toBe(false);
  });

  it('sessions, register and watch pass validated arguments only', async () => {
    expect(await route({ method: 'bridge.sessions', workspace: FOLDER }, { workspace: FOLDER, sessions: [] })).toMatchObject({ name: 'bridge_sessions', args: { workspace: FOLDER, limit: SESSION_LIMIT }, reply: { ok: true, value: { sessions: [] } } });
    const conversation = { id: A, platform: 'claude', channel: 'claude-code', externalId: SESSION, workspace: FOLDER, createdAt: AT, updatedAt: AT, messageCount: 0 };
    const registered = await route({ method: 'bridge.register', sessionId: SESSION, workspace: FOLDER, title: 'NAS Agent Pro' }, conversation);
    expect(registered).toMatchObject({ name: 'bridge_register', reply: { ok: true, value: { id: A, channel: 'claude-code' } } });
    expect(registered.args).toEqual({ sessionId: SESSION, workspace: FOLDER, title: 'NAS Agent Pro' });
    expect((await route({ method: 'bridge.register', sessionId: SESSION, workspace: FOLDER }, conversation)).args).toEqual({ sessionId: SESSION, workspace: FOLDER });
    expect((await route({ method: 'bridge.watch', id: A }, { monitor, readOnly: true })).args).toEqual({ conversationId: A });
    expect(await route({ method: 'bridge.watch', id: A, stop: true }, { monitor: { ...monitor, active: false } })).toMatchObject({ name: 'bridge_watch', args: { conversationId: A, stop: true }, reply: { ok: true, value: { monitor: { active: false } } } });
  });

  it('a refusal is the daemon\'s own sentence, word for word', async () => {
    const refuse = (text: string) => async (): Promise<never> => { throw new Error(JSON.stringify({ error: text })); };
    expect(await handleApi({ method: 'bridge.sessions', workspace: 'C:\\Users\\owner\\.ssh' }, refuse('Path is not permitted: C:\\Users\\owner\\.ssh')))
      .toEqual({ ok: false, error: 'Path is not permitted: C:\\Users\\owner\\.ssh' });
    expect(await handleApi({ method: 'bridge.watch', id: A, stop: true }, refuse('This conversation is not being monitored'))).toEqual({ ok: false, error: 'This conversation is not being monitored' });
    expect(await handleApi({ method: 'bridge.monitor' }, refuse('Monitoring is not available'))).toEqual({ ok: false, error: 'Monitoring is not available' });
  });

  it('an answer the window does not understand is an error, not an empty screen', async () => {
    expect(await handleApi({ method: 'bridge.monitor' }, async () => 'nope')).toMatchObject({ ok: false });
    expect(await handleApi({ method: 'bridge.monitor' }, async () => ({ events: [] }))).toMatchObject({ ok: false, error: expect.stringMatching(/without a list of monitored conversations/) });
    expect(await handleApi({ method: 'bridge.watch', id: A }, async () => ({ readOnly: true }))).toMatchObject({ ok: false });
    expect(await handleApi({ method: 'bridge.sessions', workspace: FOLDER }, async () => ({ sessions: [] }))).toMatchObject({ ok: false });
    expect(await handleApi({ method: 'bridge.register', sessionId: SESSION, workspace: FOLDER }, async () => ({ id: 'x' }))).toMatchObject({ ok: false });
  });
});

describe('parsers: bridge_monitor, bridge_watch, bridge_sessions, bridge_register, bridge_status', () => {
  it('a full monitor answer: monitors, events oldest first with each number once, cursor, hand-offs', () => {
    const report = parseMonitorReport({
      monitors: [monitor, { conversationId: B, source: 'connector', active: false, state: 'waiting_approval' }, { conversationId: 'nope' }, 'junk'],
      events: [event(139, { type: 'message', messageId: 66, summary: 'assistant: <b>done</b>' }), event(137), event(139, { summary: 'a repeat' }), event(0), { seq: 140, conversationId: 'x', summary: 's' }, { seq: 141, conversationId: A }],
      cursor: 139, handoffs: [handoff, { handoffId: 'x' }], states: ['idle'], readOnly: true, contentTrust: 'untrusted', notice: 'n',
    });
    expect(report.monitors).toHaveLength(2);
    expect(report.monitors[0]).toEqual({ ...monitor });
    expect(report.monitors[1]).toEqual({ conversationId: B, source: 'connector', active: false, state: 'waiting_approval', detail: null, pendingTool: null, pendingSince: null, startedAt: null, updatedAt: null,
      lastActivityAt: null, lastEventSeq: null, title: null, platform: null, channel: null });
    expect(report.events.map((item) => item.seq)).toEqual([137, 139]);
    expect(report.events[1]).toMatchObject({ type: 'message', messageId: 66, summary: 'assistant: <b>done</b>' }); // kept as text; the first copy of a number wins
    expect(report.handoffs).toEqual([handoff]);
    expect(report).toMatchObject({ cursor: 139, readOnly: true, untrusted: true });
  });

  it('empty and missing fields: lists become empty, a missing cursor is null, PowerShell-style single objects are lists of one', () => {
    expect(parseMonitorReport({ monitors: [] })).toEqual({ monitors: [], events: [], cursor: null, handoffs: [], readOnly: false, untrusted: false });
    expect(parseMonitorReport({ monitors: {}, events: {}, handoffs: {}, cursor: 0 })).toMatchObject({ monitors: [], events: [], handoffs: [], cursor: 0 });
    expect(parseMonitorReport({ monitors: monitor, events: event(5), handoffs: handoff, cursor: -3 })).toMatchObject({ monitors: [{ conversationId: A }], events: [{ seq: 5 }], handoffs: [{ handoffId: B }], cursor: null });
    for (const bad of [null, [], 'x', {}, { events: [] }, { monitors: 'all' }]) expect(() => parseMonitorReport(bad), JSON.stringify(bad)).toThrow();
  });

  it('single records: unknown words are kept, missing ones are named, long text is cut, wrong ids are dropped', () => {
    expect(parseMonitor({ conversationId: A })).toMatchObject({ state: 'unknown', source: '', active: false, title: null });
    expect(parseMonitor({ conversationId: A, state: 'thinking', detail: 'x'.repeat(900), title: '' })).toMatchObject({ state: 'thinking', title: null });
    expect(parseMonitor({ conversationId: A, detail: 'x'.repeat(900) })!.detail).toHaveLength(400);
    expect(parseMonitor({ conversationId: 'not-a-uuid', state: 'running' })).toBeNull();
    expect(parseMonitor(null)).toBeNull();
    expect(parseMonitorEvent(event(7, { state: null, at: undefined, messageId: 'x' }))).toEqual({ seq: 7, conversationId: A, type: 'progress', state: null, summary: 'Tool call 7', messageId: null, at: null });
    expect(parseMonitorEvent(event(7, { type: undefined }))).toMatchObject({ type: 'unknown' });
    expect(parseMonitorEvent(event(7, { summary: 'y'.repeat(900) }))!.summary).toHaveLength(400);
    for (const bad of [event(1.5), event(-1), { ...event(3), summary: 5 }, { ...event(3), conversationId: null }, 'x']) expect(parseMonitorEvent(bad), JSON.stringify(bad)).toBeNull();
    expect(parseHandoff({ handoffId: B })).toEqual({ handoffId: B, conversationId: null, sourceConversationId: null, workId: null, instruction: '', status: 'unknown', jobId: null, responseMessageId: null, error: null, createdAt: null, updatedAt: null });
    expect(parseHandoff({ handoffId: B, status: 'needs_human', error: 'needs_human: sign-in page', jobId: 'not-a-uuid' })).toMatchObject({ status: 'needs_human', error: 'needs_human: sign-in page', jobId: null });
    expect(parseHandoff({})).toBeNull();
  });

  it('bridge_watch needs the monitor it changed', () => {
    expect(parseWatch({ monitor: { ...monitor, active: false }, readOnly: true })).toEqual({ monitor: { ...monitor, active: false } });
    expect(() => parseWatch({ readOnly: true })).toThrow(/without the state of the monitoring/);
    expect(() => parseWatch(null)).toThrow();
  });

  it('bridge_sessions: sessions with a valid id only; missing title, date and size are "not reported", never invented', () => {
    const list = parseSessions({ workspace: FOLDER, sessions: [
      { sessionId: SESSION, title: 'NAS Agent Pro', modifiedAt: AT, sizeBytes: 53_178_575, conversationId: A, monitored: true },
      { sessionId: B }, { sessionId: 'nope', title: 'x' }, { sessionId: A, title: 't'.repeat(500), sizeBytes: -1, conversationId: 'x', monitored: 'yes' },
    ], contentTrust: 'untrusted' });
    expect(list.workspace).toBe(FOLDER);
    expect(list.sessions).toHaveLength(3);
    expect(list.sessions[0]).toEqual({ sessionId: SESSION, title: 'NAS Agent Pro', modifiedAt: AT, sizeBytes: 53_178_575, conversationId: A, monitored: true });
    expect(list.sessions[1]).toEqual({ sessionId: B, title: null, modifiedAt: null, sizeBytes: null, conversationId: null, monitored: false });
    expect(list.sessions[2]).toMatchObject({ sizeBytes: null, conversationId: null, monitored: false });
    expect(list.sessions[2]!.title).toHaveLength(200);
    expect(parseSessions({ workspace: FOLDER, sessions: {} })).toEqual({ workspace: FOLDER, sessions: [] });
    for (const bad of [{ sessions: [] }, { workspace: FOLDER }, { workspace: '', sessions: [] }, null]) expect(() => parseSessions(bad), JSON.stringify(bad)).toThrow();
  });

  it('bridge_register answers with the conversation', () => {
    expect(parseRegistered({ id: A, platform: 'claude', channel: 'claude-code', externalId: SESSION, createdAt: AT })).toMatchObject({ id: A, platform: 'claude', channel: 'claude-code', messageCount: 0, title: null });
    expect(() => parseRegistered({ id: A })).toThrow(/does not understand/);
  });

  it('bridge_status: the connector route and live monitoring in fields, never as raw JSON', () => {
    const status = parseBridgeStatus({
      claudeCode: { enabled: true, installed: true, mode: 'read-only' }, web: {}, headless: false, limits: {},
      connector: { enabled: true, how: 'An ordinary conversation takes part itself.' },
      monitoring: { available: true, readOnly: true, sources: { 'claude-code': 'transcript', connector: 'reports', web: 'extractions', smoke: 'signals' }, watched: 1 },
    });
    expect(status.connector).toEqual({ enabled: true, how: 'An ordinary conversation takes part itself.' });
    expect(status.monitoring).toEqual({ available: true, readOnly: true, sources: ['claude-code', 'connector', 'web'], watched: 1 });
    expect(parseBridgeStatus({ connector: {}, monitoring: {} })).toMatchObject({ connector: { enabled: false, how: '' }, monitoring: { available: false, readOnly: false, sources: [], watched: null } });
    expect(parseBridgeStatus({ connector: 'on', monitoring: [] })).toMatchObject({ connector: null, monitoring: null });
  });
});
