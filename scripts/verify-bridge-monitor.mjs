// Live check of bridge discovery and monitoring on real conversations, through the daemon's local MCP endpoint (loopback, bearer token).
// Usage after `npm run build`, with the daemon running:   node scripts/verify-bridge-monitor.mjs <config.json> [--skip-handoff]
//  1. Discovery: the real Claude Code sessions of this project folder, from the Claude store.
//  2. Read-only monitoring of the most recently active real session (normally the one a person or agent is working in right now):
//     its state and pending tool are read from its transcript, and the transcript's size and time are unchanged by the watching.
//  3. A real hand-off to Claude (the official CLI, the owner's own login) in a throwaway folder under the remote workspace, with a task that
//     needs a tool: progress events must appear while Claude is still working, then completion, with the answer stored once; a second
//     message resumes the same session and is followed too.
// Nothing is typed into any conversation except the two hand-off messages of step 3, into a conversation this script creates.
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { loadConfig } from '../dist/src/config.js';
import { transcriptPath } from '../dist/src/claude-transcripts.js';

const { console, fetch, Headers, URL, setTimeout } = globalThis;
const config = loadConfig(resolve(process.argv[2] ?? ''));
const skipHandoff = process.argv.includes('--skip-handoff');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const results = [];
const check = (name, pass, detail = '') => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).replace(/\s+/g, ' ').slice(0, 260)})` : ''}`); };

const token = readFileSync(join(config.stateDir, 'mcp-local.token'), 'utf8').trim();
const client = new Client({ name: 'nas-agent-bridge-monitor', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${config.mcpHttpPort}/mcp`), {
  fetch: (target, init) => fetch(target, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${token}` } }) }));
const call = async (name, args = {}) => {
  const reply = await client.callTool({ name, arguments: args }).catch((error) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify({ error: String(error?.message ?? error) }) }] }));
  let value = null; try { value = JSON.parse(reply.content?.[0]?.text ?? 'null'); } catch { value = null; }
  return { isError: reply.isError === true, value };
};
const project = resolve(import.meta.dirname, '..');
let demo;
try {
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  check('the daemon offers the discovery, monitoring and connector tools', ['bridge_sessions', 'bridge_watch', 'bridge_monitor', 'bridge_checkin', 'bridge_report'].every((name) => names.includes(name)));
  const status = (await call('bridge_status')).value;
  check('bridge_status reports the channels and read-only monitoring', status?.monitoring?.readOnly === true && status?.connector?.enabled === true,
    `claudeCode ${status?.claudeCode?.enabled}, web chatgpt ${status?.web?.chatgpt?.enabled}, web claude ${status?.web?.claude?.enabled}`);

  // 1. Discovery of real sessions.
  const found = (await call('bridge_sessions', { workspace: project, limit: 5 })).value;
  const sessions = found?.sessions ?? [];
  check('discovery lists the real Claude Code sessions of this project', sessions.length > 0, sessions.map((s) => `${s.sessionId.slice(0, 8)} "${(s.title ?? '').slice(0, 40)}" ${Math.round(s.sizeBytes / 1024)} KB`).join('; '));

  // 2. Read-only monitoring of the most recently active real session.
  if (sessions.length > 0) {
    const live = sessions[0];
    const file = transcriptPath(project, live.sessionId);
    const before = statSync(file);
    const registered = (await call('bridge_register', { sessionId: live.sessionId, workspace: project, project: 'NAS Agent Pro' })).value;
    const watched = (await call('bridge_watch', { conversationId: registered.id })).value;
    check('a real, running session is followed from its transcript', Boolean(watched?.monitor), `state ${watched?.monitor?.state}; ${watched?.monitor?.detail ?? ''}; pending tool ${watched?.monitor?.pendingTool ?? 'none'}`);
    await sleep(3000);
    const view = (await call('bridge_monitor', { conversationId: registered.id })).value;
    const after = statSync(file);
    check('watching changed nothing in the session transcript (same size, same time, unless the session itself wrote)', after.size >= before.size && (after.size > before.size || after.mtimeMs === before.mtimeMs),
      `${before.size} -> ${after.size} bytes`);
    console.log(`LIVE  conversation ${registered.id} cursor ${view?.cursor} state ${view?.monitors?.[0]?.state}`);
  }

  // 3. A real hand-off to Claude, followed while it works.
  if (!skipHandoff && config.remote) {
    demo = join(config.remote.writeRoots[0], `bridge-monitor-${Date.now()}`);
    mkdirSync(demo, { recursive: true });
    writeFileSync(join(demo, 'inventory.txt'), 'apples: 14\npears: 9\nplums: 23\n');
    const start = (await call('bridge_monitor', {})).value?.cursor ?? 0;
    const handoff = (await call('bridge_handoff', { to: { platform: 'claude', channel: 'claude-code' }, workspace: demo,
      instruction: 'Read the file inventory.txt in this folder with your Read tool and reply with exactly one line: TOTAL=<the sum of the three numbers>.' })).value;
    check('the hand-off to Claude is queued', Boolean(handoff?.jobId), handoff?.error ?? handoff?.jobId);
    let cursor = start; const seen = []; let progressBeforeAnswer = false; let result = null; let conversationId;
    const deadline = Date.now() + 240_000;
    while (Date.now() < deadline) {
      const view = (await call('bridge_monitor', { after: cursor, waitSeconds: 5 })).value;
      for (const event of view?.events ?? []) { seen.push(event); if (event.type === 'progress') progressBeforeAnswer ||= result === null; }
      cursor = view?.cursor ?? cursor;
      conversationId ??= (view?.handoffs ?? []).find((h) => h.handoffId === handoff.handoffId)?.conversationId;
      const job = (await call('get_result', { id: handoff.jobId })).value;
      if (job?.status === 'succeeded' || job?.status === 'failed') { result = job; break; }
    }
    const answer = result?.result?.response?.text ?? '';
    check('Claude answered through the bridge', result?.status === 'succeeded' && /TOTAL=46/.test(answer), `${result?.status}: ${answer.slice(0, 80) || result?.error}`);
    await sleep(2500);
    const final = (await call('bridge_monitor', { conversationId, after: start })).value;
    const all = final?.events ?? [];
    check('progress was visible while Claude was still working (a tool call event before the answer)', progressBeforeAnswer && all.some((e) => e.type === 'progress' && /Tool call: Read/.test(e.summary)),
      all.map((e) => `${e.type}:${e.summary.slice(0, 40)}`).join(' | '));
    check('completion was detected from the transcript and the hand-off', final?.monitors?.[0]?.state === 'completed' && final?.handoffs?.some((h) => h.handoffId === handoff.handoffId && h.status === 'completed'),
      `monitor ${final?.monitors?.[0]?.state}`);
    const messages = (await call('bridge_messages', { conversationId, limit: 50 })).value?.messages ?? [];
    check('the answer is stored once, as the received message', messages.filter((m) => m.text.includes('TOTAL=46')).length === 1 && messages.find((m) => m.text.includes('TOTAL=46'))?.direction === 'received',
      messages.map((m) => `${m.direction}/${m.role}`).join(', '));

    // A second message resumes the same Claude session; the monitor keeps following the same transcript.
    const second = (await call('bridge_handoff', { to: { platform: 'claude', conversationId }, instruction: 'Which fruit had the largest number in that file? Reply with one word.' })).value;
    let again = null; const until = Date.now() + 240_000;
    while (Date.now() < until) { await sleep(3000); const job = (await call('get_result', { id: second.jobId })).value; if (job?.status === 'succeeded' || job?.status === 'failed') { again = job; break; } }
    await sleep(2500);
    const later = (await call('bridge_monitor', { conversationId, after: final?.cursor ?? 0 })).value;
    check('the resumed conversation remembered the first message and was followed again', again?.status === 'succeeded' && /plum/i.test(again?.result?.response?.text ?? '') && (later?.events ?? []).some((e) => e.type === 'message'),
      `${again?.result?.response?.text?.slice(0, 40) ?? again?.error}; ${(later?.events ?? []).length} new events; state ${later?.monitors?.[0]?.state}`);
    const listed = (await call('bridge_sessions', { workspace: demo })).value?.sessions ?? [];
    check('the new conversation is discoverable as a Claude Code session, registered and monitored', listed.length === 1 && listed[0].conversationId === conversationId && listed[0].monitored === true, `${listed.length} session(s)`);
    await call('bridge_watch', { conversationId, stop: true });
  }
} finally {
  await client.close().catch(() => undefined);
  if (demo) rmSync(demo, { recursive: true, force: true });
}
const failed = results.filter((pass) => !pass).length;
console.log(`SUMMARY pass=${results.length - failed} fail=${failed}`);
process.exit(failed ? 1 : 0);
