// Runtime test of the patched Worker inside workerd (the real Workers runtime), through `wrangler dev --local`.
// Usage:  node relay/proposed/e2e-runtime.mjs <origin> <device-token-hex> [runs]
// The origin must be the one the Worker was built with (PUBLIC_ORIGIN). A stand-in for the PC's daemon connects to /device over
// WebSocket and answers forwarded MCP requests. Nothing here talks to the live relay. No secret is printed.
import { createHash, randomBytes } from 'node:crypto';
import process from 'node:process';

const { console, fetch, URL, URLSearchParams, WebSocket, setTimeout } = globalThis;
const origin = process.argv[2];
const deviceToken = process.argv[3];
const runs = Number(process.argv[4] ?? 10);
if (!origin || !/^[a-f0-9]{64}$/.test(deviceToken ?? '')) throw new Error('usage: e2e-runtime.mjs <origin> <64-hex device token> [runs]');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const results = [];
const check = (name, pass, detail = '') => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).slice(0, 200)})` : ''}`); };
const form = (body) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });

// ---- the PC's side: one outbound WebSocket, answers every forwarded request with an empty tool list ------------------------------------
const wsUrl = origin.replace(/^http/, 'ws') + '/device';
const socket = new WebSocket(wsUrl, ['nas-agent.v1', `token.${deviceToken}`]);
await new Promise((done, fail) => { socket.addEventListener('open', done); socket.addEventListener('error', () => fail(new Error('device WebSocket did not open'))); });
socket.addEventListener('message', (event) => {
  if (event.data === 'ping') { socket.send('pong'); return; }
  const message = JSON.parse(event.data);
  if (message.type === 'rpc') socket.send(JSON.stringify({ type: 'rpc_result', id: message.id, status: 200, contentType: 'application/json',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [] } }) }));
});
const device = (path, body) => fetch(`${origin}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${deviceToken}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const toolsList = (token) => fetch(`${origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });

// Persistence across a Worker restart: `--save <file>` stores a fresh access token, `--check <file>` (after restarting `wrangler dev`) uses it.
const mode = process.argv[5];
const modeFile = process.argv[6];
if (mode === '--check') {
  const { readFileSync } = await import('node:fs');
  const status = (await toolsList(readFileSync(modeFile, 'utf8').trim())).status;
  // 200 or 503 (the stand-in device answers, or is offline) both mean the token was found; 401 means the store lost it.
  check('a token issued before the restart is still recognised afterwards', status === 200 || status === 503, `HTTP ${status}`);
  socket.close();
  process.exit(status === 401 ? 1 : 0);
}

const meta = await (await fetch(`${origin}/.well-known/oauth-authorization-server`)).json();
check('discovery metadata points at this origin', meta.token_endpoint === `${origin}/token`, meta.token_endpoint);

/** One complete authorization, exactly as ChatGPT does it. Returns the tokens and the ids needed to revoke. */
async function authorizeOnce(label) {
  const redirectUri = 'http://127.0.0.1:8976/callback';
  const registration = await (await fetch(meta.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: `runtime test ${label}`, redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }) })).json();
  const verifier = randomBytes(32).toString('base64url');
  const authorize = new URL(meta.authorization_endpoint);
  authorize.search = new URLSearchParams({ response_type: 'code', client_id: registration.client_id, redirect_uri: redirectUri, scope: 'mcp:use', state: 's',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${origin}/mcp` }).toString();
  const consent = await fetch(authorize, { redirect: 'manual' });
  const cookie = (consent.headers.get('set-cookie') ?? '').split(';')[0];
  const code = /class="code ltr"[^>]*>([A-Z0-9]{4}-[A-Z0-9]{4})</.exec(await consent.text())?.[1];
  if (!code) throw new Error('no approval code on the authorization page');
  const approval = await (await device('/device/approve', { code })).json();
  const completed = await fetch(`${origin}/authorize/complete`, { method: 'POST', redirect: 'manual', headers: { cookie } });
  const authCode = new URL(completed.headers.get('location') ?? 'http://invalid/').searchParams.get('code');
  const tokenReply = await fetch(meta.token_endpoint, form({ grant_type: 'authorization_code', code: authCode ?? '', redirect_uri: redirectUri, client_id: registration.client_id, code_verifier: verifier, resource: `${origin}/mcp` }));
  const tokens = await tokenReply.json();
  return { approval, tokens, tokenStatus: tokenReply.status, clientId: registration.client_id, authCode, redirectUri, verifier };
}

if (mode === '--save') {
  const { writeFileSync } = await import('node:fs');
  const saved = await authorizeOnce('persist');
  writeFileSync(modeFile, saved.tokens.access_token);
  check('a token was issued and saved for the restart check', saved.tokenStatus === 200 && (await toolsList(saved.tokens.access_token)).status === 200);
  socket.close();
  process.exit(0);
}

// The store may already hold grants from earlier runs, so every count below is relative to this baseline.
const baseline = (await (await device('/device/status')).json()).grants;

// ---- 1. the flow, repeated, with the first call made with no delay at all ------------------------------------------------------------
let firstCallFailures = 0; let latencies = [];
for (let i = 0; i < runs; i += 1) {
  const run = await authorizeOnce(`flow ${i}`);
  const began = Date.now();
  const first = await toolsList(run.tokens.access_token);
  latencies.push(Date.now() - began);
  if (!(run.approval.approved && run.tokenStatus === 200 && first.status === 200)) { firstCallFailures += 1; console.log(`  run ${i}: approval=${run.approval.approved} token=${run.tokenStatus} mcp=${first.status}`); }
}
check(`${runs} full OAuth flows; the first /mcp call with no delay succeeded every time`, firstCallFailures === 0, `${firstCallFailures} failures; /mcp p50 ${latencies.sort((a, b) => a - b)[Math.floor(latencies.length / 2)]} ms`);

// ---- 2. refresh, replay, own revoke, global revoke -----------------------------------------------------------------------------------
const grant = await authorizeOnce('properties');
const burst = await Promise.all(Array.from({ length: 20 }, () => toolsList(grant.tokens.access_token)));
check('20 parallel /mcp calls with one token all succeed', burst.every((reply) => reply.status === 200), burst.map((reply) => reply.status).join(','));
const refreshed = await (await fetch(meta.token_endpoint, form({ grant_type: 'refresh_token', refresh_token: grant.tokens.refresh_token, client_id: grant.clientId, resource: `${origin}/mcp` }))).json();
check('refresh token rotation works and the new access token is accepted at once', typeof refreshed.access_token === 'string' && (await toolsList(refreshed.access_token)).status === 200);
const status = await (await device('/device/status')).json();
check('the grant count is exact immediately after creation (no listing lag)', status.grants === baseline + runs + 1, `grants ${status.grants}, expected ${baseline + runs + 1} (baseline ${baseline})`);
const replay = await fetch(meta.token_endpoint, form({ grant_type: 'authorization_code', code: grant.authCode ?? '', redirect_uri: grant.redirectUri, client_id: grant.clientId, code_verifier: grant.verifier, resource: `${origin}/mcp` }));
check('replaying a used authorization code is refused', replay.status === 400, `HTTP ${replay.status}`);
await sleep(300);
check('and the library revokes that grant, so its tokens stop at once', (await toolsList(refreshed.access_token)).status === 401);

const own = await authorizeOnce('own revoke');
const ownRevoke = await fetch(meta.token_endpoint, form({ token: own.tokens.refresh_token, token_type_hint: 'refresh_token', client_id: own.clientId }));
check('revoking one grant through the token endpoint invalidates its access token with no delay', ownRevoke.ok && (await toolsList(own.tokens.access_token)).status === 401, `revoke HTTP ${ownRevoke.status}`);

const survivor = await authorizeOnce('survivor');
const before = (await (await device('/device/status')).json()).grants;
const revoked = await (await device('/device/revoke', {})).json();
const after = (await (await device('/device/status')).json()).grants;
check('global revoke removes every grant record in one call (exact count, no lag)', revoked.revoked === before && after === 0, `before ${before}, revoked ${revoked.revoked}, after ${after}`);
check('and every earlier token is refused at once', (await toolsList(survivor.tokens.access_token)).status === 401);

// ---- 3. what the device sees when it is gone ----------------------------------------------------------------------------------------
socket.close();
await sleep(500);
const fresh = await authorizeOnce('offline');
const offline = await toolsList(fresh.tokens.access_token);
check('with the PC offline a valid token gets 503, not a token error', offline.status === 503, `HTTP ${offline.status}`);

const failed = results.filter((pass) => !pass).length;
console.log(`SUMMARY pass=${results.length - failed} fail=${failed}`);
process.exit(failed === 0 ? 0 : 1);
