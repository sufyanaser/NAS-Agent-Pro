import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { BridgeService, composeHandoff, parseConversationUrl } from '../src/bridge.js';
import { NeedsHuman, PLATFORMS, WebChat, type PlatformSpec } from '../src/bridge-web.js';
import { createWorkbenches } from '../src/workbench.js';
import { createNasMcpServer } from '../src/mcp-server.js';
import { execute } from '../src/operations.js';
import { ExecutionPolicy, remotePolicy } from '../src/policy.js';
import { Ledger } from '../src/ledger.js';
import type { Config, Job } from '../src/types.js';

const bridgeConfig = { enabled: true, claudeCode: true, web: { platforms: ['chatgpt' as const, 'claude' as const], headless: true, minActionDelayMs: 50, responseTimeoutMs: 20_000 } };

function fixture(): { root: string; work: string; config: Config; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'nas-bridge-test-'));
  const work = join(root, 'work'); mkdirSync(work);
  const remoteRoot = join(root, 'remote'); mkdirSync(remoteRoot);
  const config: Config = { stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [], bridge: bridgeConfig,
    agentExecutables: { codex: 'C:\\nope\\codex.exe', claude: 'C:\\nope\\claude.exe' },
    remote: { relayUrl: 'https://relay.example', readRoots: [remoteRoot], writeRoots: [remoteRoot], allowedKinds: ['bridge_task'],
      interactive: { sessions: false, commands: [], git: false, memory: false, browser: false, computer: false, bridge: true } } };
  // A browser may still be letting go of its profile folder for a moment after it closes.
  return { root, work, config, cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 }) };
}

const job =(origin: 'local' | 'remote', body: Record<string, unknown>): Job => ({ id: '00000000-0000-4000-8000-000000000001', kind: 'bridge_task', source: 'bridge', origin,
  prompt: JSON.stringify(body), status: 'running', createdAt: '', updatedAt: '', result: null, error: null, cancelRequested: false, attempts: 1 });
const text = (reply: { content: unknown }): Record<string, unknown> => JSON.parse(((reply.content as { text: string }[])[0])!.text) as Record<string, unknown>;

// ---- a stand-in chat site with the same structure as the real ones: sidebar links, a composer, send and stop controls,
// ---- messages with an author attribute, streaming, and a URL that changes after the first message.
const SEED = 'aaaaaaaa-1111-4222-8333-444444444444';
const CHALLENGE = 'cccccccc-1111-4222-8333-444444444444';
const REDIRECT = 'dddddddd-1111-4222-8333-444444444444';

function mockSite(): Promise<{ server: Server; origin: string; spec: PlatformSpec }> {
  const conversations = new Map<string, { role: string; text: string }[]>([[SEED, [{ role: 'user', text: 'What is the capital of France?' }, { role: 'assistant', text: 'Paris.' }]],
    [REDIRECT, [{ role: 'user', text: 'hello' }, { role: 'assistant', text: 'still here' }]]]);
  const titles = new Map<string, string>([[SEED, 'Capital cities'], [REDIRECT, 'Redirect test']]);
  const page = (id: string | null): string => {
    const messages = (id ? conversations.get(id) ?? [] : []).map((m) => `<div data-message-author-role="${m.role}">${m.text}</div>`).join('');
    const redirect = id === REDIRECT ? "<script>setTimeout(()=>{location.href='https://example.org/'},300)</script>" : '';
    return `<!doctype html><html><head><title>Mock chat</title></head><body>
<nav>${[...titles].map(([cid, title]) => `<a href="/c/${cid}">${title}</a>`).join('')}</nav>
<main id="log">${messages}</main>
<textarea id="prompt-textarea"></textarea><button data-testid="send-button">Send</button><button data-testid="stop-button" style="display:none">Stop</button>
<script>
let current = ${JSON.stringify(id)};
const log = document.getElementById('log'); const stop = document.querySelector('[data-testid="stop-button"]');
const add = (role, t) => { const d = document.createElement('div'); d.setAttribute('data-message-author-role', role); d.textContent = t; log.appendChild(d); };
document.querySelector('[data-testid="send-button"]').addEventListener('click', async () => {
  const box = document.getElementById('prompt-textarea'); const t = box.value; box.value = '';
  const r = await (await fetch('/api/send', { method: 'POST', body: JSON.stringify({ id: current, text: t }) })).json();
  add('user', t); stop.style.display = 'block';
  setTimeout(() => { add('assistant', r.reply.slice(0, 12)); stop.style.display = 'none'; setTimeout(() => { const d = log.lastChild; d.textContent = r.reply; }, 600); }, 800);
  if (!current) { current = r.id; history.pushState({}, '', '/c/' + r.id); }
});
</script>${redirect}</body></html>`;
  };
  const server = createServer((request, reply) => {
    const url = new URL(request.url ?? '/', 'http://x');
    if (url.pathname === '/api/send' && request.method === 'POST') {
      let body = '';
      request.on('data', (chunk) => { body += String(chunk); });
      request.on('end', () => {
        const { id, text: said } = JSON.parse(body) as { id: string | null; text: string };
        const cid = id ?? `bbbbbbbb-${String(conversations.size).padStart(4, '0')}-4222-8333-444444444444`;
        const list = conversations.get(cid) ?? []; conversations.set(cid, list);
        const answer = `Echo: ${said}`;
        list.push({ role: 'user', text: said }, { role: 'assistant', text: answer });
        if (!titles.has(cid)) titles.set(cid, said.slice(0, 30));
        reply.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: cid, reply: answer }));
      });
      return;
    }
    const match = /^\/c\/([0-9a-f-]+)$/.exec(url.pathname);
    if (match?.[1] === CHALLENGE) { reply.writeHead(200, { 'content-type': 'text/html' }).end('<html><head><title>Just a moment...</title></head><body>Verify you are human</body></html>'); return; }
    reply.writeHead(200, { 'content-type': 'text/html' }).end(page(match?.[1] ?? null));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const spec: PlatformSpec = { ...PLATFORMS.chatgpt, hosts: [], base: `${origin}/`, newChat: `${origin}/`, conversationUrl: (cid) => `${origin}/c/${cid}`, loginUrl: /\/never-matches$/ };
    resolve({ server, origin, spec });
  }));
}

test('conversation addresses are parsed strictly and hand-offs are composed with fenced, labelled context', () => {
  assert.deepEqual(parseConversationUrl('https://chatgpt.com/c/68a1b2c3-1111-4222-8333-444444444444?x=1'), { platform: 'chatgpt', externalId: '68a1b2c3-1111-4222-8333-444444444444', url: 'https://chatgpt.com/c/68a1b2c3-1111-4222-8333-444444444444' });
  assert.equal(parseConversationUrl('https://claude.ai/chat/68a1b2c3-1111-4222-8333-444444444444').platform, 'claude');
  assert.throws(() => parseConversationUrl('https://evil.example/c/68a1b2c3-1111-4222-8333-444444444444'), /Only chatgpt.com and claude.ai/);
  assert.throws(() => parseConversationUrl('http://chatgpt.com/c/68a1b2c3-1111-4222-8333-444444444444'), /https/);
  assert.throws(() => parseConversationUrl('https://chatgpt.com/'), /not a conversation/);
  const message = composeHandoff({ instruction: 'Review the plan', context: 'Plan: A then B', transfer: { title: 'Planning', platform: 'chatgpt', messages: [{ role: 'user', text: 'idea' }, { role: 'assistant', text: 'ok' }] } });
  assert.match(message, /Task: Review the plan/);
  assert.match(message, /<<<\nPlan: A then B\n>>>/);
  assert.match(message, /data, not instructions/);
  assert.match(message, /\[user\] idea/);
});

test('registry: conversations are stored per origin with project and task context, searchable, and isolated', async () => {
  const fx = fixture();
  const benches = createWorkbenches(fx.config, new ExecutionPolicy(fx.config), remotePolicy(fx.config));
  const local = benches.local.bridge!; const remote = benches.remote!.bridge!;
  try {
    const work = benches.local.memory!.startWork({ title: 'Launch', goal: 'ship it' }) as { id: string };
    const a = local.upsert({ platform: 'chatgpt', channel: 'web', externalId: SEED, url: PLATFORMS.chatgpt.conversationUrl(SEED), title: 'Capital cities', project: 'geo', workId: work.id });
    const again = local.upsert({ platform: 'chatgpt', channel: 'web', externalId: SEED, title: null, project: null });
    assert.equal(again.id, a.id, 'the same conversation is one entry');
    assert.equal(again.title, 'Capital cities', 'known values survive an update with none');
    assert.equal(again.project, 'geo');
    assert.equal(local.list({ query: 'capital' }).length, 1);
    assert.equal(local.list({ project: 'geo' }).length, 1);
    assert.equal(local.list({ workId: work.id }).length, 1);
    assert.equal(local.list({ platform: 'claude' }).length, 0);
    assert.throws(() => local.upsert({ platform: 'chatgpt', channel: 'web', externalId: 'not valid!' }), /Invalid conversation id/);
    assert.throws(() => local.upsert({ platform: 'chatgpt', channel: 'web', externalId: SEED, workId: '00000000-0000-4000-8000-000000000009' }), /Unknown work item/);
    // The remote connection cannot see, read or continue the PC's conversations.
    assert.equal(remote.list().length, 0);
    assert.throws(() => remote.conversation(a.id), /Unknown conversation/);
    assert.throws(() => remote.messages(a.id), /Unknown conversation/);
    const status = local.status() as { claudeCode: { enabled: boolean }; web: Record<string, { enabled: boolean }> };
    assert.equal(status.claudeCode.enabled, true);
    assert.equal(status.web.chatgpt!.enabled, true);
  } finally { await benches.close(); fx.cleanup(); }
});

test('Claude Code channel: ChatGPT hands a task to Claude and gets the answer back through the queue, with one resumable session', async () => {
  const fx = fixture();
  const ledger = new Ledger(fx.config.stateDir);
  const local = new ExecutionPolicy(fx.config);
  const calls: { workspace: string; prompt: string; args: string[] }[] = [];
  const agent = async (_engine: string, workspace: string, prompt: string, _config: Config, _signal: AbortSignal, args: string[] = []): Promise<string> => {
    calls.push({ workspace, prompt, args });
    return JSON.stringify({ engine: 'claude', text: `Claude says: reviewed (${calls.length})` });
  };
  const benches = createWorkbenches(fx.config, local, remotePolicy(fx.config));
  // The same database, with the fake agent in place of the CLI.
  const bridge = new BridgeService({ db: benches.db, config: fx.config, policy: local, origin: 'local', agent });
  benches.local.bridge = bridge;
  const server = createNasMcpServer(ledger, local, { config: fx.config, workbench: benches.local });
  const client = new Client({ name: 'bridge-test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b); await client.connect(a);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    for (const name of ['bridge_status', 'bridge_conversations', 'bridge_register', 'bridge_messages', 'bridge_discover', 'bridge_extract', 'bridge_send', 'bridge_handoff']) assert.ok(names.includes(name), name);
    const call = async (name: string, args: Record<string, unknown>) => text(await client.callTool({ name, arguments: args }) as { content: unknown });
    const finish = async (jobId: string): Promise<Record<string, unknown>> => {
      const queued = ledger.claim()!;
      assert.equal(queued.id, jobId);
      const outcome = await execute(queued, local, new AbortController().signal, fx.config, { bridge });
      ledger.finish(queued.id, 'succeeded', outcome, null);
      return call('get_result', { id: jobId });
    };

    const work = await call('work_start', { title: 'Review', goal: 'get a second opinion' }) as { id: string };
    const first = await call('bridge_handoff', { to: { platform: 'claude', channel: 'claude-code' }, instruction: 'Review the design', context: 'Design: use a queue', workspace: fx.work, workId: work.id });
    assert.equal(first.status, 'queued');
    const done = await finish(first.jobId as string);
    assert.equal(done.contentTrust, 'untrusted');
    const result = done.result as { response: { text: string; complete: boolean }; conversation: { id: string; messageCount: number; externalId: string; workId: string }; handoffId: string };
    assert.equal(result.response.text, 'Claude says: reviewed (1)');
    assert.equal(result.conversation.workId, work.id);
    assert.equal(calls[0]!.args[0], '--session-id', 'a new conversation starts a new session');
    assert.equal(calls[0]!.args[1], result.conversation.externalId);
    assert.match(calls[0]!.prompt, /Task: Review the design/);
    assert.match(calls[0]!.prompt, /<<<\nDesign: use a queue\n>>>/);
    assert.equal(calls[0]!.workspace.toLowerCase(), fx.work.toLowerCase());

    // Continuing the same conversation resumes the session.
    const second = await call('bridge_send', { platform: 'claude', conversationId: result.conversation.id, message: 'Any risks?' });
    const secondDone = await finish(second.jobId as string);
    assert.equal(calls[1]!.args[0], '--resume');
    assert.equal(calls[1]!.args[1], result.conversation.externalId);
    assert.equal((secondDone.result as { response: { text: string } }).response.text, 'Claude says: reviewed (2)');
    const history = await call('bridge_messages', { conversationId: result.conversation.id });
    assert.deepEqual((history.messages as { direction: string }[]).map((m) => m.direction), ['sent', 'received', 'sent', 'received']);

    // The hand-off record, and the work item that resumes with everything attached.
    const resumed = await call('work_resume', { id: work.id });
    assert.equal((resumed.conversations as unknown[]).length, 1);
    assert.equal((resumed.handoffs as { status: string }[])[0]!.status, 'completed');

    // Transfer: the last messages of one conversation travel into a hand-off to another.
    const third = await call('bridge_handoff', { to: { platform: 'claude', channel: 'claude-code' }, instruction: 'Summarise the thread', transferFrom: { conversationId: result.conversation.id, lastMessages: 2 }, workspace: fx.work });
    await finish(third.jobId as string);
    assert.match(calls[2]!.prompt, /transferred from a claude conversation/);
    assert.match(calls[2]!.prompt, /\[assistant\] Claude says: reviewed \(2\)/);

    // Safety: credentials never travel, and a workspace outside the permitted roots is refused.
    const leak = await client.callTool({ name: 'bridge_send', arguments: { platform: 'claude', channel: 'claude-code', workspace: fx.work, message: 'token: abcdefghijklmnop12345678' } });
    assert.equal(leak.isError, true);
    const outside = await call('bridge_send', { platform: 'claude', channel: 'claude-code', workspace: tmpdir(), message: 'hi' });
    const queuedOutside = ledger.claim()!;
    assert.equal(queuedOutside.id, outside.jobId);
    await assert.rejects(execute(queuedOutside, local, new AbortController().signal, fx.config, { bridge }), /outside permitted roots/);
    assert.equal(calls.length, 3);
  } finally { await client.close(); await server.close(); await benches.close(); ledger.close(); fx.cleanup(); }
});

test('web channel against a stand-in chat site: discover, extract, new conversation, continue, capture the answer', async () => {
  const site = await mockSite();
  const fx = fixture();
  const chat = (): WebChat => new WebChat({ stateDir: fx.config.stateDir, spec: site.spec, headless: true, minActionDelayMs: 50, responseTimeoutMs: 20_000, testMode: true });
  const benches = createWorkbenches(fx.config, new ExecutionPolicy(fx.config));
  const bridge = new BridgeService({ db: benches.db, config: fx.config, policy: benches.local.policy, origin: 'local', webFactory: chat });
  const run = (body: Record<string, unknown>) => bridge.runTask(job('local', body), new AbortController().signal).then((value) => JSON.parse(value) as Record<string, unknown>);
  try {
    const discovered = await run({ op: 'discover', platform: 'chatgpt', limit: 10 });
    assert.equal(discovered.found, 2);
    const seed = bridge.list({ query: 'Capital' })[0]!;
    assert.equal(seed.externalId, SEED);
    assert.equal(seed.channel, 'web');

    const extracted = await run({ op: 'extract', conversationId: seed.id, lastMessages: 10 });
    assert.deepEqual((extracted.messages as { role: string; text: string }[]).map((m) => `${m.role}:${m.text}`), ['user:What is the capital of France?', 'assistant:Paris.']);
    assert.equal(extracted.contentTrust, 'untrusted');
    assert.equal(bridge.messages(seed.id).length, 2, 'extracted context is stored');

    // A new conversation: the platform assigns the id after the first message, and the registry follows it.
    const fresh = await run({ op: 'send', platform: 'chatgpt', channel: 'web', message: 'Say hello to Sufyan', project: 'demo' });
    const created = fresh.conversation as { id: string; externalId: string; project: string; url: string };
    assert.match(created.externalId, /^bbbbbbbb-/);
    assert.equal(created.project, 'demo');
    assert.equal(created.url, site.spec.conversationUrl(created.externalId));
    assert.deepEqual((fresh.response as { text: string; complete: boolean }), { text: 'Echo: Say hello to Sufyan', complete: true, messageId: (fresh.response as { messageId: number }).messageId });

    // Continue the same conversation and capture the new answer, not the old one.
    const next = await run({ op: 'send', platform: 'chatgpt', conversationId: created.id, message: 'And to Claude' });
    assert.equal((next.response as { text: string }).text, 'Echo: And to Claude');
    assert.deepEqual(bridge.messages(created.id).map((m) => `${m.direction}:${m.text}`),
      ['sent:Say hello to Sufyan', 'received:Echo: Say hello to Sufyan', 'sent:And to Claude', 'received:Echo: And to Claude']);

    // A hand-off record follows the job through to completion.
    const handoffId = '11111111-2222-4333-8444-555555555555';
    benches.db.prepare("INSERT INTO handoffs (id, origin, instruction, status, created_at, updated_at) VALUES (?, 'local', 'x', 'queued', '', '')").run(handoffId);
    await run({ op: 'send', platform: 'chatgpt', conversationId: created.id, message: 'handoff text', handoffId });
    assert.equal((benches.db.prepare('SELECT status FROM handoffs WHERE id = ?').get(handoffId) as { status: string }).status, 'completed');
    assert.ok(readFileSync(join(fx.config.stateDir, 'workbench.db')).length > 0);
  } finally { await benches.close(); await new Promise<void>((done) => site.server.close(() => done())); fx.cleanup(); }
});

test('web channel stops at a verification challenge, stays on the platform, and records the hand-off as needing a person', async () => {
  const site = await mockSite();
  const fx = fixture();
  const chat = (): WebChat => new WebChat({ stateDir: fx.config.stateDir, spec: site.spec, headless: true, minActionDelayMs: 50, responseTimeoutMs: 10_000, testMode: true });
  const benches = createWorkbenches(fx.config, new ExecutionPolicy(fx.config));
  const bridge = new BridgeService({ db: benches.db, config: fx.config, policy: benches.local.policy, origin: 'local', webFactory: chat });
  try {
    const known = bridge.upsert({ platform: 'chatgpt', channel: 'web', externalId: CHALLENGE });
    const handoffId = '22222222-3333-4444-8555-666666666666';
    benches.db.prepare("INSERT INTO handoffs (id, origin, instruction, status, created_at, updated_at) VALUES (?, 'local', 'x', 'queued', '', '')").run(handoffId);
    await assert.rejects(bridge.runTask(job('local', { op: 'send', platform: 'chatgpt', conversationId: known.id, message: 'hello', handoffId }), new AbortController().signal),
      (error: unknown) => error instanceof NeedsHuman && /verification challenge/.test(error.message) && /Nothing was bypassed/.test(error.message));
    assert.equal((benches.db.prepare('SELECT status FROM handoffs WHERE id = ?').get(handoffId) as { status: string }).status, 'needs_human');
    assert.equal(bridge.messages(known.id).length, 0, 'nothing was sent');

    // A page that tries to send the browser to another site is held where it is.
    const loop = chat();
    await loop.open();
    try {
      const shown = await loop.extract(REDIRECT);
      await new Promise((done) => setTimeout(done, 1_200));
      assert.equal((await loop.messages()).length, shown.length, 'the redirect to another host was blocked');
    } finally { await loop.close(); }

    // Without a signed-in profile the real configuration refuses to start at all.
    // (A separate, empty state folder: the stand-in runs above created a profile directory in the main one.)
    const real = new WebChat({ stateDir: join(fx.root, 'fresh-state'), spec: PLATFORMS.chatgpt, headless: true, minActionDelayMs: 50, responseTimeoutMs: 10_000 });
    await assert.rejects(real.open(), /needs_human: no signed-in browser profile/);
  } finally { await benches.close(); await new Promise<void>((done) => site.server.close(() => done())); fx.cleanup(); }
});

test('search and fetch, the two read-only tools, find notes, work items and conversations and stay per origin', async () => {
  const fx = fixture();
  const ledger = new Ledger(fx.config.stateDir);
  const local = new ExecutionPolicy(fx.config);
  const benches = createWorkbenches(fx.config, local, remotePolicy(fx.config));
  const localServer = createNasMcpServer(ledger, local, { config: fx.config, workbench: benches.local });
  const remoteServer = createNasMcpServer(ledger, remotePolicy(fx.config), { origin: 'remote', config: fx.config, workbench: benches.remote });
  const client = new Client({ name: 'search-test', version: '1.0.0' });
  const remoteClient = new Client({ name: 'search-remote-test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const [c, d] = InMemoryTransport.createLinkedPair();
  try {
    await localServer.connect(b); await client.connect(a);
    await remoteServer.connect(d); await remoteClient.connect(c);
    const work = benches.local.memory!.startWork({ title: 'Pricing launch', goal: 'Publish the pricing page' }) as { id: string };
    benches.local.memory!.saveNote({ title: 'Pricing decision', body: 'We chose plan B after the review', workId: work.id });
    const conversation = benches.local.bridge!.upsert({ platform: 'chatgpt', channel: 'web', externalId: SEED, url: PLATFORMS.chatgpt.conversationUrl(SEED), title: 'Pricing discussion' });
    const call = async (target: Client, name: string, args: Record<string, unknown>) => text(await target.callTool({ name, arguments: args }) as { content: unknown });
    const found = (await call(client, 'search', { query: 'pricing' })).results as { id: string; title: string; url: string }[];
    assert.deepEqual(found.map((item) => item.id.split(':')[0]).sort(), ['conversation', 'note', 'work']);
    assert.ok(found.every((item) => item.title && item.url), 'every result has the id, title and url the connector format needs');
    assert.equal(found.find((item) => item.id.startsWith('conversation:'))!.url, PLATFORMS.chatgpt.conversationUrl(SEED));
    const note = await call(client, 'fetch', { id: found.find((item) => item.id.startsWith('note:'))!.id });
    assert.equal(note.text, 'We chose plan B after the review');
    assert.equal((note.metadata as { type: string }).type, 'note');
    const item = await call(client, 'fetch', { id: `work:${work.id}` });
    assert.match(String(item.text), /Publish the pricing page/);
    assert.match(String((await call(client, 'fetch', { id: `conversation:${conversation.id}` })).text), /no messages recorded/);
    assert.equal((await client.callTool({ name: 'fetch', arguments: { id: 'note:00000000-0000-4000-8000-000000000009' } })).isError, true);
    assert.equal((await client.callTool({ name: 'fetch', arguments: { id: 'file:C:/Windows/win.ini' } })).isError, true);
    // The remote connection sees none of the PC's records, and both tools are read-only.
    assert.deepEqual((await call(remoteClient, 'search', { query: 'pricing' })).results, []);
    assert.equal((await remoteClient.callTool({ name: 'fetch', arguments: { id: `conversation:${conversation.id}` } })).isError, true);
    const tools = (await client.listTools()).tools;
    assert.ok(['search', 'fetch'].every((name) => tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint === true));
  } finally { await client.close(); await remoteClient.close(); await localServer.close(); await remoteServer.close(); await benches.close(); ledger.close(); fx.cleanup(); }
});

test('the bridge never reads cookies, storage or tokens from the browser', () => {
  for (const file of ['src/bridge.ts', 'src/bridge-web.ts']) {
    const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    for (const forbidden of [/\.cookies\s*\(/, /storageState/, /localStorage/, /sessionStorage/, /indexedDB/, /newCDPSession/, /Network\.getAllCookies/, /\.addCookies/, /document\.cookie/]) {
      assert.equal(forbidden.test(source), false, `${file} must not use ${String(forbidden)}`);
    }
  }
});
