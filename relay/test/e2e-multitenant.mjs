// Multi-device test of the relay Worker inside workerd (`wrangler dev --local`). Nothing here talks to the live relay.
// Usage: node relay/test/e2e-multitenant.mjs <origin> <owner-device-token-hex> <enroll-key>
// The Worker must run with --var PUBLIC_ORIGIN:<origin> --var DEVICE_TOKEN_SHA256:<sha256 of owner token> --var ENROLL_KEY_SHA256:<sha256 of enroll key>.
// Stand-ins for two installed PCs and for the owner's PC connect over WebSocket and answer MCP calls with their own label.
import { createHash, randomBytes } from 'node:crypto';
import process from 'node:process';

const { console, fetch, URL, URLSearchParams, WebSocket, setTimeout } = globalThis;
const [origin, ownerToken, enrollKey] = process.argv.slice(2);
if (!origin || !/^[a-f0-9]{64}$/.test(ownerToken ?? '') || !enrollKey) throw new Error('usage: e2e-multitenant.mjs <origin> <64-hex owner token> <enroll key>');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const results = [];
const check = (name, pass, detail = '') => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).slice(0, 200)})` : ''}`); };
const form = (body) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
const sha = (text) => createHash('sha256').update(text).digest('hex');
const newDevice = (label) => ({ label, id: randomBytes(16).toString('hex'), token: randomBytes(32).toString('hex') });

const register = (device, enroll = enrollKey, tokenOverride) => fetch(`${origin}/device/register`, { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ deviceId: device.id, tokenSha256: sha(tokenOverride ?? device.token), enroll }) });
const call = (device, path, body) => fetch(`${origin}${path}${device.id === 'owner' ? '' : `${path.includes('?') ? '&' : '?'}d=${device.id}`}`, { method: body === undefined ? 'GET' : 'POST',
  headers: { authorization: `Bearer ${device.token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

/** A stand-in PC: connects with its id and token, answers every MCP call with a tool named after itself. */
async function connect(device, legacy = false) {
  const url = `${origin.replace(/^http/, 'ws')}/device${legacy ? '' : `?d=${device.id}`}`;
  const socket = new WebSocket(url, ['nas-agent.v1', `token.${device.token}`]);
  await new Promise((done, fail) => { socket.addEventListener('open', done); socket.addEventListener('error', () => fail(new Error(`WebSocket for ${device.label} did not open`))); });
  socket.addEventListener('message', (event) => {
    if (event.data === 'ping') { socket.send('pong'); return; }
    const message = JSON.parse(event.data);
    if (message.type === 'rpc') socket.send(JSON.stringify({ type: 'rpc_result', id: message.id, status: 200, contentType: 'application/json',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: device.label }] } }) }));
  });
  return socket;
}
const refused = (device, legacy = false) => new Promise((done) => {
  const socket = new WebSocket(`${origin.replace(/^http/, 'ws')}/device${legacy ? '' : `?d=${device.id}`}`, ['nas-agent.v1', `token.${device.token}`]);
  socket.addEventListener('open', () => { socket.close(); done(false); });
  socket.addEventListener('error', () => done(true));
});

const meta = await (await fetch(`${origin}/.well-known/oauth-authorization-server`)).json();
const toolsList = (token) => fetch(`${origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
const toolName = async (reply) => { try { return (await reply.json()).result.tools[0].name; } catch { return `HTTP ${reply.status}`; } };

/** One authorization as ChatGPT runs it; `approver` is the device whose owner types the code into the app. */
async function authorizeOnce(approver, label, code = undefined) {
  const redirectUri = 'http://127.0.0.1:8976/callback';
  const registration = await (await fetch(meta.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: `multi ${label}`, redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }) })).json();
  const verifier = randomBytes(32).toString('base64url');
  const authorize = new URL(meta.authorization_endpoint);
  authorize.search = new URLSearchParams({ response_type: 'code', client_id: registration.client_id, redirect_uri: redirectUri, scope: 'mcp:use', state: 's',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${origin}/mcp` }).toString();
  const consent = await fetch(authorize, { redirect: 'manual' });
  const cookie = (consent.headers.get('set-cookie') ?? '').split(';')[0];
  const html = await consent.text();
  const shown = /class="code ltr"[^>]*>([A-Z0-9]{4}-[A-Z0-9]{4})</.exec(html)?.[1];
  if (!shown) throw new Error('no approval code on the authorization page');
  const approval = await (await call(approver, '/device/approve', { code: code ?? shown })).json();
  const completed = await fetch(`${origin}/authorize/complete`, { method: 'POST', redirect: 'manual', headers: { cookie } });
  const authCode = new URL(completed.headers.get('location') ?? 'http://invalid/').searchParams.get('code');
  const tokens = await (await fetch(meta.token_endpoint, form({ grant_type: 'authorization_code', code: authCode ?? '', redirect_uri: redirectUri, client_id: registration.client_id, code_verifier: verifier, resource: `${origin}/mcp` }))).json();
  return { approval, tokens, html, shown };
}

// ---- 1. registration ---------------------------------------------------------------------------------------------------------------
const a = newDevice('A'); const b = newDevice('B'); const owner = { label: 'OWNER', id: 'owner', token: ownerToken };
check('registering with the wrong enrollment key is refused', (await register(a, 'not-the-key')).status === 401);
check('registering with the right key succeeds (201)', (await register(a)).status === 201);
check('registering the same device and token again is idempotent (200)', (await register(a)).status === 200);
check('the same id with a different token is refused (409)', (await register(a, enrollKey, randomBytes(32).toString('hex'))).status === 409);
check('a malformed device id is refused (400)', (await fetch(`${origin}/device/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deviceId: 'owner', tokenSha256: sha('x'), enroll: enrollKey }) })).status === 400);
check('registering device B succeeds', (await register(b)).status === 201);

// ---- 2. tunnels are separate and authenticated per device -------------------------------------------------------------------------------
check('a device cannot open a tunnel with another device\'s token', await refused({ ...a, token: b.token }));
check('an unregistered id cannot open a tunnel', await refused(newDevice('X')));
const sockets = [await connect(a), await connect(b), await connect(owner, true)];
const status = await (await call(a, '/device/status')).json();
check('status is per device and returns the connector URL', status.deviceConnected === true && status.connectorUrl === `${origin}/mcp` && status.grants === 0, JSON.stringify(status));

// ---- 3. approval binds the grant to the approving device ----------------------------------------------------------------------------------
const grantA = await authorizeOnce(a, 'a');
const grantB = await authorizeOnce(b, 'b');
const grantOwner = await authorizeOnce(owner, 'owner');
check('the authorization page tells the person to use the app', /NAS Agent Pro/.test(grantA.html));
check('a token approved by A reaches only A', await toolName(await toolsList(grantA.tokens.access_token)) === 'A');
check('a token approved by B reaches only B', await toolName(await toolsList(grantB.tokens.access_token)) === 'B');
check('the owner path without a device id still works and reaches the owner PC', await toolName(await toolsList(grantOwner.tokens.access_token)) === 'OWNER');
check('grants are counted per device', (await (await call(a, '/device/status')).json()).grants === 1 && (await (await call(owner, '/device/status')).json()).grants >= 1);

// ---- 4. revocation and offline are per device -----------------------------------------------------------------------------------------
const revoked = await (await call(a, '/device/revoke', {})).json();
check('revoking A removes A\'s grant', revoked.revoked === 1, JSON.stringify(revoked));
check('A\'s token is refused at once', (await toolsList(grantA.tokens.access_token)).status === 401);
check('B\'s token is untouched by A\'s revocation', await toolName(await toolsList(grantB.tokens.access_token)) === 'B');
sockets[1].close();
await sleep(400);
check('with only B offline, B gets 503 and the owner PC still answers', (await toolsList(grantB.tokens.access_token)).status === 503 && await toolName(await toolsList(grantOwner.tokens.access_token)) === 'OWNER');
const health = await (await fetch(`${origin}/health?d=${b.id}`)).json();
check('health reports the requested device as offline', health.deviceConnected === false, JSON.stringify(health));

// ---- 5. the approval code cannot be guessed -----------------------------------------------------------------------------------------------
const c = newDevice('C'); await register(c); const csock = await connect(c);
const wrong = [];
for (let i = 0; i < 7; i += 1) wrong.push((await call(c, '/device/approve', { code: 'AAAA-AAA' + (i % 2 ? 'B' : 'C') })).status);
check('repeated wrong codes from one device are throttled (429)', wrong.includes(429) && wrong.slice(0, 3).every((s) => s === 404), wrong.join(','));
const blocked = await authorizeOnce(c, 'blocked').catch(() => null);
check('a throttled device cannot approve even a correct code', blocked !== null && blocked.approval.approved !== true, JSON.stringify(blocked?.approval));
const fine = await authorizeOnce(owner, 'after-block');
check('other devices are not throttled by it', fine.approval.approved === true);

// ---- 6. a device can remove itself -------------------------------------------------------------------------------------------------------
const d = newDevice('D'); await register(d); const dsock = await connect(d);
const grantD = await authorizeOnce(d, 'd');
check('the new device works before it is removed', await toolName(await toolsList(grantD.tokens.access_token)) === 'D');
check('the owner device cannot be unregistered', (await call(owner, '/device/unregister', {})).status === 400);
const gone = await (await call(d, '/device/unregister', {})).json();
check('unregistering removes the device and its grants', gone.unregistered === true && gone.revoked === 1, JSON.stringify(gone));
check('its token no longer reaches anything', (await toolsList(grantD.tokens.access_token)).status !== 200);
check('and it can no longer open a tunnel or call the relay', await refused(d) && (await call(d, '/device/status')).status === 401);
check('the same id can register again afterwards', (await register(d)).status === 201);
check('the other devices are untouched', await toolName(await toolsList(grantOwner.tokens.access_token)) === 'OWNER');
try { dsock.close(); } catch { /* already closed */ }

// ---- 7. owner alias: the owner's existing connectors move to an installed device with no new authorization ---------------------------------
const routeOf = async (token) => { const reply = await toolsList(token); return { tool: await toolName(reply), route: reply.headers.get('x-nas-route') }; };
const bsock = await connect(b);
const grantB2 = await authorizeOnce(b, 'b2');
const beforeAlias = await routeOf(grantOwner.tokens.access_token);
check('before any alias the owner grant reaches the owner PC', beforeAlias.tool === 'OWNER' && beforeAlias.route === 'owner', JSON.stringify(beforeAlias));
check('a device token cannot set the alias (403)', (await call(a, '/device/alias', { deviceId: b.id })).status === 403);
check('an OAuth access token cannot set the alias', (await fetch(`${origin}/device/alias`, { method: 'POST', headers: { authorization: `Bearer ${grantOwner.tokens.access_token}`, 'content-type': 'application/json' }, body: JSON.stringify({ deviceId: b.id }) })).status === 401);
check('the alias cannot point at an unregistered id (404)', (await call(owner, '/device/alias', { deviceId: randomBytes(16).toString('hex') })).status === 404);
check('the alias cannot point at the owner itself (400)', (await call(owner, '/device/alias', { deviceId: 'owner' })).status === 400);
check('a malformed alias target is refused (400)', (await call(owner, '/device/alias', { deviceId: 'zz' })).status === 400);
check('nothing changed after the refused attempts', (await routeOf(grantOwner.tokens.access_token)).tool === 'OWNER');
const aliasSet = await call(owner, '/device/alias', { deviceId: b.id });
check('the owner sets the alias to B', aliasSet.status === 200 && (await aliasSet.json()).alias === b.id);
const afterAlias = await routeOf(grantOwner.tokens.access_token);
check('the SAME owner token (no re-link) now reaches B', afterAlias.tool === 'B' && afterAlias.route === 'alias', JSON.stringify(afterAlias));
check('device grants are untouched: A keeps its own PC, B its own', await toolName(await toolsList(grantB2.tokens.access_token)) === 'B' && (await routeOf((await authorizeOnce(a, 'a2')).tokens.access_token)).tool === 'A');
check('the alias is readable by the owner only', (await (await call(owner, '/device/alias')).json()).alias === b.id && (await call(a, '/device/alias')).status === 403);
check('owner status reports the alias', (await (await call(owner, '/device/status')).json()).alias === b.id);
sockets[0].close(); sockets[2].close();
await sleep(300);
check('A going offline does not matter; the owner PC going offline does not matter while B serves', (await routeOf(grantOwner.tokens.access_token)).tool === 'B');
bsock.close();
await sleep(400);
const fallback = await routeOf(grantOwner.tokens.access_token);
check('with B offline the owner grant is answered 503 by the owner path (owner PC is also offline here), never by another device', fallback.tool === 'HTTP 503' && fallback.route !== 'alias', JSON.stringify(fallback));
const ownerAgain = await connect(owner, true);
const fallback2 = await routeOf(grantOwner.tokens.access_token);
check('with B offline and the owner PC up, the owner grant falls back to the owner PC and says so', fallback2.tool === 'OWNER' && fallback2.route === 'owner-fallback', JSON.stringify(fallback2));
const bBack = await connect(b);
const back = await routeOf(grantOwner.tokens.access_token);
check('when B reconnects the owner grant is served by B again', back.tool === 'B' && back.route === 'alias', JSON.stringify(back));
const bRevoked = await (await call(b, '/device/revoke', {})).json();
check('revoking target B kills B\'s own grant', bRevoked.revoked >= 1 && (await toolsList(grantB2.tokens.access_token)).status === 401, JSON.stringify(bRevoked));
const ownerAfterTargetRevoke = await routeOf(grantOwner.tokens.access_token);
check('revoking target B does NOT kill the owner\'s aliased grant', ownerAfterTargetRevoke.tool === 'B' && ownerAfterTargetRevoke.route === 'alias', JSON.stringify(ownerAfterTargetRevoke));
const grantB3 = await authorizeOnce(b, 'b3');
const ownerRevoked = await (await call(owner, '/device/revoke', {})).json();
check('revoking the owner while aliased still kills owner grants at once', ownerRevoked.revoked >= 1 && (await toolsList(grantOwner.tokens.access_token)).status === 401, JSON.stringify(ownerRevoked));
check('and does not touch device grants', await toolName(await toolsList(grantB3.tokens.access_token)) === 'B');
const grantOwner2 = await authorizeOnce(owner, 'owner2');
check('a fresh owner authorization after the revoke is aliased too', (await routeOf(grantOwner2.tokens.access_token)).tool === 'B');
const cleared = await call(owner, '/device/alias', { deviceId: null });
check('clearing the alias is the rollback', cleared.status === 200 && (await cleared.json()).alias === null && (await routeOf(grantOwner2.tokens.access_token)).tool === 'OWNER');
await call(owner, '/device/alias', { deviceId: b.id });
const unregB = await (await call(b, '/device/unregister', {})).json();
check('unregistering the target clears a dangling alias', unregB.unregistered === true && (await routeOf(grantOwner2.tokens.access_token)).tool === 'OWNER' && (await (await call(owner, '/device/alias')).json()).alias === null, JSON.stringify(unregB));
for (const extra of [ownerAgain, bBack]) { try { extra.close(); } catch { /* already closed */ } }

for (const socket of [...sockets, csock]) { try { socket.close(); } catch { /* already closed */ } }
const failed = results.filter((pass) => !pass).length;
console.log(`SUMMARY pass=${results.length - failed} fail=${failed}`);
process.exit(failed === 0 ? 0 : 1);
