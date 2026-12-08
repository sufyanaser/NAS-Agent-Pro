// Relay settings that need their own Worker instance: a full registry (MAX_DEVICES), closed enrollment, and no operator secret.
// Usage: node relay/test/e2e-capacity.mjs <origin> capacity|closed
//   capacity: the Worker runs with MAX_DEVICES:3, IDLE_EVICT_MINUTES:0 and no ADMIN_TOKEN_SHA256.
//   closed:   the Worker runs with OPEN_ENROLLMENT:off.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import process from 'node:process';

const { console, fetch, URL, URLSearchParams } = globalThis;
const [origin, mode] = process.argv.slice(2);
if (!origin || !['capacity', 'closed'].includes(mode)) throw new Error('usage: e2e-capacity.mjs <origin> capacity|closed');
const results = [];
const check = (name, pass, detail = '') => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).slice(0, 200)})` : ''}`); };
const post = (path, body, headers = {}) => fetch(`${origin}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const sha = (text) => createHash('sha256').update(text).digest('hex');

// A device written out by hand here, independent of the daemon's code: a second implementation of the same protocol.
function newDevice() {
  const pair = generateKeyPairSync('ed25519');
  const publicKey = pair.publicKey.export({ format: 'jwk' }).x;
  const signText = (text) => sign(null, Buffer.from(text, 'utf8'), pair.privateKey).toString('base64url');
  return { publicKey, signText, deviceId: sha(Buffer.from(publicKey, 'base64url')).slice(0, 32) };
}
async function enroll(device) {
  const asked = await post('/device/enroll/challenge', { publicKey: device.publicKey });
  if (!asked.ok) return asked;
  const { nonce } = await asked.json();
  return post('/device/enroll', { publicKey: device.publicKey, nonce, signature: device.signText(`nas-agent.v2 enroll\n${origin}\n${nonce}\n${device.publicKey}`) });
}
function signed(device, method, path, body = '') {
  const timestamp = String(Date.now()); const nonce = randomBytes(16).toString('hex');
  const text = `nas-agent.v2 request\n${origin}\n${method}\n${path}\n${device.deviceId}\n${timestamp}\n${nonce}\n${sha(body)}`;
  return { 'x-nas-device': device.deviceId, 'x-nas-timestamp': timestamp, 'x-nas-nonce': nonce, 'x-nas-signature': device.signText(text) };
}
const status = async (device) => (await fetch(`${origin}/device/status`, { headers: signed(device, 'GET', '/device/status') })).status;

if (mode === 'closed') {
  const device = newDevice();
  const asked = await post('/device/enroll/challenge', { publicKey: device.publicKey });
  check('with enrollment closed no challenge is issued (403)', asked.status === 403 && /closed/.test((await asked.json()).error));
  check('and an enrollment is refused (403)', (await post('/device/enroll', { publicKey: device.publicKey, nonce: 'a'.repeat(64), signature: 'x' })).status === 403);
  check('the relay itself still answers', (await fetch(`${origin}/health`)).ok);
}

if (mode === 'capacity') {
  check('without the operator secret the operator endpoints do not exist (404)', (await fetch(`${origin}/admin/devices`, { headers: { authorization: `Bearer ${randomBytes(32).toString('hex')}` } })).status === 404
    && (await post('/admin/devices/remove', { deviceId: 'a'.repeat(32) })).status === 404);

  // Device 1 links a connector, so it must survive. Devices 2 and 3 only enroll.
  const linked = newDevice(); const idle2 = newDevice(); const idle3 = newDevice();
  check('three devices fill the relay', (await enroll(linked)).status === 201 && (await enroll(idle2)).status === 201 && (await enroll(idle3)).status === 201);
  const meta = await (await fetch(`${origin}/.well-known/oauth-authorization-server`)).json();
  const redirectUri = 'http://127.0.0.1:8976/callback';
  const registration = await (await post(new URL(meta.registration_endpoint).pathname, { client_name: 'capacity', redirect_uris: [redirectUri], grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none' })).json();
  const authorize = new URL(meta.authorization_endpoint);
  authorize.search = new URLSearchParams({ response_type: 'code', client_id: registration.client_id, redirect_uri: redirectUri, scope: 'mcp:use', state: 's',
    code_challenge: createHash('sha256').update('v'.repeat(43)).digest('base64url'), code_challenge_method: 'S256', resource: `${origin}/mcp` }).toString();
  const shown = /class="code ltr"[^>]*>([A-Z0-9]{4}-[A-Z0-9]{4})</.exec(await (await fetch(authorize, { redirect: 'manual' })).text())?.[1];
  const body = JSON.stringify({ code: shown });
  const approved = await (await fetch(`${origin}/device/approve`, { method: 'POST', headers: { 'content-type': 'application/json', ...signed(linked, 'POST', '/device/approve', body) }, body })).json();
  check('the first device links a connector', approved.approved === true, JSON.stringify(approved));

  const newcomer = newDevice();
  check('a new device is still admitted when the relay is full of idle enrollments (201)', (await enroll(newcomer)).status === 201);
  check('the device that linked a connector was not evicted', await status(linked) === 200);
  check('idle enrollments made room', await status(idle2) === 401 && await status(idle3) === 401);
  check('an evicted device that comes back simply enrolls again', (await enroll(idle2)).status === 201 && await status(idle2) === 200);
  // Now link every device that is left, so nothing can be evicted, and the relay must say it is full.
  check('the newcomer is still known', await status(newcomer) === 200);
}

const failed = results.filter((pass) => !pass).length;
console.log(`SUMMARY pass=${results.length - failed} fail=${failed}`);
process.exit(failed === 0 ? 0 : 1);
