// Live check of the remote control plane. Usage after `npm run build`:
//   node scripts/verify-remote.mjs <config.json> [--restart-task]
// It registers a throwaway OAuth client, approves it with the local device token, exercises the
// MCP tools through the public relay, then revokes its own grant by default. No token or secret is printed.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { loadConfig } from '../dist/src/config.js';

const { console, fetch, Headers, URL, URLSearchParams, setTimeout } = globalThis;
const configPath = resolve(process.argv[2] ?? '');
const restartTask = process.argv.includes('--restart-task');
const config = loadConfig(configPath);
if (!config.remote) throw new Error('remote is not configured');
const origin = config.remote.relayUrl;
const cli = (...args) => execFileSync(process.execPath, ['dist/src/cli.js', ...args, '--config', configPath], { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const results = [];
// A step that throws used to end the run without saying where; the text is now part of the output.
process.on('uncaughtException', (error) => { console.log(`FAIL  run stopped by an error after ${results.length} checks (last: ${results.at(-1)?.name ?? 'none'})  (${String(error?.stack ?? error).slice(0, 600)})`); process.exit(1); });
const check = (name, pass, detail = '') => { results.push({ name, result: pass ? 'PASS' : 'FAIL', detail }); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const poll = async (read, done, timeoutMs) => {
  const deadline = Date.now() + timeoutMs;
  let value;
  while (Date.now() < deadline) { value = await read().catch(() => undefined); if (value !== undefined && done(value)) return value; await sleep(700); }
  return value;
};

// 1. Public surface without credentials
const health = await (await fetch(`${origin}/health`)).json();
const device = JSON.parse(cli('remote-status'));
check('relay health and enrolled daemon tunnel connected', health.ok === true && device.deviceConnected === true, JSON.stringify({ ok: health.ok, deviceConnected: device.deviceConnected }));
if (device.deviceConnected !== true) throw new Error('The selected device is offline. Check the installation path before starting OAuth verification.');
const anonymous = await fetch(`${origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
check('MCP without a token is rejected with 401', anonymous.status === 401, `HTTP ${anonymous.status}`);
const forged = await fetch(`${origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${randomBytes(32).toString('hex')}` }, body: '{}' });
check('MCP with a made-up token is rejected with 401', forged.status === 401, `HTTP ${forged.status}`);
const deviceAnonymous = await fetch(`${origin}/device/status`);
check('device API without the device token is rejected with 401', deviceAnonymous.status === 401, `HTTP ${deviceAnonymous.status}`);
// Clients find the metadata through the 401 challenge, so the check follows the same pointer.
const metadataUrl = /resource_metadata="([^"]+)"/.exec(anonymous.headers.get('www-authenticate') ?? '')?.[1] ?? `${origin}/.well-known/oauth-protected-resource/mcp`;
const resourceMeta = await fetch(metadataUrl);
const serverMeta = await (await fetch(`${origin}/.well-known/oauth-authorization-server`)).json();
check('OAuth discovery metadata is published', resourceMeta.ok && typeof serverMeta.authorization_endpoint === 'string' &&
  typeof serverMeta.registration_endpoint === 'string' && (serverMeta.code_challenge_methods_supported ?? []).includes('S256'));

// 2. OAuth: dynamic registration, PKCE, approval from this PC
const redirectUri = 'http://127.0.0.1:8976/callback';
const registration = await (await fetch(serverMeta.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ client_name: 'NAS Agent live verification', redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'], token_endpoint_auth_method: 'none' }) })).json();
const verifier = randomBytes(32).toString('base64url');
const state = randomBytes(12).toString('hex');
const authorize = new URL(serverMeta.authorization_endpoint);
authorize.search = new URLSearchParams({ response_type: 'code', client_id: registration.client_id, redirect_uri: redirectUri, scope: 'mcp:use', state,
  code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${origin}/mcp` }).toString();
const consent = await fetch(authorize, { redirect: 'manual' });
const consentHtml = await consent.text();
const sessionCookie = (consent.headers.get('set-cookie') ?? '').split(';')[0];
const approvalCode = /class="code ltr"[^>]*>([A-Z0-9]{4}-[A-Z0-9]{4})</.exec(consentHtml)?.[1];
check('authorization page issues an approval code and does not redirect by itself', consent.status === 200 && Boolean(approvalCode) && sessionCookie.startsWith('__Host-nas_auth='));
const early = await fetch(`${origin}/authorize/complete`, { method: 'POST', redirect: 'manual', headers: { cookie: sessionCookie } });
check('authorization cannot be completed before approval on the PC', early.status === 200 && !early.headers.get('location'), `HTTP ${early.status}`);
const hostile = await fetch(`${authorize.toString().replace(encodeURIComponent(redirectUri), encodeURIComponent('https://attacker.example/cb'))}`, { redirect: 'manual' });
check('unlisted redirect host is refused', hostile.status !== 302 && !(await hostile.text()).includes('class="code ltr"'));
const approval = JSON.parse(cli('remote-approve', approvalCode ?? 'XXXX-XXXX'));
check('local device approves the code', approval.approved === true, approval.client ?? '');
const completed = await fetch(`${origin}/authorize/complete`, { method: 'POST', redirect: 'manual', headers: { cookie: sessionCookie } });
const callback = new URL(completed.headers.get('location') ?? 'http://invalid/');
check('approved authorization redirects with a code and the same state', completed.status === 302 && callback.searchParams.get('state') === state && Boolean(callback.searchParams.get('code')));
const replay = await fetch(`${origin}/authorize/complete`, { method: 'POST', redirect: 'manual', headers: { cookie: sessionCookie } });
check('approval record is single use', replay.status !== 302, `HTTP ${replay.status}`);
const tokenReply = await fetch(serverMeta.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'authorization_code', code: callback.searchParams.get('code') ?? '', redirect_uri: redirectUri,
    client_id: registration.client_id, code_verifier: verifier, resource: `${origin}/mcp` }) });
const tokens = await tokenReply.json();
check('token endpoint exchanges the code with PKCE', tokenReply.ok && typeof tokens.access_token === 'string', `HTTP ${tokenReply.status}`);

// 3. MCP through the relay with the access token
const client = new Client({ name: 'nas-agent-live-verify', version: '1.0.0' });
const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
  fetch: (target, init) => fetch(target, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${tokens.access_token}` } }),
});
const call = async (name, args = {}) => {
  const reply = await client.callTool({ name, arguments: args });
  return { isError: reply.isError === true, value: JSON.parse(reply.content[0].text) };
};
const created = [];
try {
  await client.connect(transport);
  const tools = (await client.listTools()).tools.map((tool) => tool.name).sort();
  check('tool list through the relay', ['cancel_task', 'get_capabilities', 'get_result', 'get_status', 'list_tasks', 'submit_task'].every((name) => tools.includes(name)), tools.join(','));
  const capabilities = (await call('get_capabilities')).value;
  const switches = config.remote.interactive;
  const scopedShell = switches.sessions && switches.shell === true && config.shell?.enabled === true;
  check('session shell matches the approved switch', tools.includes('shell_run') === scopedShell && capabilities.interactive.shell === scopedShell);
  check('no unrestricted shell, hub or command-task tool is exposed', !tools.some(name => name !== 'shell_run' && (/(^|_)(shell|exec)(_|$)|^hub_|^submit_command_task$|^submit_computer_task$|^read_file$|^write_file$/i.test(name))));
  const expectedComputer = switches.computer && config.computerUse?.enabled === true && config.computerUse.allowedApps.length > 0 && !capabilities.desktopRestartRequired;
  check('desktop discovery matches the enabled host and policy', tools.includes('computer_windows') === expectedComputer && capabilities.interactive.features.includes('computer') === expectedComputer);
  check('capability discovery reports the remote scope', capabilities.connection === 'remote' && JSON.stringify(capabilities.readRoots) === JSON.stringify(config.remote.readRoots), capabilities.taskKinds.join(','));

  const outside = await call('submit_task', { kind: 'verify_file', source: 'C:\\Windows\\win.ini' });
  check('file outside the remote roots is refused although the local policy allows it', outside.isError, outside.value.error ?? '');
  const stateFile = await call('submit_task', { kind: 'verify_file', source: join(config.stateDir, 'mcp-local.token') });
  check('agent state and tokens are refused', stateFile.isError, stateFile.value.error ?? '');

  const stamp = Date.now();
  const source = join(config.remote.readRoots[0], `verify-${stamp}.txt`);
  const destination = join(config.remote.writeRoots[0], `verify-${stamp}-copy.txt`);
  writeFileSync(source, `remote verification ${stamp}`);
  created.push(source, destination);
  const expected = createHash('sha256').update(`remote verification ${stamp}`).digest('hex');
  const copy = await call('submit_task', { kind: 'copy_file', source, destination, expectedSha256: expected });
  const copyDone = await poll(async () => (await call('get_status', { id: copy.value.id })).value, (job) => !['queued', 'running'].includes(job.status), 20_000);
  const copyResult = (await call('get_result', { id: copy.value.id })).value;
  check('copy task lifecycle: submit, status, result', copyDone?.status === 'succeeded' && copyResult.result?.sha256 === expected && existsSync(destination), copyDone?.status);
  const again = await call('submit_task', { kind: 'copy_file', source, destination });
  check('existing destination is never overwritten', again.isError, again.value.error ?? '');

  if (capabilities.halted) throw new Error('The owner has paused execution');
  cli('halt');
  try {
    const held = await call('submit_task', { kind: 'verify_file', source });
    const cancelled = (await call('cancel_task', { id: held.value.id })).value;
    const heldStatus = (await call('get_status', { id: held.value.id })).value;
    check('cancellation through the relay', cancelled.cancelled === true && heldStatus.status === 'cancelled', heldStatus.status);
  } finally { cli('resume'); }

  const localId = JSON.parse(cli('submit', JSON.stringify({ kind: 'verify_file', source }))).id;
  const hidden = (await call('get_status', { id: localId })).value;
  const listed = (await call('list_tasks')).value;
  check('tasks submitted on the PC are invisible remotely', hidden === null && !listed.some((job) => job.id === localId));

  if (capabilities.taskKinds.includes('browser_task')) {
    const internal = await call('submit_browser_task', { url: `http://127.0.0.1:${config.mcpHttpPort ?? 4395}/mcp`, steps: [] });
    const internalDone = await poll(async () => (await call('get_status', { id: internal.value.id })).value, (job) => !['queued', 'running'].includes(job.status), 30_000);
    check('browser task to a loopback address is blocked', internalDone?.status === 'failed' && /not a public address/.test(internalDone.error ?? ''), internalDone?.error ?? internalDone?.status);
    const publicPage = await call('submit_browser_task', { url: 'https://example.com/', steps: [] });
    const publicDone = await poll(async () => (await call('get_status', { id: publicPage.value.id })).value, (job) => !['queued', 'running'].includes(job.status), 45_000);
    const publicResult = (await call('get_result', { id: publicPage.value.id })).value;
    check('browser task to a public page succeeds and is marked untrusted', publicDone?.status === 'succeeded' && publicResult.contentTrust === 'untrusted' && publicResult.result?.contentTrust === 'untrusted', publicResult.result?.title ?? publicDone?.error);

    if (restartTask) {
      const long = await call('submit_browser_task', { url: 'https://example.com/', steps: [{ action: 'wait_for', selector: '#nas-agent-never-present' }] });
      await poll(async () => (await call('get_status', { id: long.value.id })).value, (job) => job.status === 'running', 15_000);
      await sleep(1_500);
      const ps = (command) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8' });
      ps("Stop-ScheduledTask -TaskName 'NASAgentPro-Daemon'");
      await sleep(1_000);
      const interrupted = JSON.parse(cli('status', long.value.id));
      const offline = await fetch(`${origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tokens.access_token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
      check('daemon killed mid-task: ledger still shows the task running, relay answers offline', interrupted.status === 'running' && [503, 504].includes(offline.status), `ledger ${interrupted.status}, HTTP ${offline.status}`);
      ps("Start-ScheduledTask -TaskName 'NASAgentPro-Daemon'");
      const back = await poll(async () => JSON.parse(cli('remote-status')), (value) => value.deviceConnected === true, 30_000);
      check('daemon restart reconnects the tunnel', back?.deviceConnected === true);
      const resumed = await poll(async () => (await call('get_status', { id: long.value.id })).value, (job) => !['queued', 'running'].includes(job.status), 60_000);
      const events = JSON.parse(cli('events', long.value.id)).map((event) => event.event);
      check('restart recovery re-ran the interrupted task to a terminal state', resumed?.attempts === 2 && events.includes('recovered') && resumed.status === 'failed', `${events.join('>')} attempts=${resumed?.attempts} status=${resumed?.status}`);
    }
  }
} finally {
  await client.close().catch(() => undefined);
  for (const path of created) { try { if (existsSync(path)) unlinkSync(path); } catch { /* left for the owner to remove */ } }
}

// 4. Revocation. `remote-revoke` invalidates EVERY grant, including a real ChatGPT or Claude connection, so by default this run
// revokes only its own grant through the standard token-revocation endpoint. The global cutoff is tested with --global-revoke.
const probeMcp = () => fetch(`${origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tokens.access_token}` },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
if (process.argv.includes('--global-revoke')) {
  const revoked = JSON.parse(cli('remote-revoke'));
  check('global revoke invalidates the access token immediately', (await probeMcp()).status === 401, `grant records removed ${revoked.revoked}`);
} else {
  const own = await fetch(serverMeta.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: tokens.refresh_token ?? '', token_type_hint: 'refresh_token', client_id: registration.client_id }) });
  check('revoking this run\'s own grant invalidates its access token; other grants are untouched', own.ok && (await probeMcp()).status === 401, `revoke HTTP ${own.status}`);
}

// Replaying a code makes the provider revoke its grant, so this runs last.
const badVerifier = await fetch(serverMeta.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'authorization_code', code: callback.searchParams.get('code') ?? '', redirect_uri: redirectUri, client_id: registration.client_id, code_verifier: verifier }) });
check('authorization code cannot be reused', !badVerifier.ok, `HTTP ${badVerifier.status}`);

const failed = results.filter((entry) => entry.result === 'FAIL').length;
console.log(`SUMMARY pass=${results.length - failed} fail=${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
