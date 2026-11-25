import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { BridgeService } from '../src/bridge.js';
import { BridgeMonitor, reduce, type Progress } from '../src/bridge-monitor.js';
import { interpretLine, listSessions, readAppended, transcriptPath, workspaceSlug } from '../src/claude-transcripts.js';
import { execute } from '../src/operations.js';
import { ExecutionPolicy, remotePolicy } from '../src/policy.js';
import { Ledger } from '../src/ledger.js';
import { openStore } from '../src/store.js';
import type { Config, Job } from '../src/types.js';

// Transcript lines shaped like the ones the Claude CLI writes (checked against a real session store on 2026-11-25).
const SESSION = '11111111-2222-4333-8444-555555555555';
// Times are relative to the real clock, because the monitor compares transcript times with its own.
const BASE = Math.floor(Date.now() / 1000) * 1000;
const at = (n: number): string => new Date(BASE + n * 1000).toISOString();
let lineSeq = 0;
const line = (value: Record<string, unknown>): string => `${JSON.stringify({ sessionId: SESSION, uuid: `u-${String(++lineSeq).padStart(6, '0')}`, ...value })}\n`;
const userLine = (text: string, n = 0, extra: Record<string, unknown> = {}) => line({ type: 'user', timestamp: at(n), message: { role: 'user', content: text }, ...extra });
const sayLine = (text: string, n = 0, stop: string | null = null) => line({ type: 'assistant', timestamp: at(n), message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: stop } });
const toolLine = (name: string, id: string, n = 0) => line({ type: 'assistant', timestamp: at(n), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input: { command: 'type C:\\secret.txt' } }], stop_reason: 'tool_use' } });
const resultLine = (id: string, n = 0, error = false) => line({ type: 'user', timestamp: at(n), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'FILE CONTENT THAT MUST NOT BE COPIED', is_error: error }] } });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'nas-monitor-test-'));
  const work = join(root, 'work'); mkdirSync(work);
  const remoteRoot = join(root, 'remote'); mkdirSync(remoteRoot);
  const store = join(root, 'claude-store');
  const config: Config = { stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [],
    bridge: { enabled: true, claudeCode: true, web: { platforms: [], headless: true, minActionDelayMs: 500, responseTimeoutMs: 20_000 } },
    agentExecutables: { codex: 'C:\\nope\\codex.exe', claude: 'C:\\nope\\claude.exe' },
    remote: { relayUrl: 'https://relay.example', readRoots: [remoteRoot], writeRoots: [remoteRoot], allowedKinds: ['bridge_task'],
      interactive: { sessions: false, commands: [], git: false, memory: false, browser: false, computer: false, bridge: true } } };
  const transcript = (workspace: string, session = SESSION): string => { const dir = join(store, workspaceSlug(workspace)); mkdirSync(dir, { recursive: true }); return join(dir, `${session}.jsonl`); };
  return { root, work, remoteRoot, store, config, transcript, cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) };
}

async function connect(fx: ReturnType<typeof fixture>, origin: 'local' | 'remote', shared?: { db: ReturnType<typeof openStore>; monitor: BridgeMonitor; ledger: Ledger }, agent?: ConstructorParameters<typeof BridgeService>[0]['agent']) {
  const db = shared?.db ?? openStore(fx.config.stateDir);
  const monitor = shared?.monitor ?? new BridgeMonitor(db, { store: fx.store, pendingHintMs: 30_000, stallMs: 300_000 });
  const ledger = shared?.ledger ?? new Ledger(fx.config.stateDir);
  const policy = origin === 'local' ? new ExecutionPolicy(fx.config) : remotePolicy(fx.config);
  const bridge = new BridgeService({ db, config: fx.config, policy, origin, monitor, claudeStore: fx.store, agent });
  const server = new McpServer({ name: `monitor-test-${origin}`, version: '1.0.0' });
  bridge.register(server, ledger);
  const client = new Client({ name: 'monitor-test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await client.callTool({ name, arguments: args }) as { content: { text: string }[]; isError?: boolean };
    return { isError: reply.isError === true, value: JSON.parse(reply.content[0]!.text) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  return { db, monitor, ledger, bridge, policy, call, tools: async () => (await client.listTools()).tools.map((tool) => tool.name), close: async () => { await client.close(); } };
}

test('transcript lines: only prompts and assistant text are kept as text, tools by name only, bookkeeping and sub-agents ignored', () => {
  assert.deepEqual(interpretLine(userLine('Fix the login bug', 1)).map((e) => e.kind), ['user']);
  assert.deepEqual(interpretLine(sayLine('Done.', 2, 'end_turn')).map((e) => e.kind), ['assistant', 'turn_end']);
  const tool = interpretLine(toolLine('Bash', 't1', 3));
  assert.deepEqual(tool.map((e) => e.kind), ['tool_use']);
  assert.ok(!JSON.stringify(tool).includes('secret.txt'), 'tool input is not copied');
  const result = interpretLine(resultLine('t1', 4, true));
  assert.deepEqual(result, [{ kind: 'tool_result', toolId: 't1', error: true, at: at(4) }]);
  assert.ok(!JSON.stringify(result).includes('FILE CONTENT'), 'tool output is not copied');
  assert.deepEqual(interpretLine(line({ type: 'user', timestamp: at(5), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } })).map((e) => e.kind), ['interrupted']);
  assert.deepEqual(interpretLine(line({ type: 'custom-title', customTitle: 'Login work' })).map((e) => e.kind), ['title']);
  assert.deepEqual(interpretLine(line({ type: 'assistant', timestamp: at(6), isApiErrorMessage: true, message: { role: 'assistant', content: [{ type: 'text', text: 'API Error: overloaded' }] } })).map((e) => e.kind), ['error']);
  for (const ignored of [userLine('sub-agent prompt', 1, { isSidechain: true }), userLine('meta', 1, { isMeta: true }), userLine('<local-command-stdout>x</local-command-stdout>'),
    line({ type: 'api-request-blob', message: { role: 'user', content: [{ type: 'text', text: 'copy' }] } }), line({ type: 'data-flow-records', records: [] }), '{broken json\n']) {
    assert.deepEqual(interpretLine(ignored), [], ignored.slice(0, 60));
  }
  const secret = interpretLine(userLine('use this key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA please'));
  assert.match(JSON.stringify(secret), /withheld/, 'credential-looking text is never stored');
});

test('reading appended lines: complete lines only, an unfinished line waits, an over-long line is skipped, a shortened file is followed from its end', () => {
  const fx = fixture();
  try {
    const file = fx.transcript(fx.work);
    const first = userLine('first');
    writeFileSync(file, first + sayLine('half').slice(0, 40));
    let read = readAppended(file, { offset: 0, skip: false });
    assert.deepEqual(read.events.map((e) => e.kind), ['user']);
    const afterFirst = read.cursor.offset;
    assert.deepEqual(readAppended(file, read.cursor).events, [], 'the unfinished line is not read yet');
    writeFileSync(file, first + sayLine('whole', 1, 'end_turn'));
    read = readAppended(file, { offset: afterFirst, skip: false });
    assert.deepEqual(read.events.map((e) => e.kind), ['assistant', 'turn_end']);
    // A line longer than one read is dropped, and reading continues after it.
    appendFileSync(file, line({ type: 'user', message: { role: 'user', content: 'x'.repeat(5_000) } }) + userLine('after the long line'));
    let cursor = read.cursor; const kinds: string[] = [];
    for (let i = 0; i < 20; i += 1) { const next = readAppended(file, cursor, 1_000); kinds.push(...next.events.map((e) => (e.kind === 'user' ? e.text.slice(0, 20) : e.kind))); cursor = next.cursor; }
    assert.deepEqual(kinds, ['after the long line']);
    assert.equal(cursor.offset, statSync(file).size);
    truncateSync(file, 10);
    assert.deepEqual(readAppended(file, cursor).cursor, { offset: 10, skip: false });
    assert.equal(transcriptPath(fx.work, '../../evil', fx.store), undefined, 'a malformed session id is refused');
  } finally { fx.cleanup(); }
});

test('state transitions follow the conversation: running, tool calls, completion, error, interruption', () => {
  let p: Progress = { state: 'idle', detail: null, pendingTool: null, pendingSince: null };
  p = reduce(p, { kind: 'user', text: 'go', at: at(1) }); assert.equal(p.state, 'running');
  p = reduce(p, { kind: 'tool_use', tool: 'Bash', toolId: 't', at: at(2) }); assert.equal(p.pendingTool, 'Bash');
  p = reduce(p, { kind: 'tool_result', toolId: 't', error: true, at: at(3) }); assert.equal(p.pendingTool, null); assert.equal(p.state, 'running', 'a tool error is not the end');
  p = reduce(p, { kind: 'assistant', text: 'ok', at: at(4) }); assert.equal(p.state, 'running');
  assert.equal(reduce(p, { kind: 'turn_end', at: at(5) }).state, 'completed');
  assert.equal(reduce(p, { kind: 'interrupted', at: at(5) }).state, 'interrupted');
  assert.equal(reduce(p, { kind: 'error', text: 'API Error', at: at(5) }).state, 'failed');
});

test('a Claude Code session is followed read-only through its transcript: messages, tool calls, completion, pending tools, stalls', async () => {
  const fx = fixture();
  const local = await connect(fx, 'local');
  try {
    const file = fx.transcript(fx.work);
    writeFileSync(file, line({ type: 'custom-title', customTitle: 'Earlier work' }) + userLine('old question', 1) + sayLine('old answer', 2, 'end_turn'));
    const sizeBefore = statSync(file).size; const mtimeBefore = statSync(file).mtimeMs;

    const sessions = await local.call('bridge_sessions', { workspace: fx.work });
    assert.equal(sessions.value.sessions[0].sessionId, SESSION);
    assert.equal(sessions.value.sessions[0].title, 'Earlier work');
    assert.equal(sessions.value.sessions[0].conversationId, null);
    const registered = await local.call('bridge_register', { sessionId: SESSION, workspace: fx.work });
    const id = registered.value.id as string;
    const watched = await local.call('bridge_watch', { conversationId: id, backfill: 5 });
    assert.equal(watched.value.monitor.state, 'completed', 'the state comes from the end of the transcript');
    assert.equal(watched.value.readOnly, true);
    assert.equal((await local.call('bridge_messages', { conversationId: id })).value.messages.length, 2, 'the backfill recorded the last messages once');
    const start = (await local.call('bridge_monitor', { conversationId: id })).value.cursor as number;

    appendFileSync(file, userLine('Add a test', 10) + toolLine('Bash', 't1', 11));
    local.monitor.tick(Date.parse(at(12)));
    let news = (await local.call('bridge_monitor', { conversationId: id, after: start })).value;
    assert.deepEqual(news.events.map((e: { type: string }) => e.type), ['message', 'state', 'progress']);
    assert.equal(news.monitors[0].state, 'running');
    assert.equal(news.monitors[0].pendingTool, 'Bash');
    assert.ok(!JSON.stringify(news).includes('secret.txt'));

    // Nothing new while the tool is pending: after 30 s it is reported once as waiting (running long, or waiting for approval).
    local.monitor.tick(Date.parse(at(50)));
    local.monitor.tick(Date.parse(at(55)));
    news = (await local.call('bridge_monitor', { conversationId: id, after: news.cursor })).value;
    assert.equal(news.events.length, 1);
    assert.equal(news.events[0].state, 'waiting');
    assert.match(news.events[0].summary, /waits for the owner's approval/);

    appendFileSync(file, resultLine('t1', 56, true) + sayLine('The test is added.', 57, 'end_turn'));
    local.monitor.tick(Date.parse(at(58)));
    news = (await local.call('bridge_monitor', { conversationId: id, after: news.cursor })).value;
    assert.deepEqual(news.events.map((e: { type: string; state: string }) => `${e.type}:${e.state}`), ['progress:running', 'state:running', 'message:running', 'state:completed']);
    assert.equal(news.monitors[0].state, 'completed');
    assert.ok(!JSON.stringify(await local.call('bridge_messages', { conversationId: id, limit: 50 })).includes('FILE CONTENT'), 'tool output never reaches the registry');

    // The same sentence twice is two messages (each transcript line is read once).
    appendFileSync(file, userLine('yes', 60) + sayLine('ok', 61, 'end_turn') + userLine('yes', 62));
    local.monitor.tick(Date.parse(at(63)));
    const all = (await local.call('bridge_messages', { conversationId: id, limit: 50 })).value.messages as { text: string }[];
    assert.equal(all.filter((m) => m.text === 'yes').length, 2);

    // Silence during a request with no tool pending: stalled after five minutes.
    local.monitor.tick(Date.parse(at(63)) + 6 * 60_000);
    assert.equal((await local.call('bridge_monitor', { conversationId: id })).value.monitors[0].state, 'stalled');
    appendFileSync(file, line({ type: 'user', timestamp: at(70), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }));
    local.monitor.tick();
    assert.equal((await local.call('bridge_monitor', { conversationId: id })).value.monitors[0].state, 'interrupted');

    // Read-only: the transcript holds exactly what the test wrote, and stopping ends the following.
    assert.ok(statSync(file).size > sizeBefore && statSync(file).mtimeMs >= mtimeBefore);
    const stopped = await local.call('bridge_watch', { conversationId: id, stop: true });
    assert.equal(stopped.value.monitor.active, false);
    const sizeNow = statSync(file).size;
    appendFileSync(file, userLine('not followed any more', 80));
    local.monitor.tick();
    assert.ok(!(await local.call('bridge_messages', { conversationId: id, limit: 50 })).value.messages.some((m: { text: string }) => m.text.includes('not followed')));
    assert.ok(statSync(file).size > sizeNow);

    // Waiting for news returns as soon as an event exists.
    await local.call('bridge_watch', { conversationId: id });
    const cursor = (await local.call('bridge_monitor', { conversationId: id })).value.cursor as number;
    setTimeout(() => { appendFileSync(file, userLine('late prompt', 90)); local.monitor.tick(); }, 300);
    const began = Date.now();
    const waited = (await local.call('bridge_monitor', { conversationId: id, after: cursor, waitSeconds: 10 })).value;
    assert.ok(waited.events.length >= 1 && Date.now() - began < 5_000);
    assert.deepEqual(listSessions(fx.work, 10, fx.store).map((s) => s.sessionId), [SESSION]);
  } finally { await local.close(); local.db.close(); local.ledger.close(); fx.cleanup(); }
});

test('monitoring respects the origin: a remote client can only follow sessions of its own workspace and sees only its own events', async () => {
  const fx = fixture();
  const local = await connect(fx, 'local');
  const remote = await connect(fx, 'remote', { db: local.db, monitor: local.monitor, ledger: local.ledger });
  try {
    writeFileSync(fx.transcript(fx.work), userLine('private local work', 1));
    const refused = await remote.call('bridge_register', { sessionId: SESSION, workspace: fx.work });
    assert.equal(refused.isError, true, 'a workspace outside the remote roots cannot be registered remotely');
    assert.equal((await remote.call('bridge_sessions', { workspace: fx.work })).isError, true);
    const mine = (await local.call('bridge_register', { sessionId: SESSION, workspace: fx.work })).value.id as string;
    await local.call('bridge_watch', { conversationId: mine });
    assert.equal((await remote.call('bridge_watch', { conversationId: mine })).isError, true, 'another origin\'s conversation is unknown');
    assert.equal((await remote.call('bridge_monitor', { conversationId: mine })).isError, true);
    appendFileSync(fx.transcript(fx.work), userLine('more private work', 2));
    local.monitor.tick();
    const seen = (await remote.call('bridge_monitor', {})).value;
    assert.deepEqual(seen.monitors, []); assert.deepEqual(seen.events, []);
    assert.ok((await local.call('bridge_monitor', {})).value.events.length > 0);
    for (const name of ['bridge_sessions', 'bridge_watch', 'bridge_monitor', 'bridge_checkin', 'bridge_report']) assert.ok((await remote.tools()).includes(name), name);
  } finally { await local.close(); await remote.close(); local.db.close(); local.ledger.close(); fx.cleanup(); }
});

test('connector route: ordinary ChatGPT and Claude conversations check in, report incrementally, and hand work to each other both ways', async () => {
  const fx = fixture();
  const remote = await connect(fx, 'remote');
  try {
    assert.equal((await remote.call('bridge_checkin', {})).isError, true, 'the platform is needed the first time');
    const chatgpt = (await remote.call('bridge_checkin', { platform: 'chatgpt', title: 'Planning chat', url: 'https://chatgpt.com/c/6b062abb-ffb0-83ed-a5f7-823665d1f919' })).value;
    const claude = (await remote.call('bridge_checkin', { platform: 'claude', title: 'Review chat' })).value;
    assert.equal(chatgpt.conversation.channel, 'connector');
    assert.equal(chatgpt.conversation.externalId, '6b062abb-ffb0-83ed-a5f7-823665d1f919');
    assert.deepEqual(chatgpt.inbox, []);
    assert.equal((await remote.call('bridge_checkin', { platform: 'claude', url: 'https://chatgpt.com/c/6b062abb-ffb0-83ed-a5f7-823665d1f919' })).isError, true);

    // Incremental reports: a repeated report stores nothing twice; a credential is withheld.
    const first = (await remote.call('bridge_report', { conversationId: chatgpt.conversationId, status: 'running', progress: 'Drafting the plan',
      messages: [{ role: 'user', text: 'Plan the release' }, { role: 'assistant', text: 'Here is the plan: 1) freeze 2) test 3) ship' }] })).value;
    assert.deepEqual([first.recorded, first.withheld], [2, 0]);
    const again = (await remote.call('bridge_report', { conversationId: chatgpt.conversationId,
      messages: [{ role: 'assistant', text: 'Here is the plan: 1) freeze 2) test 3) ship' }, { role: 'user', text: 'my key is sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }, { role: 'user', text: 'Ask Claude to review it' }] })).value;
    assert.deepEqual([again.recorded, again.withheld], [1, 1]);
    assert.equal((await remote.call('bridge_monitor', { conversationId: chatgpt.conversationId })).value.monitors[0].state, 'running');

    // ChatGPT hands the plan to the Claude conversation, with its last messages as context. Nothing is pushed: it waits to be picked up.
    assert.equal((await remote.call('bridge_send', { platform: 'claude', conversationId: claude.conversationId, message: 'hello' })).isError, true);
    const handoff = (await remote.call('bridge_handoff', { to: { platform: 'claude', conversationId: claude.conversationId }, instruction: 'Review this release plan',
      transferFrom: { conversationId: chatgpt.conversationId, lastMessages: 3 } })).value;
    assert.equal(handoff.status, 'waiting_pickup');
    assert.equal(remote.ledger.claim() ?? null, null, 'no job is queued: nothing is driven on the platform');

    const pickup = (await remote.call('bridge_checkin', { conversationId: claude.conversationId })).value;
    assert.equal(pickup.inbox.length, 1);
    assert.equal(pickup.inbox[0].handoffId, handoff.handoffId);
    assert.match(pickup.inbox[0].message, /Review this release plan[\s\S]*1\) freeze 2\) test 3\) ship/);
    assert.ok(!pickup.inbox[0].message.includes('sk-ant'), 'the withheld credential was never transferred');
    assert.deepEqual((await remote.call('bridge_checkin', { conversationId: claude.conversationId })).value.inbox, [], 'a hand-off is delivered once');
    assert.equal((await remote.call('bridge_report', { conversationId: chatgpt.conversationId, handoffId: handoff.handoffId, result: 'x' })).isError, true, 'only the conversation that received it can answer');

    await remote.call('bridge_report', { conversationId: claude.conversationId, status: 'waiting_approval', progress: 'Waiting for the user to allow the review' });
    assert.equal((await remote.call('bridge_monitor', { conversationId: claude.conversationId })).value.monitors[0].state, 'waiting_approval');
    const done = (await remote.call('bridge_report', { conversationId: claude.conversationId, status: 'completed', handoffId: handoff.handoffId, result: 'Review: add a rollback step before shipping.' })).value;
    assert.equal(done.handoff, 'completed');
    assert.equal((await remote.call('bridge_report', { conversationId: claude.conversationId, handoffId: handoff.handoffId, result: 'again' })).isError, true, 'answered once');

    // The requester sees completion in the monitor and reads the answer; then Claude hands work back the other way.
    const view = (await remote.call('bridge_monitor', {})).value;
    const entry = view.handoffs.find((h: { handoffId: string }) => h.handoffId === handoff.handoffId);
    assert.equal(entry.status, 'completed');
    assert.ok(view.events.some((e: { type: string; summary: string }) => e.type === 'handoff' && /completed/.test(e.summary)));
    const answer = (await remote.call('bridge_messages', { conversationId: claude.conversationId })).value.messages.find((m: { id: number }) => m.id === entry.responseMessageId);
    assert.equal(answer.text, 'Review: add a rollback step before shipping.');
    const back = (await remote.call('bridge_handoff', { to: { platform: 'chatgpt', conversationId: chatgpt.conversationId }, instruction: 'Apply the review to the plan', transferFrom: { conversationId: claude.conversationId, lastMessages: 2 } })).value;
    const received = (await remote.call('bridge_checkin', { conversationId: chatgpt.conversationId })).value.inbox;
    assert.equal(received[0].handoffId, back.handoffId);
    assert.match(received[0].message, /rollback step/);
    const failed = (await remote.call('bridge_report', { conversationId: chatgpt.conversationId, handoffId: back.handoffId, failed: true, result: 'The user declined' })).value;
    assert.equal(failed.handoff, 'failed');
    assert.ok((await remote.call('bridge_monitor', { conversationId: chatgpt.conversationId })).value.events.some((e: { type: string }) => e.type === 'error'));
    const status = (await remote.call('bridge_status', {})).value;
    assert.equal(status.connector.enabled, true); assert.equal(status.monitoring.readOnly, true);
  } finally { await remote.close(); remote.db.close(); remote.ledger.close(); fx.cleanup(); }
});

test('a hand-off to Claude Code is followed while it runs: progress before the answer, the answer stored once, failure reported', async () => {
  const fx = fixture();
  const session: { id?: string } = {};
  const agent = async (_engine: string, workspace: string, prompt: string, _config: Config, _signal: AbortSignal, args: string[] = []): Promise<string> => {
    session.id = args[1];
    if (prompt.includes('explode')) throw new Error('claude exited with code 1');
    // What the real CLI does while it works: it appends to its own transcript.
    const file = fx.transcript(workspace, args[1]);
    appendFileSync(file, userLine(prompt, 1) + toolLine('Grep', 'g1', 2));
    shared.monitor.tick();
    midway.push(...(shared.monitor.events('local', {}).events.map((e) => e.summary)));
    appendFileSync(file, resultLine('g1', 3) + sayLine('Reviewed: two issues found.', 4, 'end_turn'));
    shared.monitor.tick();
    return JSON.stringify({ engine: 'claude', text: 'Reviewed: two issues found.' });
  };
  const midway: string[] = [];
  const shared = await connect(fx, 'local', undefined, agent);
  try {
    const run = async (jobId: string): Promise<void> => {
      const job = shared.ledger.claim() as Job;
      assert.equal(job.id, jobId);
      try { shared.ledger.finish(job.id, 'succeeded', await execute(job, shared.policy, new AbortController().signal, fx.config, { bridge: shared.bridge }), null); }
      catch (error) { shared.ledger.finish(job.id, 'failed', null, (error as Error).message); }
    };
    const handoff = (await shared.call('bridge_handoff', { to: { platform: 'claude' }, instruction: 'Review the module', workspace: fx.work })).value;
    await run(handoff.jobId);
    assert.ok(midway.some((s) => s === 'Tool call: Grep'), 'the tool call was visible while Claude was still working');
    const view = (await shared.call('bridge_monitor', {})).value;
    assert.equal(view.monitors[0].state, 'completed');
    assert.equal(view.monitors[0].source, 'claude-code');
    assert.equal(view.handoffs[0].status, 'completed');
    const messages = (await shared.call('bridge_messages', { conversationId: view.monitors[0].conversationId, limit: 50 })).value.messages as { direction: string; text: string }[];
    assert.equal(messages.filter((m) => m.text === 'Reviewed: two issues found.').length, 1, 'the answer seen in the transcript and the answer returned are one message');
    assert.equal(messages.find((m) => m.text === 'Reviewed: two issues found.')?.direction, 'received');
    assert.equal(messages.filter((m) => m.direction === 'sent').length, 1);

    const bad = (await shared.call('bridge_handoff', { to: { platform: 'claude', conversationId: view.monitors[0].conversationId }, instruction: 'Please explode' })).value;
    await run(bad.jobId);
    const after = (await shared.call('bridge_monitor', { after: view.cursor })).value;
    assert.ok(after.events.some((e: { type: string; summary: string }) => e.type === 'error' && /failed/.test(e.summary)));
    assert.equal(after.handoffs.find((h: { handoffId: string }) => h.handoffId === bad.handoffId).status, 'failed');
  } finally { await shared.close(); shared.db.close(); shared.ledger.close(); fx.cleanup(); }
});
