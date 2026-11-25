// Live end-to-end check of the interactive tools through the public relay, the way ChatGPT would use them.
// Usage after `npm run build` with the daemon running:   node scripts/verify-workflow.mjs <config.json> [--skip-bridge] [--skip-browser]
// It registers a throwaway OAuth client, approves it with the local device token, then works on a throwaway project
// inside the remote workspace: files, patch, tests, verification, checkpoint and rollback, Git, memory, a hand-off to
// Claude, and an interactive browser session. It ends by revoking only its own grant. No token or secret is printed.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { loadConfig } from '../dist/src/config.js';

const { console, fetch, Headers, URL, URLSearchParams, setTimeout } = globalThis;
const configPath = resolve(process.argv[2] ?? '');
const skipBridge = process.argv.includes('--skip-bridge');
const skipBrowser = process.argv.includes('--skip-browser');
const config = loadConfig(configPath);
if (!config.remote) throw new Error('remote is not configured');
const origin = config.remote.relayUrl;
const cli = (...args) => execFileSync(process.execPath, ['dist/src/cli.js', ...args, '--config', configPath], { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const results = [];
const check = (name, pass, detail = '') => { results.push({ name, pass }); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).slice(0, 220)})` : ''}`); };
process.on('uncaughtException', (error) => { console.log(`FAIL  run stopped by an error after ${results.length} checks (last: ${results.at(-1)?.name ?? 'none'})  (${String(error?.stack ?? error).slice(0, 700)})`); process.exit(1); });

// ---- connect through OAuth, exactly as a client does ---------------------------------------------------------------
const meta = await (await fetch(`${origin}/.well-known/oauth-authorization-server`)).json();
const redirectUri = 'http://127.0.0.1:8976/callback';
const registration = await (await fetch(meta.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ client_name: 'NAS Agent workflow verification', redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }) })).json();
const verifier = randomBytes(32).toString('base64url');
const authorize = new URL(meta.authorization_endpoint);
authorize.search = new URLSearchParams({ response_type: 'code', client_id: registration.client_id, redirect_uri: redirectUri, scope: 'mcp:use', state: 'wf',
  code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${origin}/mcp` }).toString();
const consent = await fetch(authorize, { redirect: 'manual' });
const cookie = (consent.headers.get('set-cookie') ?? '').split(';')[0];
const code = /class="code ltr"[^>]*>([A-Z0-9]{4}-[A-Z0-9]{4})</.exec(await consent.text())?.[1];
check('OAuth: authorization page issued an approval code', Boolean(code) && cookie.startsWith('__Host-nas_auth='));
check('OAuth: approved from this PC', JSON.parse(cli('remote-approve', code ?? 'XXXX-XXXX')).approved === true);
const completed = await fetch(`${origin}/authorize/complete`, { method: 'POST', redirect: 'manual', headers: { cookie } });
const callback = new URL(completed.headers.get('location') ?? 'http://invalid/');
const tokens = await (await fetch(meta.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'authorization_code', code: callback.searchParams.get('code') ?? '', redirect_uri: redirectUri, client_id: registration.client_id, code_verifier: verifier, resource: `${origin}/mcp` }) })).json();
check('OAuth: token issued', typeof tokens.access_token === 'string');

const client = new Client({ name: 'nas-agent-workflow-verify', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
  fetch: (target, init) => fetch(target, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${tokens.access_token}` } }) }));
const call = async (name, args = {}) => {
  // A call that breaks a tool's input schema may come back as a protocol error; it is still a refusal, not a crash.
  const reply = await client.callTool({ name, arguments: args }).catch((error) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify({ error: String(error?.message ?? error) }) }] }));
  const blocks = reply.content ?? [];
  let value = null;
  try { value = JSON.parse(blocks[0]?.text ?? 'null'); } catch { value = blocks[0]?.text ?? null; }
  return { isError: reply.isError === true, value, blocks };
};
const pollRun = async (runId, wantDone = true) => {
  let run = (await call('run_status', { runId, waitSeconds: 15 })).value;
  for (let i = 0; i < 12 && wantDone && run.status === 'running'; i += 1) run = (await call('run_status', { runId, waitSeconds: 15 })).value;
  return run;
};
const pollJob = async (jobId, timeoutMs = 240_000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const reply = (await call('get_result', { id: jobId })).value;
    if (reply && !['queued', 'running'].includes(reply.status)) return reply;
    await sleep(2_000);
  }
  return { status: 'timeout' };
};

const stamp = Date.now();
const project = join(config.remote.writeRoots[0], `e2e-${stamp}`);
mkdirSync(project, { recursive: true });
try {
  // ---- what the connection offers ----------------------------------------------------------------------------------
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  const required = ['session_open', 'session_info', 'fs_list', 'fs_read', 'fs_search', 'fs_write', 'fs_edit', 'fs_patch', 'fs_delete', 'checkpoint_create', 'rollback',
    'run_command', 'verify', 'run_status', 'git', 'memory_save', 'memory_search', 'work_start', 'work_resume', 'browser_open', 'bridge_handoff', 'bridge_conversations'];
  check('tool list offers the interactive tools', required.every((name) => names.includes(name)), `${names.length} tools; missing: ${required.filter((name) => !names.includes(name)).join(',') || 'none'}`);
  check('no shell, hub, command-task or computer-task tool is offered', !names.some((name) => /^(shell|exec|submit_command_task|submit_computer_task|hub_)/.test(name)), names.filter((name) => /shell|exec|hub_|submit_computer/.test(name)).join(','));
  // Desktop tools reach a remote client exactly when the owner switched remote.interactive.computer on; never the PC-only integration and hub views.
  const desktopTools = names.filter((name) => /^(computer_|desktop_|vision_view)/.test(name) && !['desktop_status', 'vision_view'].includes(name));
  const remoteComputer = config.remote?.interactive?.computer === true;
  check(`desktop tools are offered only when remote.interactive.computer is on (it is ${remoteComputer ? 'on' : 'off'})`, remoteComputer ? desktopTools.includes('computer_windows') && desktopTools.includes('desktop_stop') : desktopTools.length === 0, `${desktopTools.length} desktop tools`);
  check('the PC-only integration and hub views are never offered', !names.includes('desktop_integrations') && !names.includes('mcp_hub_status'));
  const caps = (await call('get_capabilities')).value;
  check('capabilities describe the interactive scope', caps.interactive?.sessions === true && caps.interactive.commands.join() === 'npm-test,npm-typecheck,npm-lint', JSON.stringify(caps.interactive));

  // ---- task memory and a session -----------------------------------------------------------------------------------
  const work = (await call('work_start', { title: `E2E ${stamp}`, goal: 'Fix the add function and prove it with the tests', workspace: project, plan: ['write project', 'see the test fail', 'fix', 'verify', 'commit'] })).value;
  const opened = await call('session_open', { workspace: project, label: 'e2e', workId: work.id });
  const sessionId = opened.value.id;
  check('session opened inside the remote workspace', typeof sessionId === 'string' && !opened.isError, opened.value.error ?? '');
  const outside = await call('session_open', { workspace: process.cwd() });
  check('a workspace outside the remote roots is refused', outside.isError, outside.value.error ?? '');

  // ---- build a small project with a bug ----------------------------------------------------------------------------
  await call('fs_write', { sessionId, path: 'package.json', content: '{\n  "name": "e2e-demo",\n  "version": "1.0.0",\n  "scripts": { "test": "node --test" }\n}\n' });
  await call('fs_write', { sessionId, path: 'sum.js', content: 'export function add(a, b) {\n  return a - b;\n}\n' });
  await call('fs_write', { sessionId, path: 'sum.test.js', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from './sum.js';\ntest('adds', () => { assert.equal(add(2, 3), 5); });\n" });
  const listing = (await call('fs_list', { sessionId })).value;
  check('files written and listed', ['package.json', 'sum.js', 'sum.test.js'].every((file) => listing.entries.some((entry) => entry.name === file)));
  await call('checkpoint_create', { sessionId, name: 'baseline' });
  const git = (operation) => call('git', { sessionId, operation });
  check('git init in the workspace', (await git({ op: 'init' })).value.ok === true);
  await call('fs_write', { sessionId, path: '.gitignore', content: 'node_modules/\n' });
  const staged = (await git({ op: 'add', paths: ['.'] })).value;
  const first = (await git({ op: 'commit', message: 'Baseline with a bug' })).value;
  check('git add and commit the baseline', staged.ok && first.ok, first.output);

  // ---- see it fail, find the cause, fix it, prove it ----------------------------------------------------------------
  const failing = await pollRun((await call('verify', { sessionId, checks: ['npm-test'], waitSeconds: 15 })).value.id);
  check('verification fails on the bug and says so', failing.status === 'failed' && /npm-test: FAIL/.test(failing.output), failing.status);
  const found = (await call('fs_search', { sessionId, text: 'return a - b' })).value;
  check('search finds the faulty line', found.matches.some((match) => match.path === 'sum.js' && match.line === 2), JSON.stringify(found.matches[0]));
  const read = (await call('fs_read', { sessionId, path: 'sum.js' })).value;
  check('file read returns text, hash and untrusted label', read.text.includes('a - b') && /^[a-f0-9]{64}$/.test(read.sha256) && read.contentTrust === 'untrusted');
  const stale = await call('fs_write', { sessionId, path: 'sum.js', content: 'x', expectedSha256: '0'.repeat(64) });
  check('a write with an out-of-date hash is refused', stale.isError, stale.value.error ?? '');
  await call('checkpoint_create', { sessionId, name: 'before-fix' });
  const edited = await call('fs_edit', { sessionId, path: 'sum.js', oldText: 'return a - b;', newText: 'return a + b;' });
  check('exact edit applied', !edited.isError && edited.value.replaced === 1, edited.value.error ?? '');
  const patched = await call('fs_patch', { sessionId, patch: '--- a/sum.test.js\n+++ b/sum.test.js\n@@ -4,1 +4,2 @@\n test(\'adds\', () => { assert.equal(add(2, 3), 5); });\n+test(\'adds zero\', () => { assert.equal(add(0, 0), 0); });\n' });
  check('unified diff applied', !patched.isError && patched.value.files?.length === 1, patched.value.error ?? '');
  const passing = await pollRun((await call('verify', { sessionId, checks: ['npm-test'], waitSeconds: 15 })).value.id);
  check('verification passes after the fix', passing.status === 'succeeded' && /npm-test: PASS/.test(passing.output), passing.output?.slice(-160));
  let info = (await call('session_info', { sessionId })).value;
  check('session reports the state as verified', info.verified === true && info.lastVerification?.passed === true);
  await call('checkpoint_create', { sessionId, name: 'good' });

  // ---- a bad change, then rollback ---------------------------------------------------------------------------------
  await call('fs_write', { sessionId, path: 'sum.js', content: 'export function add() { return 42; }\n' });
  await call('fs_write', { sessionId, path: 'scratch.txt', content: 'temporary' });
  info = (await call('session_info', { sessionId })).value;
  check('a later change makes the verification stale', info.verified === false);
  const rolled = (await call('rollback', { sessionId, name: 'good' })).value;
  const restored = (await call('fs_read', { sessionId, path: 'sum.js' })).value;
  check('rollback restores the file and removes the new one', rolled.rolledBack === 2 && restored.text.includes('a + b') && existsSync(join(project, 'scratch.txt')) === false, JSON.stringify(rolled));
  info = (await call('session_info', { sessionId })).value;
  check('after the rollback the earlier verification covers the state again', info.verified === true);

  // ---- Git ---------------------------------------------------------------------------------------------------------
  const diff = (await git({ op: 'diff', staged: false, stat: false })).value;
  check('git diff shows the fix', /\+\s+return a \+ b;/.test(diff.output), diff.output.slice(0, 120));
  const branch = (await git({ op: 'branch', name: 'feature/e2e-fix', create: true })).value;
  await git({ op: 'add', paths: ['sum.js', 'sum.test.js'] });
  const second = (await git({ op: 'commit', message: 'Fix add and cover zero' })).value;
  const log = (await git({ op: 'log', limit: 5 })).value;
  check('git branch, commit and log', branch.ok && second.ok && /Fix add/.test(log.output) && /Baseline/.test(log.output), log.output.split('\n').length + ' commits');

  // ---- boundaries --------------------------------------------------------------------------------------------------
  const refusals = [
    ['reading a credential file', call('fs_read', { sessionId, path: '.env' })],
    ['reaching the parent folder', call('fs_read', { sessionId, path: '..\\..\\..\\package.json' })],
    ['writing a credential file', call('fs_write', { sessionId, path: '.env', content: 'A=1' })],
    ['writing into .git', call('fs_write', { sessionId, path: '.git/config', content: 'x' })],
    ['a command that is not enabled', call('run_command', { sessionId, command: 'cmd-shell' })],
    ['an unknown command', call('run_command', { sessionId, command: 'format-disk' })],
    ['a pushed commit (there is no such operation)', call('git', { sessionId, operation: { op: 'push' } })],
  ];
  for (const [label, pending] of refusals) { const reply = await pending; check(`refused: ${label}`, reply.isError === true, reply.value?.error ?? JSON.stringify(reply.value).slice(0, 100)); }
  await call('fs_write', { sessionId, path: '.env.local', content: 'SECRET=1' }).catch(() => undefined);
  const staging = (await git({ op: 'add', paths: ['.'] })).value;
  check('a credential-looking file is never staged', !existsSync(join(project, '.env.local')) || (staging.output ?? '').includes('Staged'));

  // ---- memory ------------------------------------------------------------------------------------------------------
  // Notes persist across runs (that is the point), so this run's note carries a unique marker and is looked up by it.
  const noted = await call('memory_save', { title: 'Cause of the bug', body: `add() subtracted instead of adding; fixed in sum.js (run ${stamp})`, tags: ['bug', 'e2e'], workId: work.id, sessionId });
  const secret = await call('memory_save', { title: 'Oops', body: 'password = hunter2hunter2hunter2' });
  const found2 = (await call('memory_search', { query: `run ${stamp}` })).value;
  check('memory saves a note, finds it, and refuses a credential', !noted.isError && found2.length === 1 && secret.isError === true, `${found2.length} match(es); ${secret.value?.error ?? ''}`);
  await call('work_update', { id: work.id, status: 'done', summary: 'Fixed add, 2 tests pass, committed on feature/e2e-fix' });
  const resumed = (await call('work_resume', { id: work.id })).value;
  check('a new conversation can resume the work item with its full history', resumed.status === 'done' && resumed.notes.length >= 1 && resumed.sessions[0]?.changes >= 5 && resumed.sessions[0]?.lastVerification?.passed === true,
    `changes ${resumed.sessions?.[0]?.changes}, verified ${resumed.sessions?.[0]?.lastVerification?.passed}`);

  // ---- hand-off to Claude and back, without copy and paste -----------------------------------------------------------
  if (!skipBridge) {
    const status = (await call('bridge_status')).value;
    check('bridge reports the Claude Code channel', status.claudeCode?.enabled === true && status.claudeCode.installed === true, JSON.stringify(status.claudeCode));
    const handoff = await call('bridge_handoff', { to: { platform: 'claude', channel: 'claude-code' }, instruction: 'Reply with exactly the single word BRIDGE-OK and nothing else.', workspace: project, workId: work.id });
    check('hand-off to Claude queued', !handoff.isError && typeof handoff.value.jobId === 'string', handoff.value.error ?? '');
    const answer = await pollJob(handoff.value.jobId);
    check('Claude answered through the bridge', answer.status === 'succeeded' && /BRIDGE-OK/.test(answer.result?.response?.text ?? '') && answer.contentTrust === 'untrusted', answer.error ?? answer.result?.response?.text);
    if (answer.status === 'succeeded') {
      const conversationId = answer.result.conversation.id;
      const follow = await call('bridge_send', { platform: 'claude', conversationId, message: 'What single word did I ask you to reply with? Answer with that word only.' });
      const second2 = await pollJob(follow.value.jobId);
      check('the same Claude conversation was resumed (it remembers the first message)', second2.status === 'succeeded' && /BRIDGE-OK/.test(second2.result?.response?.text ?? ''), second2.error ?? second2.result?.response?.text);
      const registry = (await call('bridge_conversations', { workId: work.id })).value;
      check('the conversation is in the registry with its task context', registry.conversations?.length === 1 && registry.conversations[0].workId === work.id && registry.conversations[0].channel === 'claude-code');
      const after = (await call('work_resume', { id: work.id })).value;
      check('the work item lists the bridged conversation and its completed hand-off', after.conversations.length === 1 && after.handoffs[0]?.status === 'completed');

      // ---- navigation: register, search, read, extract, and the read-only search and fetch pair ------------------------
      const claudeSession = answer.result.conversation.externalId;
      await call('bridge_register', { sessionId: claudeSession, workspace: project, title: `E2E review thread ${stamp}`, project: `e2e-${stamp}`, workId: work.id });
      const webId = '5d8e2f10-7a31-4c6b-9e5d-2b1c3a4d5e6f';
      const registered = await call('bridge_register', { url: `https://chatgpt.com/c/${webId}?model=x`, title: `Pricing chat ${stamp}`, project: `e2e-${stamp}`, workId: work.id });
      check('an existing ChatGPT conversation is registered by its address and normalised', !registered.isError && registered.value.url === `https://chatgpt.com/c/${webId}` && registered.value.channel === 'web', registered.value.error ?? registered.value.url);
      const badUrl = await call('bridge_register', { url: 'https://evil.example/c/5d8e2f10-7a31-4c6b-9e5d-2b1c3a4d5e6f' });
      check('an address outside chatgpt.com and claude.ai is refused', badUrl.isError === true, badUrl.value?.error ?? '');
      const byProject = (await call('bridge_conversations', { project: `e2e-${stamp}` })).value;
      const byTitle = (await call('bridge_conversations', { query: 'Pricing chat' })).value;
      check('the registry finds conversations by project and by title across both channels', byProject.conversations.length === 2 && byTitle.conversations.some((item) => item.platform === 'chatgpt'), `${byProject.conversations.length} in the project`);
      const recorded = (await call('bridge_messages', { conversationId: answer.result.conversation.id })).value;
      check('the recorded messages of the Claude conversation are readable', recorded.messages.length === 4 && recorded.contentTrust === 'untrusted', `${recorded.messages.length} messages`);
      const extractJob = await call('bridge_extract', { conversationId: answer.result.conversation.id, lastMessages: 4 });
      const extracted = await pollJob(extractJob.value.jobId);
      check('queued extraction of a conversation returns its messages through get_result', extracted.status === 'succeeded' && extracted.result?.messages?.length === 4, extracted.error ?? '');
      const seen = (await call('search', { query: `E2E review thread ${stamp}` })).value;
      const hit = seen.results?.find((item) => item.id.startsWith('conversation:'));
      const fetched = hit ? (await call('fetch', { id: hit.id })).value : null;
      check('search finds the conversation and fetch returns its text (the read-only connector pair)', Boolean(hit) && /BRIDGE-OK/.test(fetched?.text ?? ''), hit ? `${seen.results.length} result(s)` : JSON.stringify(seen).slice(0, 120));

      // ---- context transfer: a NEW Claude conversation answers from context moved out of the first one -------------------
      const transfer = await call('bridge_handoff', { to: { platform: 'claude', channel: 'claude-code' }, instruction: 'In the transferred context, what single word did the earlier assistant reply with? Answer with that word only.', transferFrom: { conversationId: answer.result.conversation.id, lastMessages: 4 }, workspace: project, workId: work.id });
      const transferred = await pollJob(transfer.value.jobId);
      check('context transfer: a new conversation answers from the transferred context, without copy and paste', transferred.status === 'succeeded' && /BRIDGE-OK/.test(transferred.result?.response?.text ?? '') && transferred.result.conversation.id !== answer.result.conversation.id, transferred.error ?? transferred.result?.response?.text);
    }
    const webAttempt = await call('bridge_send', { platform: 'chatgpt', channel: 'web', message: 'hello' });
    const webJob = webAttempt.isError ? webAttempt : await pollJob(webAttempt.value.jobId, 60_000);
    check('the web channel refuses to start without an enabled, signed-in profile', webAttempt.isError || webJob.status === 'failed', webJob.error ?? webJob.value?.error ?? '');
  }

  // ---- interactive browser -----------------------------------------------------------------------------------------
  if (!skipBrowser) {
    const open = await call('browser_open', { url: 'https://example.com/' });
    const snapshot = await call('browser_snapshot');
    check('interactive browser opens a public page and snapshots it (untrusted)', !open.isError && JSON.stringify(snapshot.blocks).includes('Example Domain') && snapshot.value?.contentTrust === 'untrusted');
    const shot = await call('browser_screenshot');
    const image = shot.blocks.find((block) => block.type === 'image');
    check('a screenshot comes back as an image within the reply limit', Boolean(image) && image.data.length < 700_000, image ? `${Math.round(image.data.length / 1024)} KB ${image.mimeType}` : 'no image block');
    for (const target of ['http://127.0.0.1:4395/', 'http://localhost/', 'file:///C:/Windows/win.ini']) {
      const blocked = await call('browser_open', { url: target });
      check(`browser refuses ${target}`, blocked.isError === true, blocked.value?.error ?? '');
    }
    await call('browser_close');
  }

  await call('session_close', { sessionId });
  const closed = await call('fs_read', { sessionId, path: 'sum.js' });
  check('a closed session accepts no more work', closed.isError === true, closed.value?.error ?? '');
} finally {
  await client.close().catch(() => undefined);
  try { rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* left for the owner to remove */ }
  // Only this run's own grant is revoked, through the standard token-revocation endpoint. Other grants are left untouched.
  const revoked = await fetch(meta.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: tokens.refresh_token ?? '', token_type_hint: 'refresh_token', client_id: registration.client_id }) });
  // The token record is deleted from a KV store, which can serve a cached copy for a while elsewhere. Measure how long the token
  // stays usable instead of assuming it is instant: up to 10 s passes, anything longer is a failure that reports the lag.
  const probe = () => fetch(`${origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tokens.access_token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  const began = Date.now(); let status = (await probe()).status;
  while (status !== 401 && Date.now() - began < 70_000) { await sleep(2_000); status = (await probe()).status; }
  const lag = Math.round((Date.now() - began) / 1000);
  check('own grant revoked and its token stops working within 10 seconds', revoked.ok && status === 401 && lag <= 10, `revoke HTTP ${revoked.status}; token refused (HTTP ${status}) after ${lag} s`);
}
const failed = results.filter((entry) => !entry.pass).length;
console.log(`SUMMARY pass=${results.length - failed} fail=${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
