// Key-pair enrollment and signed requests (nas-agent.v2) against the relay Worker inside workerd. Nothing here talks to the live relay.
// Usage: node relay/test/e2e-keypair.mjs <origin> <admin-token> <enroll-per-ip-hour>
// The Worker must run with --var PUBLIC_ORIGIN:<origin> --var ADMIN_TOKEN_SHA256:<sha256 of admin token> --var ENROLL_PER_IP_HOUR:<n>.
// The devices here use the daemon's own identity code (dist/src/device-identity.js), so this also proves the daemon and the relay
// build the same signed texts. Every key is made for this run and thrown away with it.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import process from 'node:process';

const { console, fetch, URL, URLSearchParams, WebSocket, setTimeout } = globalThis;
const [origin, adminToken, perHourText] = process.argv.slice(2);
const perHour = Number(perHourText);
if (!origin || !adminToken || !Number.isInteger(perHour)) throw new Error('usage: e2e-keypair.mjs <origin> <admin token> <enroll per ip per hour>');
const identityModule = resolve(import.meta.dirname, '..', '..', 'dist', 'src', 'device-identity.js');
if (!existsSync(identityModule)) throw new Error('dist/src/device-identity.js is missing: run "npm run build" in the repository root first');
const dist = (name) => import(pathToFileURL(resolve(import.meta.dirname, '..', '..', 'dist', 'src', name)).href);
const { loadOrCreateIdentity, prepareRotation, commitRotation, enrollText, signRequest, signedHeaders, signedProtocols } = await dist('device-identity.js');
const { enrollWithKey, signedCall, probeDevice } = await dist('enroll.js');
const { startRelayClient } = await dist('relay-client.js');
const { Ledger } = await dist('ledger.js');
const { ExecutionPolicy } = await dist('policy.js');

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const results = [];
const check = (name, pass, detail = '') => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).slice(0, 200)})` : ''}`); };
const form = (body) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
const post = (path, body, headers = {}) => fetch(`${origin}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

// A stand-in for DPAPI, so the test runs anywhere: the keys are synthetic and live in a temporary folder.
const wrap = { name: 'test-xor', protect: (plain) => Buffer.from(plain.map((byte) => byte ^ 0x5a)), unprotect: (blob) => Buffer.from(blob.map((byte) => byte ^ 0x5a)) };
const folders = [];
function newDevice(label) {
  const dir = mkdtempSync(join(tmpdir(), 'nas-relay-key-')); folders.push(dir);
  return { label, dir, identity: loadOrCreateIdentity(dir, wrap) };
}
process.on('exit', () => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }); });

const challenge = async (publicKey) => (await post('/device/enroll/challenge', { publicKey })).json();
async function enroll(device) {
  const { nonce } = await challenge(device.identity.publicKey);
  return post('/device/enroll', { publicKey: device.identity.publicKey, nonce, signature: device.identity.sign(enrollText(origin, nonce, device.identity.publicKey)) });
}
/** A signed call as the daemon makes it. `tamper` changes what is sent after signing. */
function call(device, path, body, tamper = {}) {
  const method = body === undefined ? 'GET' : 'POST';
  const text = body === undefined ? '' : JSON.stringify(body);
  const signed = tamper.signed ?? signRequest(device.identity, origin, method, tamper.signedPath ?? path, text, tamper.now);
  return { signed, reply: fetch(`${origin}${path}`, { method, headers: { 'content-type': 'application/json', ...signedHeaders({ ...signed, ...(tamper.claim ? { deviceId: tamper.claim } : {}) }) },
    body: body === undefined ? undefined : (tamper.body ?? text) }) };
}
const status = async (device, tamper) => (await call(device, '/device/status', undefined, tamper).reply).status;

function openSocket(device, protocols) {
  return new Promise((done) => {
    const socket = new WebSocket(`${origin.replace(/^http/, 'ws')}/device`, protocols ?? signedProtocols(signRequest(device.identity, origin, 'GET', '/device')));
    socket.addEventListener('open', () => {
      socket.addEventListener('message', (event) => {
        if (event.data === 'ping') { socket.send('pong'); return; }
        const message = JSON.parse(event.data);
        if (message.type === 'rpc') socket.send(JSON.stringify({ type: 'rpc_result', id: message.id, status: 200, contentType: 'application/json',
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: device.label }] } }) }));
      });
      done(socket);
    });
    socket.addEventListener('error', () => done(null));
  });
}

const meta = await (await fetch(`${origin}/.well-known/oauth-authorization-server`)).json();
const toolsList = (token) => fetch(`${origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
const toolName = async (reply) => { try { return (await reply.json()).result.tools[0].name; } catch { return `HTTP ${reply.status}`; } };

/** One authorization as ChatGPT or Claude runs it; the code is approved by a signed call from `approver`. */
async function authorizeOnce(approver, label) {
  const redirectUri = 'http://127.0.0.1:8976/callback';
  const registration = await (await post(new URL(meta.registration_endpoint).pathname, { client_name: `key ${label}`, redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' })).json();
  const verifier = randomBytes(32).toString('base64url');
  const authorize = new URL(meta.authorization_endpoint);
  authorize.search = new URLSearchParams({ response_type: 'code', client_id: registration.client_id, redirect_uri: redirectUri, scope: 'mcp:use', state: 's',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${origin}/mcp` }).toString();
  const consent = await fetch(authorize, { redirect: 'manual' });
  const cookie = (consent.headers.get('set-cookie') ?? '').split(';')[0];
  const shown = /class="code ltr"[^>]*>([A-Z0-9]{4}-[A-Z0-9]{4})</.exec(await consent.text())?.[1];
  if (!shown) throw new Error('no approval code on the authorization page');
  const approval = await (await call(approver, '/device/approve', { code: shown }).reply).json();
  const completed = await fetch(`${origin}/authorize/complete`, { method: 'POST', redirect: 'manual', headers: { cookie } });
  const authCode = new URL(completed.headers.get('location') ?? 'http://invalid/').searchParams.get('code');
  const tokens = await (await fetch(meta.token_endpoint, form({ grant_type: 'authorization_code', code: authCode ?? '', redirect_uri: redirectUri, client_id: registration.client_id, code_verifier: verifier, resource: `${origin}/mcp` }))).json();
  return { approval, tokens };
}

let enrolled = 0;

// ---- 1. enrollment needs the private key, and a challenge is good for one answer ------------------------------------------------------------
const a = newDevice('KA'); const b = newDevice('KB');
check('a malformed public key gets no challenge (400)', (await post('/device/enroll/challenge', { publicKey: 'not-a-key' })).status === 400);
const first = await challenge(a.identity.publicKey);
check('a challenge names this relay and expires within minutes', first.origin === origin && /^[a-f0-9]{64}$/.test(first.nonce) && first.expiresInSeconds <= 300, JSON.stringify(first));
check('a wrong signature is refused (401)', (await post('/device/enroll', { publicKey: a.identity.publicKey, nonce: first.nonce, signature: b.identity.sign(enrollText(origin, first.nonce, a.identity.publicKey)) })).status === 401);
check('the same challenge cannot be answered a second time, even correctly (401)', (await post('/device/enroll', { publicKey: a.identity.publicKey, nonce: first.nonce, signature: a.identity.sign(enrollText(origin, first.nonce, a.identity.publicKey)) })).status === 401);
const forB = await challenge(b.identity.publicKey);
check('a challenge issued for one key cannot enroll another (401)', (await post('/device/enroll', { publicKey: a.identity.publicKey, nonce: forB.nonce, signature: a.identity.sign(enrollText(origin, forB.nonce, a.identity.publicKey)) })).status === 401);
check('a signature made for another relay is refused (401)', await (async () => { const c = await challenge(a.identity.publicKey);
  return (await post('/device/enroll', { publicKey: a.identity.publicKey, nonce: c.nonce, signature: a.identity.sign(enrollText('https://other.example', c.nonce, a.identity.publicKey)) })).status === 401; })());
const enrolledA = await enroll(a); const bodyA = await enrolledA.json(); enrolled += 1;
check('a correct answer enrolls the device under the id derived from its key (201)', enrolledA.status === 201 && bodyA.deviceId === a.identity.deviceId && bodyA.connectorUrl === `${origin}/mcp`, JSON.stringify(bodyA));
check('enrolling the same key again is idempotent (200)', (await enroll(a)).status === 200);
check('device B enrolls (201)', (await enroll(b)).status === 201); enrolled += 1;

// ---- 2. every request is signed, bound to its content, and usable once ---------------------------------------------------------------------
check('a signed status call is accepted', await status(a) === 200);
const replay = call(a, '/device/status'); await replay.reply;
check('the very same signed request is refused when replayed (401)', await status(a, { signed: replay.signed }) === 401);
const stale = await call(a, '/device/status', undefined, { now: Date.now() - 600_000 }).reply; const staleBody = await stale.json();
check('a request signed ten minutes ago is refused, and the answer names the clock', stale.status === 401 && staleBody.error === 'clock_skew' && Math.abs(staleBody.relayTimeMs - Date.now()) < 60_000, JSON.stringify(staleBody).slice(0, 120));
check('a signature made for one path does not open another (401)', await status(a, { signedPath: '/device/approve' }) === 401);
check('a body changed after signing is refused (401)', (await call(a, '/device/approve', { code: 'AAAA-AAAA' }, { body: JSON.stringify({ code: 'BBBB-BBBB' }) }).reply).status === 401);
check('A cannot sign as B (401)', await status(a, { claim: b.identity.deviceId }) === 401);
check('an unenrolled key is refused (401)', await status(newDevice('KX')) === 401);
check('a bearer token never stands in for a key device (401)', (await fetch(`${origin}/device/status?d=${a.identity.deviceId}`, { headers: { authorization: `Bearer ${randomBytes(32).toString('hex')}` } })).status === 401);

// ---- 3. tunnels ---------------------------------------------------------------------------------------------------------------------------------
const usedOnce = signedProtocols(signRequest(a.identity, origin, 'GET', '/device'));
const sockA = await openSocket(a, usedOnce);
check('a signed WebSocket opens with the v2 subprotocol', sockA !== null && sockA.protocol === 'nas-agent.v2', sockA?.protocol);
check('the same signed WebSocket request cannot be replayed', await openSocket(a, usedOnce) === null);
check('an unenrolled key cannot open a tunnel', await openSocket(newDevice('KY')) === null);
const sockB = await openSocket(b);
check('status reports the device as connected', (await (await call(a, '/device/status').reply).json()).deviceConnected === true);

// ---- 4. a grant belongs to the device whose owner approved it ----------------------------------------------------------------------------------
const grantA = await authorizeOnce(a, 'a'); const grantB = await authorizeOnce(b, 'b');
check('the approval code is accepted from a signed device', grantA.approval.approved === true && grantB.approval.approved === true);
check('a token approved on A reaches only A', await toolName(await toolsList(grantA.tokens.access_token)) === 'KA');
check('a token approved on B reaches only B', await toolName(await toolsList(grantB.tokens.access_token)) === 'KB');

// ---- 5. rotation: signed by the current key, proven by the new one --------------------------------------------------------------------------------
const rotation = prepareRotation(a.dir, wrap);
const stranger = newDevice('KZ');
check('a rotation whose proof comes from another key is refused (401)', (await call(a, '/device/rotate', { newPublicKey: rotation.next.publicKey, proof: stranger.identity.sign(rotation.proofText(origin)) }).reply).status === 401);
check('B cannot rotate A\'s key (401)', (await call(b, '/device/rotate', { newPublicKey: rotation.next.publicKey, proof: rotation.next.sign(rotation.proofText(origin)) }, { claim: a.identity.deviceId }).reply).status === 401);
const rotated = await call(a, '/device/rotate', { newPublicKey: rotation.next.publicKey, proof: rotation.next.sign(rotation.proofText(origin)) }).reply;
check('a correct rotation is accepted', rotated.status === 200 && (await rotated.json()).rotated === true);
const old = a.identity;
check('the old key is refused at once (401)', await status({ identity: old }) === 401);
commitRotation(a.dir); a.identity = loadOrCreateIdentity(a.dir, wrap);
check('the device id is unchanged and the new key is accepted', a.identity.deviceId === old.deviceId && await status(a) === 200);
await sleep(300);
check('the tunnel opened with the old key was closed', (await toolsList(grantA.tokens.access_token)).status === 503);
const sockA2 = await openSocket(a);
check('after reconnecting with the new key, the grant made before the rotation still reaches A', sockA2 !== null && await toolName(await toolsList(grantA.tokens.access_token)) === 'KA');

// ---- 6. the operator can list and remove devices; nobody else can ------------------------------------------------------------------------------
const admin = (path, init = {}, token = adminToken) => fetch(`${origin}${path}`, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });
check('the operator list is refused without the operator token (401)', (await fetch(`${origin}/admin/devices`)).status === 401 && (await admin('/admin/devices', {}, 'wrong-token')).status === 401);
check('a device signature is not an operator token (401)', (await fetch(`${origin}/admin/devices`, { headers: signedHeaders(signRequest(a.identity, origin, 'GET', '/admin/devices')) })).status === 401);
const listed = await admin('/admin/devices'); const listText = await listed.text(); const list = JSON.parse(listText);
check('the operator sees both key devices and how they prove themselves', listed.status === 200 && [a, b].every((device) => list.devices.some((entry) => entry.deviceId === device.identity.deviceId && entry.credential === 'key-pair')), listText.slice(0, 160));
check('the list holds no key and no token hash', !listText.includes(a.identity.publicKey) && !listText.includes(b.identity.publicKey) && !/tokenSha256|publicKey/.test(listText));
const removed = await admin('/admin/devices/remove', { method: 'POST', body: JSON.stringify({ deviceId: b.identity.deviceId }) });
check('the operator removes device B', removed.status === 200 && (await removed.json()).removed === true);
await sleep(300);
check('B\'s grant, signature and tunnel all stop working', (await toolsList(grantB.tokens.access_token)).status !== 200 && await status(b) === 401 && await openSocket(b) === null);
check('A is untouched by B\'s removal', await toolName(await toolsList(grantA.tokens.access_token)) === 'KA' && await status(a) === 200);
const bannedAgain = await enroll(b); enrolled += 1; // a refused attempt still uses a slot
check('a device the operator removed cannot simply enroll again (403)', bannedAgain.status === 403 && /removed by the relay operator/.test((await bannedAgain.json()).error));
check('the operator can lift the ban', (await admin('/admin/devices/unban', { method: 'POST', body: JSON.stringify({ deviceId: b.identity.deviceId }) })).status === 200 && (await enroll(b)).status === 201); enrolled += 1;
check('removing an unknown device answers 404', (await admin('/admin/devices/remove', { method: 'POST', body: JSON.stringify({ deviceId: randomBytes(16).toString('hex') }) })).status === 404);

// ---- 7. a device removes itself ---------------------------------------------------------------------------------------------------------------
const gone = await (await call(a, '/device/unregister', {}).reply).json();
check('unregistering removes the device and its grant', gone.unregistered === true && gone.revoked === 1, JSON.stringify(gone));
check('afterwards its grant and its signature are refused', (await toolsList(grantA.tokens.access_token)).status !== 200 && await status(a) === 401);

// ---- 8. the daemon's own code against this relay: enrollment, signed calls, the tunnel and a real MCP answer --------------------------------
{
  const dir = mkdtempSync(join(tmpdir(), 'nas-relay-daemon-')); folders.push(dir);
  const stateDir = join(dir, 'state'); mkdirSync(stateDir);
  const config = { stateDir, readRoots: [dir], writeRoots: [dir], pollMs: 50, mcpServers: [], mcpHttpPort: 0,
    remote: { relayUrl: origin, readRoots: [dir], writeRoots: [dir], allowedKinds: ['verify_file'], interactive: { sessions: false, commands: [], git: false, memory: false, browser: false, computer: false, bridge: false } } };
  const identity = loadOrCreateIdentity(stateDir, wrap);
  check('before enrolling, the daemon\'s probe says the relay does not know this device', (await probeDevice(config, identity)).state === 'unknown');
  const result = await enrollWithKey(config, identity); enrolled += 1;
  check('enrollWithKey enrolls against the real relay', result.registered === true && result.deviceId === identity.deviceId, JSON.stringify(result).slice(0, 160));
  check('enrolling again is accepted and costs no slot', (await enrollWithKey(config, identity)).registered === true);
  check('afterwards the probe says the relay knows it', (await probeDevice(config, identity)).state === 'known');
  // The client always dials wss; the local Worker speaks plain ws, so only the scheme is rewritten. Everything else is the daemon's code.
  class LocalSocket extends WebSocket { constructor(url, protocols) { super(String(url).replace(/^wss:/, 'ws:'), protocols); } }
  const ledger = new Ledger(stateDir);
  let up = false;
  const client = startRelayClient(config, ledger, new ExecutionPolicy(config), () => undefined, (connected) => { up = connected; }, undefined, { identity, WebSocketImpl: LocalSocket });
  try {
    for (let i = 0; i < 100 && !up; i += 1) await sleep(50);
    check('the daemon\'s relay client opens its signed tunnel', up === true && client.connected() === true);
    // A connector is linked the way the app does it: the code is approved by the daemon's own signed call.
    const redirectUri = 'http://127.0.0.1:8976/callback';
    const registration = await (await post(new URL(meta.registration_endpoint).pathname, { client_name: 'real daemon', redirect_uris: [redirectUri], grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none' })).json();
    const verifier = randomBytes(32).toString('base64url');
    const authorize = new URL(meta.authorization_endpoint);
    authorize.search = new URLSearchParams({ response_type: 'code', client_id: registration.client_id, redirect_uri: redirectUri, scope: 'mcp:use', state: 's',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${origin}/mcp` }).toString();
    const consent = await fetch(authorize, { redirect: 'manual' });
    const cookie = (consent.headers.get('set-cookie') ?? '').split(';')[0];
    const shown = /class="code ltr"[^>]*>([A-Z0-9]{4}-[A-Z0-9]{4})</.exec(await consent.text())?.[1];
    const approved = await (await signedCall(config, identity, '/device/approve', { code: shown })).json();
    check('signedCall approves the pairing code', approved.approved === true, JSON.stringify(approved).slice(0, 120));
    const completed = await fetch(`${origin}/authorize/complete`, { method: 'POST', redirect: 'manual', headers: { cookie } });
    const authCode = new URL(completed.headers.get('location') ?? 'http://invalid/').searchParams.get('code');
    const tokens = await (await fetch(meta.token_endpoint, form({ grant_type: 'authorization_code', code: authCode ?? '', redirect_uri: redirectUri, client_id: registration.client_id, code_verifier: verifier, resource: `${origin}/mcp` }))).json();
    const rpc = async (body) => {
      const reply = await fetch(`${origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tokens.access_token}` }, body: JSON.stringify(body) });
      const text = await reply.text();
      const data = /^data: (.*)$/m.exec(text)?.[1] ?? text;
      try { return { status: reply.status, json: JSON.parse(data) }; } catch { return { status: reply.status, json: null, text: text.slice(0, 160) }; }
    };
    const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '0' } } });
    check('a connector reaches the daemon\'s real MCP server through the tunnel', init.status === 200 && typeof init.json?.result?.serverInfo?.name === 'string', JSON.stringify(init).slice(0, 200));
    const tools = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    check('and lists its real tools', tools.status === 200 && Array.isArray(tools.json?.result?.tools) && tools.json.result.tools.length > 3, JSON.stringify(tools).slice(0, 200));
  } finally { await client.close(); ledger.close(); }
}

// ---- 9. open enrollment is bounded per source address ----------------------------------------------------------------------------------------
const answers = [];
for (let i = 0; i < perHour + 2; i += 1) answers.push((await enroll(newDevice(`KL${i}`))).status);
const accepted = answers.filter((code) => code === 201).length;
check(`new devices from one address stop at ${perHour} per hour, then 429`, accepted === perHour - enrolled && answers.slice(accepted).every((code) => code === 429), `${answers.join(',')} after ${enrolled} earlier`);
const late = newDevice('KLATE');
const refusedLate = await enroll(late);
check('a refused enrollment says when to try again', refusedLate.status === 429 && Number(refusedLate.headers.get('retry-after')) > 0);

for (const socket of [sockA, sockB, sockA2]) { try { socket?.close(); } catch { /* already closed */ } }
const failed = results.filter((pass) => !pass).length;
console.log(`SUMMARY pass=${results.length - failed} fail=${failed}`);
process.exit(failed === 0 ? 0 : 1);
