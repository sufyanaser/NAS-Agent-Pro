import OAuthProvider, { type AuthRequest, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { DurableObject } from 'cloudflare:workers';
import { DurableKv, OAuthStore, type StoreRequest, type StoreResponse } from './oauth-store';
import { CLOCK_SKEW_MS, PROTOCOL_V2, PUBLIC_KEY, deviceIdOf, enrollText, networkOf, readAssertion, requestText, rotationText, verifySignature, withinClock } from './device-auth';
import { handlePortal, type PortalEnv } from './portal';

/** The official production origin; OAuth metadata is derived from it. A local test run overrides it with PUBLIC_ORIGIN. */
const DEFAULT_ORIGIN = 'https://agent.nascw.net';
const KNOWN_ORIGINS = new Set(['https://agent.nascw.net', 'https://nas-agent-relay.sufianaser.workers.dev']);
/** The owner's own device keeps its single-device behaviour: no device id on its URLs, the DEVICE_TOKEN_SHA256 secret. */
const OWNER = 'owner';
const DEVICE_ID = /^[a-f0-9]{32}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const DEFAULT_MAX_DEVICES = 5000;
const FAIL_WINDOW_MS = 600_000;
const DEVICE_FAIL_LIMIT = 5;
const SUBPROTOCOL = 'nas-agent.v1';
const PENDING_TTL_SECONDS = 600;
const MAX_BODY_BYTES = 256_000;
/** An enrollment challenge is good for one use within two minutes. */
const CHALLENGE_TTL_MS = 120_000;
const HOUR_MS = 3_600_000;
/** Open enrollment is bounded per source address and overall; the numbers can be changed with Worker variables, without a code change. */
const DEFAULT_ENROLL_PER_IP_HOUR = 5;
const DEFAULT_ENROLL_PER_IP_DAY = 20;
const DEFAULT_ENROLL_GLOBAL_HOUR = 300;
const CHALLENGES_PER_IP_10MIN = 30;

interface Env extends PortalEnv {
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  TUNNEL: DurableObjectNamespace<DeviceTunnel>;
  DEVICE_TOKEN_SHA256: string;
  /** Legacy (0.2.x to 0.3.x installers): SHA-256 of a shared enrollment key. Unset: the legacy `/device/register` path is closed. */
  ENROLL_KEY_SHA256?: string;
  /** SHA-256 of the operator's token for `/admin/*`. Unset: those endpoints do not exist. Never shipped in any installer. */
  ADMIN_TOKEN_SHA256?: string;
  /** "off" closes key-pair enrollment for new devices; devices already registered keep working. */
  OPEN_ENROLLMENT?: string;
  MAX_DEVICES?: string;
  ENROLL_PER_IP_HOUR?: string;
  ENROLL_PER_IP_DAY?: string;
  ENROLL_GLOBAL_HOUR?: string;
  /** How long a device that never linked a connector is kept before it may be evicted at capacity. Default one day. */
  IDLE_EVICT_MINUTES?: string;
  PUBLIC_ORIGIN?: string;
  ALLOWED_REDIRECT_HOSTS: string;
}

const numberVar = (value: string | undefined, fallback: number): number => { const n = Number(value); return Number.isInteger(n) && n > 0 ? n : fallback; };

interface DeviceRecord { tokenSha256?: string; publicKey?: string }

const originOf = (env: Env, request?: Request): string => {
  if (env.PUBLIC_ORIGIN) return env.PUBLIC_ORIGIN.replace(/\/+$/, '');
  if (request) {
    const incoming = new URL(request.url).origin;
    if (KNOWN_ORIGINS.has(incoming)) return incoming;
  }
  return DEFAULT_ORIGIN;
};

interface Pending { request: AuthRequest; code: string; clientName: string; redirectHost: string; status: 'pending' | 'approved'; deviceId?: string }

const json = (value: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return difference === 0;
}

/**
 * The daemon proves itself with its device token: a bearer header for HTTPS calls, a subprotocol entry for the WebSocket.
 * With `?d=<id>` the token is checked against that registered device; without it, against the owner's secret. Returns the device id.
 */
async function deviceOf(request: Request, env: Env): Promise<string | null> {
  // nas-agent.v2: a signature by the device's own key over this relay, this request, a timestamp and a nonce. No secret is sent.
  const assertion = readAssertion(request);
  if (assertion) {
    if (!withinClock(assertion.timestamp)) return null;
    const known = await registryCall<DeviceRecord | null>(env, { op: 'get', id: assertion.deviceId });
    if (!known?.publicKey) return null;
    const upgrade = request.headers.get('upgrade')?.toLowerCase() === 'websocket';
    const body = upgrade || request.method === 'GET' ? '' : await request.clone().text();
    const text = requestText(originOf(env, request), request.method, new URL(request.url).pathname, assertion.deviceId, assertion.timestamp, assertion.nonce, await sha256Hex(body));
    if (!(await verifySignature(known.publicKey, text, assertion.signature))) return null;
    // Checked last, so only a correctly signed request can use up a nonce. A second use of the same one is a replay.
    const { fresh } = await (await tunnel(env, assertion.deviceId).fetch('https://tunnel/nonce', { method: 'POST', body: JSON.stringify({ nonce: assertion.nonce }) })).json<{ fresh: boolean }>();
    return fresh ? assertion.deviceId : null;
  }
  const bearer = request.headers.get('authorization');
  let token = bearer?.startsWith('Bearer ') ? bearer.slice(7) : '';
  if (!token) {
    const offered = (request.headers.get('sec-websocket-protocol') ?? '').split(',').map((entry) => entry.trim());
    token = offered.find((entry) => entry.startsWith('token.'))?.slice(6) ?? '';
  }
  if (!HEX64.test(token)) return null;
  const hash = await sha256Hex(token);
  const claimed = new URL(request.url).searchParams.get('d');
  if (claimed === null) return HEX64.test(env.DEVICE_TOKEN_SHA256 ?? '') && sameText(hash, env.DEVICE_TOKEN_SHA256) ? OWNER : null;
  if (!DEVICE_ID.test(claimed)) return null;
  const known = await registryCall<DeviceRecord | null>(env, { op: 'get', id: claimed });
  // A device that enrolled with a key pair has no token: a bearer token can never stand in for its signature.
  return known?.tokenSha256 && sameText(hash, known.tokenSha256) ? claimed : null;
}

/**
 * The network Cloudflare saw the request come from (an IPv4 address, or the /64 of an IPv6 address). Used only for rate limits and kept
 * only as a truncated hash for the length of a window: pseudonymous, not anonymous, since an IPv4 address can be guessed back from it.
 */
const sourceOf = async (request: Request): Promise<string> => (await sha256Hex(`source:${networkOf(request.headers.get('cf-connecting-ip') ?? 'unknown')}`)).slice(0, 24);

/**
 * Rate-limit counters and enrollment challenges live in an object of their own. Anyone can reach them without signing in, so a flood
 * must queue there and not in the hub, which every tenant's sign-in and approval go through. No device id can be named "limits".
 */
const limiter = (env: Env): DurableObjectStub<DeviceTunnel> => env.TUNNEL.get(env.TUNNEL.idFromName('limits'));

/**
 * One sliding-window counter. `allowed` is false once `limit` events fall inside the window; a refused event is not counted. The check
 * and the count are one step inside the object, so requests arriving together cannot all pass on the same free slot.
 */
const limitCall = async (env: Env, key: string, limit: number, windowMs: number, count = true): Promise<boolean> =>
  (await (await limiter(env).fetch('https://tunnel/limit', { method: 'POST', body: JSON.stringify({ key, limit, windowMs, count }) })).json<{ allowed: boolean }>()).allowed;

const tooMany = (message: string, seconds: number): Response => json({ error: message }, 429, { 'retry-after': String(seconds) });

/** Lists every OAuth grant for a user/device across all pagination pages. */
async function listAllUserGrants(oauth: OAuthHelpers, userId: string): Promise<{ id: string }[]> {
  const all: { id: string }[] = [];
  let cursor: string | undefined;
  do {
    const page = await oauth.listUserGrants(userId, cursor ? { cursor } : undefined);
    all.push(...page.items);
    const nextCursor = page.cursor;
    if (!nextCursor || nextCursor === cursor) break;
    cursor = nextCursor;
  } while (cursor);
  return all;
}

/** Ends a device: its grants, its tokens issued so far, its registration, and any alias that pointed at it. */
async function removeDevice(env: Env, deviceId: string): Promise<{ removed: boolean; revoked: number }> {
  const grants = await listAllUserGrants(env.OAUTH_PROVIDER, deviceId);
  for (const grant of grants) await env.OAUTH_PROVIDER.revokeGrant(grant.id, deviceId);
  await tunnel(env, deviceId).fetch('https://tunnel/revoke', { method: 'POST' });
  await tunnel(env, deviceId).fetch('https://tunnel/disconnect', { method: 'POST' });
  const { removed } = await registryCall<{ removed: boolean }>(env, { op: 'remove', id: deviceId });
  // An alias must never point at a device that no longer exists.
  if ((await registryCall<{ alias: string | null }>(env, { op: 'alias-get' })).alias === deviceId) await registryCall(env, { op: 'alias-set', target: null });
  return { removed, revoked: grants.length };
}

/** The hub (the Durable Object named `owner`) keeps the OAuth store, pending approvals and the device registry; every device has a tunnel object of its own. */
const tunnel = (env: Env, deviceId: string = OWNER): DurableObjectStub<DeviceTunnel> => env.TUNNEL.get(env.TUNNEL.idFromName(deviceId));

const registryCall = async <T>(env: Env, body: Record<string, unknown>): Promise<T> =>
  (await tunnel(env).fetch('https://tunnel/registry', { method: 'POST', body: JSON.stringify(body) })).json<T>();

/** The OAuth library's storage. KV is eventually consistent and allows one write per second per key; the Durable Object is neither. */
const durableKv = (env: Env): DurableKv => new DurableKv(async (request: StoreRequest) =>
  (await tunnel(env).fetch('https://tunnel/kv', { method: 'POST', body: JSON.stringify(request) })).json<StoreResponse>());

/** Pending approvals live in the Durable Object: an approval must be visible to the very next request, which KV does not promise. */
async function pendingCall<T>(env: Env, body: Record<string, unknown>): Promise<T> {
  return (await tunnel(env).fetch('https://tunnel/pending', { method: 'POST', body: JSON.stringify(body) })).json<T>();
}

function cookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return undefined;
}

function newCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const chars = [...bytes].map((byte) => alphabet[byte % alphabet.length]!);
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}

function page(title: string, body: string, script = '', redirectOrigin = ''): Response {
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<link rel="icon" href="/favicon.ico" sizes="any"><link rel="icon" type="image/png" sizes="48x48" href="/favicon.png"><link rel="icon" type="image/png" sizes="256x256" href="/icon.png">
<title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:dark}*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1118;color:#e8eef5;font:16px/1.7 system-ui,"Segoe UI",Tahoma,sans-serif;padding:24px}
main{width:100%;max-width:520px;background:#121b26;border:1px solid #263447;border-radius:14px;padding:28px}
.brand-head{display:flex;align-items:center;gap:10px;margin-bottom:16px;padding-bottom:12px;border-bottom:1px solid #263447}
.brand-head img{width:32px;height:32px;border-radius:8px;background:#0b1118;border:1px solid #263447;padding:2px;flex:none;object-fit:contain}
.brand-head strong{font-size:.98rem;color:#f1f5f9}
h1{font-size:1.3rem;margin:0 0 12px}p{margin:0 0 12px;color:#c3cfdc}
code,.ltr{direction:ltr;unicode-bidi:isolate;font-family:ui-monospace,Consolas,monospace}
code{display:block;background:#0b1118;border:1px solid #263447;border-radius:8px;padding:10px 12px;overflow-wrap:anywhere;text-align:left;color:#e8eef5}
.code{font-size:2rem;letter-spacing:.14em;text-align:center;font-weight:700;padding:14px;margin:8px 0 16px}
.muted{font-size:.9rem;color:#9fb0c3}.status{margin-top:16px;padding:10px 12px;border-radius:8px;background:#0b1118;border:1px solid #263447}
</style></head><body><main><div class="brand-head"><img src="/icon.png" alt="NAS Agent Pro" width="32" height="32"><strong>NAS Agent Pro (2NAS)</strong></div>${body}</main>${script}</body></html>`;
  return new Response(html, { headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
    'content-security-policy': `default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'${redirectOrigin ? ` ${redirectOrigin}` : ''}; base-uri 'none'; frame-ancestors 'none'`,
  } });
}

const DefaultHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const oauth = env.OAUTH_PROVIDER;

    if (url.pathname === '/health' && request.method === 'GET') {
      const asked = url.searchParams.get('d');
      const state = await (await tunnel(env, asked !== null && DEVICE_ID.test(asked) ? asked : OWNER).fetch('https://tunnel/connected')).json<{ connected: boolean }>();
      return json({ ok: true, service: 'nas-agent-relay', deviceConnected: state.connected });
    }

    const maxDevices = numberVar(env.MAX_DEVICES, DEFAULT_MAX_DEVICES);

    // ---- operator: list and remove devices. Exists only when the operator set ADMIN_TOKEN_SHA256; the token is in no installer. ----
    if (url.pathname.startsWith('/admin/')) {
      if (!HEX64.test(env.ADMIN_TOKEN_SHA256 ?? '')) return json({ error: 'not found' }, 404);
      const source = await sourceOf(request);
      // Counted before the token is checked, and only on failure below, so guessing the operator token is throttled.
      if (!(await limitCall(env, `admin-fail:${source}`, 10, FAIL_WINDOW_MS, false))) return tooMany('too many failed attempts', 600);
      const offered = request.headers.get('authorization')?.startsWith('Bearer ') ? request.headers.get('authorization')!.slice(7) : '';
      if (!offered || !sameText(await sha256Hex(offered), env.ADMIN_TOKEN_SHA256!)) {
        await limitCall(env, `admin-fail:${source}`, 10, FAIL_WINDOW_MS);
        return json({ error: 'unauthorized' }, 401);
      }
      if (url.pathname === '/admin/devices' && request.method === 'GET') {
        return json(await registryCall<unknown>(env, { op: 'list', cursor: url.searchParams.get('cursor') ?? '' }));
      }
      if (url.pathname === '/admin/devices/remove' && request.method === 'POST') {
        const { deviceId: target, ban } = await request.json<{ deviceId?: string; ban?: boolean }>().catch(() => ({}) as { deviceId?: string; ban?: boolean });
        if (typeof target !== 'string' || !DEVICE_ID.test(target)) return json({ error: 'deviceId must be a 32-hex device id' }, 400);
        // Unless told otherwise the removal is also a ban: the device's key (the first and the current one) cannot enroll again. A new
        // key pair made on the same PC is a new device to the relay and is not covered; nothing on the relay's side can tell them apart.
        const record = await registryCall<DeviceRecord | null>(env, { op: 'get', id: target });
        const banned = ban === false || !record ? [] : [target, ...(record.publicKey ? [await deviceIdOf(record.publicKey)] : [])];
        if (banned.length) await registryCall(env, { op: 'ban', ids: banned });
        const outcome = await removeDevice(env, target);
        return json({ ...outcome, banned: banned.length > 0 }, outcome.removed ? 200 : 404);
      }
      if (url.pathname === '/admin/devices/unban' && request.method === 'POST') {
        const { deviceId: target } = await request.json<{ deviceId?: string }>().catch(() => ({}) as { deviceId?: string });
        if (typeof target !== 'string' || !DEVICE_ID.test(target)) return json({ error: 'deviceId must be a 32-hex device id' }, 400);
        return json(await registryCall<unknown>(env, { op: 'unban', ids: [target] }));
      }
      return json({ error: 'not found' }, 404);
    }

    // ---- enrollment, nas-agent.v2: open to any install, bounded by rate limits. The device proves it holds the key it registers. ----
    if (url.pathname === '/device/enroll/challenge' && request.method === 'POST') {
      if (env.OPEN_ENROLLMENT === 'off') return json({ error: 'enrollment is closed on this relay' }, 403);
      const source = await sourceOf(request);
      if (!(await limitCall(env, `challenge:${source}`, CHALLENGES_PER_IP_10MIN, FAIL_WINDOW_MS))) return tooMany('too many enrollment attempts from this network; try again later', 600);
      const { publicKey } = await request.json<{ publicKey?: string }>().catch(() => ({}) as { publicKey?: string });
      if (typeof publicKey !== 'string' || !PUBLIC_KEY.test(publicKey)) return json({ error: 'publicKey must be a raw Ed25519 public key in base64url' }, 400);
      const nonce = [...crypto.getRandomValues(new Uint8Array(32))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
      await limiter(env).fetch('https://tunnel/challenge', { method: 'POST', body: JSON.stringify({ op: 'create', nonce, publicKey, ttlMs: CHALLENGE_TTL_MS }) });
      return json({ nonce, expiresInSeconds: CHALLENGE_TTL_MS / 1000, origin: originOf(env, request) });
    }
    if (url.pathname === '/device/enroll' && request.method === 'POST') {
      if (env.OPEN_ENROLLMENT === 'off') return json({ error: 'enrollment is closed on this relay' }, 403);
      const body = await request.json<{ publicKey?: string; nonce?: string; signature?: string }>().catch(() => ({}) as { publicKey?: string; nonce?: string; signature?: string });
      const publicKey = String(body.publicKey ?? '');
      const nonce = String(body.nonce ?? '');
      if (!PUBLIC_KEY.test(publicKey) || !HEX64.test(nonce)) return json({ error: 'invalid public key or nonce' }, 400);
      // The challenge is removed by this read: it can be answered once, whatever the outcome.
      const challenge = await (await limiter(env).fetch('https://tunnel/challenge', { method: 'POST', body: JSON.stringify({ op: 'consume', nonce }) })).json<{ publicKey: string } | null>();
      if (!challenge || challenge.publicKey !== publicKey) return json({ error: 'the challenge is unknown, expired or already used' }, 401);
      const activeOrigin = originOf(env, request);
      if (!(await verifySignature(publicKey, enrollText(activeOrigin, nonce, publicKey), String(body.signature ?? '')))) return json({ error: 'the signature does not match the public key' }, 401);
      const deviceId = await deviceIdOf(publicKey);
      const already = await registryCall<DeviceRecord | null>(env, { op: 'get', id: deviceId });
      if (already) {
        // The same key enrolling again is a repeat of a finished enrollment, not a new device: it costs nothing and is not rate limited.
        return already.publicKey === publicKey ? json({ registered: true, deviceId, connectorUrl: `${activeOrigin}/mcp` }) : json({ error: 'this device id belongs to another key' }, 409);
      }
      // The slot is taken before the device is stored: each call checks and counts in one step, so enrollments arriving together cannot
      // all pass on the same free slot. A slot taken by an attempt that then fails stays taken, which only makes abuse cost more.
      const source = await sourceOf(request);
      const allowed = (await limitCall(env, `enroll-h:${source}`, numberVar(env.ENROLL_PER_IP_HOUR, DEFAULT_ENROLL_PER_IP_HOUR), HOUR_MS))
        && (await limitCall(env, `enroll-d:${source}`, numberVar(env.ENROLL_PER_IP_DAY, DEFAULT_ENROLL_PER_IP_DAY), 24 * HOUR_MS))
        && (await limitCall(env, 'enroll-all', numberVar(env.ENROLL_GLOBAL_HOUR, DEFAULT_ENROLL_GLOBAL_HOUR), HOUR_MS));
      if (!allowed) return tooMany('too many new devices from this network; try again later', 3600);
      const result = await registryCall<{ status: 'created' | 'exists' | 'conflict' | 'full' | 'banned' }>(env, { op: 'register-key', id: deviceId, publicKey, max: maxDevices, idleMs: Number.isFinite(Number(env.IDLE_EVICT_MINUTES)) && env.IDLE_EVICT_MINUTES !== undefined ? Math.max(0, Number(env.IDLE_EVICT_MINUTES)) * 60_000 : 24 * HOUR_MS });
      if (result.status === 'conflict') return json({ error: 'this device id belongs to another key' }, 409);
      if (result.status === 'banned') return json({ error: 'this device was removed by the relay operator' }, 403);
      if (result.status === 'full') return json({ error: 'this relay has reached its device limit' }, 507);
      return json({ registered: true, deviceId, connectorUrl: `${activeOrigin}/mcp` }, result.status === 'created' ? 201 : 200);
    }

    // ---- legacy enrollment (installers 0.2.x to 0.3.x): a shared key. Closed unless the operator keeps ENROLL_KEY_SHA256 set. ----
    if (url.pathname === '/device/register' && request.method === 'POST') {
      if (!HEX64.test(env.ENROLL_KEY_SHA256 ?? '')) return json({ error: 'enrollment is not enabled on this relay' }, 403);
      const source = await sourceOf(request);
      if (!(await limitCall(env, `register-fail:${source}`, 10, FAIL_WINDOW_MS, false))) return tooMany('too many failed attempts', 600);
      const body = await request.json<{ deviceId?: string; tokenSha256?: string; enroll?: string }>().catch(() => ({}) as { deviceId?: string; tokenSha256?: string; enroll?: string });
      if (!sameText(await sha256Hex(String(body.enroll ?? '')), env.ENROLL_KEY_SHA256!)) {
        await limitCall(env, `register-fail:${source}`, 10, FAIL_WINDOW_MS);
        return json({ error: 'unauthorized' }, 401);
      }
      if (!DEVICE_ID.test(String(body.deviceId ?? '')) || !HEX64.test(String(body.tokenSha256 ?? ''))) return json({ error: 'invalid device id or token hash' }, 400);
      const known = await registryCall<DeviceRecord | null>(env, { op: 'get', id: body.deviceId });
      if (!known && !(await limitCall(env, `register-h:${source}`, numberVar(env.ENROLL_PER_IP_HOUR, DEFAULT_ENROLL_PER_IP_HOUR), HOUR_MS))) return tooMany('too many new devices from this network; try again later', 3600);
      const result = await registryCall<{ status: 'created' | 'exists' | 'conflict' | 'full' }>(env, { op: 'register', id: body.deviceId, tokenSha256: body.tokenSha256, max: maxDevices });
      if (result.status === 'conflict') return json({ error: 'this device id is already registered with a different token' }, 409);
      if (result.status === 'full') return json({ error: 'device limit reached' }, 507);
      return json({ registered: true, connectorUrl: `${originOf(env, request)}/mcp` }, result.status === 'created' ? 201 : 200);
    }

    // ---- daemon side: authenticated with the device token or Ed25519 key signature ----
    if (url.pathname === '/device' || url.pathname.startsWith('/device/')) {
      // A PC whose clock is far off would otherwise see only "unauthorized" for ever. The relay's time is not a secret.
      const offered = readAssertion(request);
      if (offered && !withinClock(offered.timestamp)) return json({ error: 'clock_skew', error_description: 'The request time differs from the relay clock by more than two minutes. Set the clock of the PC.', relayTimeMs: Date.now() }, 401);
      const deviceId = await deviceOf(request, env);
      if (!deviceId) return json({ error: 'unauthorized' }, 401);
      if (url.pathname === '/device' && request.headers.get('upgrade')?.toLowerCase() === 'websocket') return tunnel(env, deviceId).fetch(request);
      if (url.pathname === '/device/status' && request.method === 'GET') {
        const state = await (await tunnel(env, deviceId).fetch('https://tunnel/connected')).json<{ connected: boolean }>();
        const grants = await listAllUserGrants(oauth, deviceId);
        const alias = deviceId === OWNER ? (await registryCall<{ alias: string | null }>(env, { op: 'alias-get' })).alias : undefined;
        const activeOrigin = originOf(env, request);
        return json({ deviceConnected: state.connected, grants: grants.length, origin: activeOrigin, connectorUrl: `${activeOrigin}/mcp`, ...(alias === undefined ? {} : { alias }) });
      }
      // The owner alias: only the owner's own token may read or change it. A device token, or an OAuth access token, is refused.
      if (url.pathname === '/device/alias') {
        if (deviceId !== OWNER) return json({ error: 'only the owner device can manage the alias' }, 403);
        if (request.method === 'GET') return json(await registryCall<{ alias: string | null }>(env, { op: 'alias-get' }));
        if (request.method !== 'POST') return json({ error: 'not found' }, 404);
        const { deviceId: target } = await request.json<{ deviceId?: string | null }>().catch(() => ({}) as { deviceId?: string | null });
        if (target === null) return json(await registryCall<{ alias: string | null }>(env, { op: 'alias-set', target: null }));
        if (typeof target !== 'string' || !DEVICE_ID.test(target)) return json({ error: 'deviceId must be a registered 32-hex device id, or null to clear' }, 400);
        if (!(await registryCall<unknown>(env, { op: 'get', id: target }))) return json({ error: 'that device is not registered' }, 404);
        return json(await registryCall<{ alias: string | null }>(env, { op: 'alias-set', target }));
      }
      if (url.pathname === '/device/approve' && request.method === 'POST') {
        const { code } = await request.json<{ code?: string }>();
        const normalized = String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (normalized.length !== 8) return json({ error: 'invalid code' }, 400);
        const outcome = await pendingCall<{ locked: true } | { pending: Pending | null }>(env, { op: 'approve', code: normalized, deviceId });
        if ('locked' in outcome) return json({ error: 'too many wrong codes; try again in ten minutes' }, 429, { 'retry-after': '600' });
        if (!outcome.pending) return json({ error: 'code not found or expired' }, 404);
        return json({ approved: true, client: outcome.pending.clientName, redirectHost: outcome.pending.redirectHost });
      }
      if (url.pathname === '/device/unregister' && request.method === 'POST') {
        if (deviceId === OWNER) return json({ error: 'the owner device cannot be unregistered' }, 400);
        const outcome = await removeDevice(env, deviceId);
        return json({ unregistered: true, revoked: outcome.revoked });
      }
      // Key rotation: the request is signed by the current key, and the new key signs a proof that it exists and belongs to this device.
      if (url.pathname === '/device/rotate' && request.method === 'POST') {
        const current = await registryCall<DeviceRecord | null>(env, { op: 'get', id: deviceId });
        if (!current?.publicKey) return json({ error: 'only a device enrolled with a key pair can rotate its key' }, 400);
        const { newPublicKey, proof } = await request.json<{ newPublicKey?: string; proof?: string }>().catch(() => ({}) as { newPublicKey?: string; proof?: string });
        if (typeof newPublicKey !== 'string' || !PUBLIC_KEY.test(newPublicKey) || newPublicKey === current.publicKey) return json({ error: 'newPublicKey must be a different raw Ed25519 public key in base64url' }, 400);
        if (!(await verifySignature(newPublicKey, rotationText(originOf(env, request), deviceId, newPublicKey), String(proof ?? '')))) return json({ error: 'the proof does not match the new key' }, 401);
        await registryCall(env, { op: 'rotate', id: deviceId, publicKey: newPublicKey });
        // Connections opened with the old key end now; the device reconnects with the new one.
        await tunnel(env, deviceId).fetch('https://tunnel/disconnect', { method: 'POST' });
        return json({ rotated: true });
      }
      if (url.pathname === '/device/revoke' && request.method === 'POST') {
        // The cutoff lives in the device's Durable Object, which is strongly consistent: every token issued before it stops working
        // at once. Deleting the KV grant records is cleanup; KV listing can lag behind a grant created seconds ago.
        const cutoff = await (await tunnel(env, deviceId).fetch('https://tunnel/revoke', { method: 'POST' })).json<{ revokedBefore: number }>();
        const grants = await listAllUserGrants(oauth, deviceId);
        for (const grant of grants) await oauth.revokeGrant(grant.id, deviceId);
        return json({ revoked: grants.length, revokedBefore: new Date(cutoff.revokedBefore).toISOString() });
      }
      return json({ error: 'not found' }, 404);
    }

    // ---- browser side: the OAuth authorization page ----
    if (url.pathname === '/authorize' && request.method === 'GET') {
      let authRequest: AuthRequest;
      try { authRequest = await oauth.parseAuthRequest(request); }
      catch (error) {
        const description = error instanceof Error && 'description' in error ? String(error.description) : '';
        const known: Record<string, string> = {
          'client_id is required': 'missing_client_id',
          'Invalid client_id': 'invalid_client_id',
          'Invalid redirect URI': 'invalid_redirect_uri',
          'Authorization request was sent to an unconfigured endpoint': 'unexpected_endpoint',
        };
        console.warn('oauth_authorize_rejected', {
          reason: known[description] ?? 'other_validation_error',
          clientIdFormat: url.searchParams.get('client_id')?.startsWith('https://') ? 'https_metadata' : 'opaque_or_missing',
        });
        return page('طلب غير صالح', '<h1>طلب التفويض غير صالح</h1><p>أعد المحاولة من التطبيق الذي تريد ربطه.</p>');
      }
      const client = await oauth.lookupClient(authRequest.clientId);
      let redirectUrl: URL | undefined;
      try { redirectUrl = new URL(authRequest.redirectUri); } catch { redirectUrl = undefined; }
      const redirectHost = redirectUrl?.hostname.toLowerCase() ?? '';
      const isLoopback = redirectHost === 'localhost' || redirectHost === '127.0.0.1' || redirectHost === '[::1]';
      const schemeOk = Boolean(redirectUrl && (redirectUrl.protocol === 'https:' || (isLoopback && redirectUrl.protocol === 'http:')));
      const allowedHosts = env.ALLOWED_REDIRECT_HOSTS.split(',').map((entry) => entry.trim().toLowerCase()).filter(Boolean);
      if (!client || !redirectUrl || !redirectHost || !schemeOk || !allowedHosts.includes(redirectHost)) {
        return page('عميل غير مسموح', `<h1>هذا العميل غير مسموح</h1><p>عنوان الإرجاع <span class="ltr">${escapeHtml(redirectHost || '?')}</span> خارج القائمة المعتمدة.</p>`);
      }
      const id = [...crypto.getRandomValues(new Uint8Array(24))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
      const code = newCode();
      const clientName = String(client.clientName ?? 'MCP client').slice(0, 80);
      const pending: Pending = { request: authRequest, code, clientName, redirectHost, status: 'pending' };
      await pendingCall(env, { op: 'create', id, code: code.replace('-', ''), record: pending });
      const reply = page('ربط NAS Agent Pro', `
<h1>ربط ${escapeHtml(clientName)} مع NAS Agent Pro</h1>
<p>وافق على هذا الطلب من حاسوبك فقط إذا كنت أنت من بدأ الربط الآن. عنوان الإرجاع: <span class="ltr">${escapeHtml(redirectHost)}</span></p>
<p>رمز الموافقة:</p>
<div class="code ltr" aria-label="رمز الموافقة">${code}</div>
<p>افتح تطبيق NAS Agent Pro على حاسوبك، وأدخل الرمز في شاشة «ربط ChatGPT» ثم اضغط «موافقة».</p>
<p class="muted">ينتهي الرمز خلال عشر دقائق. لا تُدخل أي كلمة مرور في هذه الصفحة.</p>
<div class="status" role="status" aria-live="polite" id="status">بانتظار الموافقة من الحاسوب…</div>
<form method="post" action="/authorize/complete" id="done"></form>`,
`<script>
(function(){var s=document.getElementById('status');var n=0;
function tick(){n++;if(n>290){s.textContent='انتهت المهلة. أعد المحاولة من التطبيق.';return;}
fetch('/authorize/status',{credentials:'same-origin',cache:'no-store'}).then(function(r){return r.json()}).then(function(d){
if(d.status==='approved'){s.textContent='تمت الموافقة. جارٍ الإكمال…';document.getElementById('done').submit();}
else if(d.status==='expired'){s.textContent='انتهت المهلة. أعد المحاولة من التطبيق.';}
else setTimeout(tick,2000);}).catch(function(){setTimeout(tick,4000)});}
setTimeout(tick,2000);})();
</script>`, redirectUrl.origin);
      reply.headers.append('set-cookie', `__Host-nas_auth=${id}; Path=/; Max-Age=${PENDING_TTL_SECONDS}; HttpOnly; Secure; SameSite=Lax`);
      return reply;
    }

    if (url.pathname === '/authorize/status' && request.method === 'GET') {
      const id = cookie(request, '__Host-nas_auth');
      const pending = id && /^[a-f0-9]{48}$/.test(id) ? await pendingCall<Pending | null>(env, { op: 'get', id }) : null;
      return json({ status: pending ? pending.status : 'expired' });
    }

    if (url.pathname === '/authorize/complete' && request.method === 'POST') {
      // Only the browser that opened the page holds the cookie, and the record is single use.
      const id = cookie(request, '__Host-nas_auth');
      // consume returns the record only if it was approved, and removes it in the same step.
      const pending = id && /^[a-f0-9]{48}$/.test(id) ? await pendingCall<Pending | null>(env, { op: 'consume', id }) : null;
      if (!id || !pending) {
        return page('غير مكتمل', '<h1>لم تكتمل الموافقة</h1><p>لم يُوافَق على هذا الطلب من الحاسوب، أو انتهت مهلته.</p>');
      }
      const deviceId = pending.deviceId ?? OWNER;
      const { redirectTo } = await oauth.completeAuthorization({
        request: pending.request, userId: deviceId, metadata: { client: pending.clientName, approvedAt: new Date().toISOString() },
        scope: pending.request.scope, props: { userId: deviceId, deviceId, issuedAt: Date.now() },
      });
      return new Response(null, { status: 302, headers: {
        location: redirectTo, 'set-cookie': '__Host-nas_auth=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax' } });
    }

    const portalReply = await handlePortal(request, env, originOf(env, request));
    if (portalReply) return portalReply;
    return json({ error: 'not found' }, 404);
  },
};

/** Reached only with a valid OAuth access token; the provider has already rejected everything else with 401. */
const ApiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext & { props?: { userId?: string; deviceId?: string; issuedAt?: number } }): Promise<Response> {
    const deviceId = ctx.props?.deviceId ?? ctx.props?.userId ?? '';
    if (deviceId !== OWNER && !(DEVICE_ID.test(deviceId) && (await registryCall<unknown>(env, { op: 'get', id: deviceId })))) return json({ error: 'forbidden' }, 403);
    if (request.method !== 'POST') return json({ error: 'Only POST is supported on this endpoint' }, 405, { allow: 'POST' });
    const body = await request.text();
    if (body.length > MAX_BODY_BYTES) return json({ error: 'request too large' }, 413);
    // Owner alias: a grant the owner already holds is served by the device the owner named, with no new authorization. Only owner grants are
    // affected, and the owner's own revocation still applies to them (it lives in the owner's object, not the target's).
    let served = deviceId;
    let route = deviceId === OWNER ? 'owner' : 'device';
    if (deviceId === OWNER) {
      const alias = (await registryCall<{ alias: string | null }>(env, { op: 'alias-get' })).alias;
      if (alias && DEVICE_ID.test(alias)) {
        const issued = Number(ctx.props?.issuedAt ?? 0);
        const { revokedBefore } = await (await tunnel(env).fetch('https://tunnel/revocation')).json<{ revokedBefore: number }>();
        if (!issued || issued <= revokedBefore) return json({ error: 'invalid_token', error_description: 'This authorization was revoked' }, 401, { 'www-authenticate': 'Bearer error="invalid_token"' });
        const target = await (await tunnel(env, alias).fetch('https://tunnel/connected')).json<{ connected: boolean }>();
        // An offline target must not take the owner's connectors down with it: the owner PC answers, and the reply says so.
        if (target.connected) { served = alias; route = 'alias'; } else route = 'owner-fallback';
      }
    }
    const headers: Record<string, string> = {
      'x-mcp-protocol-version': request.headers.get('mcp-protocol-version') ?? '',
      'x-grant-issued': String(ctx.props?.issuedAt ?? 0),
    };
    if (route === 'alias') headers['x-nas-owner-alias'] = '1';
    const contentType = request.headers.get('content-type');
    if (contentType !== null) headers['x-mcp-content-type'] = contentType;
    const mcpMethod = request.headers.get('mcp-method');
    if (mcpMethod !== null) headers['x-mcp-method'] = mcpMethod;
    const mcpName = request.headers.get('mcp-name');
    if (mcpName !== null) headers['x-mcp-name'] = mcpName;
    const reply = await tunnel(env, served).fetch('https://tunnel/rpc', { method: 'POST', body, headers });
    const marked = new Response(reply.body, reply);
    marked.headers.set('x-nas-route', route);
    return marked;
  },
};

interface RpcResult { type: 'rpc_result'; id: string; status: number; contentType: string; body: string }

/** Holds the daemon's single outbound WebSocket and pairs each forwarded request with its answer. */
export class DeviceTunnel extends DurableObject<Env> {
  private readonly waiting = new Map<string, { socket: WebSocket; resolve: (result: RpcResult | null) => void }>();
  private readonly oauthStore: OAuthStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.oauthStore = new OAuthStore(ctx.storage.sql);
  }

  private activeSocket(): WebSocket | undefined {
    const sockets = this.ctx.getWebSockets();
    for (let i = sockets.length - 1; i >= 0; i -= 1) {
      if (sockets[i]!.readyState === WebSocket.OPEN) return sockets[i];
    }
    return undefined;
  }

  private failSocket(socket: WebSocket, status: number, message: string): void {
    const body = JSON.stringify({ error: message });
    for (const [id, entry] of this.waiting) {
      if (entry.socket !== socket) continue;
      this.waiting.delete(id);
      entry.resolve({ type: 'rpc_result', id, status, contentType: 'application/json', body });
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/kv' && request.method === 'POST') {
      const { status, body } = this.oauthStore.handle(await request.json<StoreRequest>());
      return json(body, status);
    }
    if (url.pathname === '/device') {
      const pair = new WebSocketPair();
      for (const old of this.ctx.getWebSockets()) {
        this.failSocket(old, 503, 'The NAS Agent PC connection was replaced.');
        try { old.close(4000, 'replaced by a newer connection'); } catch { /* already closing */ }
      }
      this.ctx.acceptWebSocket(pair[1]);
      const offered = (request.headers.get('sec-websocket-protocol') ?? '').split(',').map((entry) => entry.trim());
      return new Response(null, { status: 101, webSocket: pair[0], headers: { 'sec-websocket-protocol': offered.includes(PROTOCOL_V2) ? PROTOCOL_V2 : SUBPROTOCOL } });
    }
    if (url.pathname === '/connected') return json({ connected: Boolean(this.activeSocket()) });
    if (url.pathname === '/disconnect' && request.method === 'POST') {
      for (const socket of this.ctx.getWebSockets()) {
        this.failSocket(socket, 503, 'The NAS Agent PC connection was ended by the relay.');
        try { socket.close(4001, 'credential changed or device removed'); } catch { /* already closing */ }
      }
      return json({ disconnected: true });
    }
    // Replay protection for signed requests: a nonce is accepted once. Entries are kept as long as a timestamp can still be valid.
    if (url.pathname === '/nonce' && request.method === 'POST') {
      const { nonce } = await request.json<{ nonce?: string }>();
      if (!nonce || !/^[a-f0-9]{32}$/.test(nonce)) return json({ fresh: false });
      const key = `rn:${nonce}`;
      if (await this.ctx.storage.get<number>(key)) return json({ fresh: false });
      await this.ctx.storage.put(key, Date.now() + 2 * CLOCK_SKEW_MS + 60_000);
      await this.sweepLater();
      return json({ fresh: true });
    }
    // Sliding-window counters for rate limits (hub only). A refused event is not recorded, so a blocked source cannot extend its own block.
    if (url.pathname === '/limit' && request.method === 'POST') {
      const { key, limit, windowMs, count } = await request.json<{ key: string; limit: number; windowMs: number; count: boolean }>();
      const now = Date.now();
      const entry = await this.ctx.storage.get<{ at: number[]; until: number }>(`rl:${key}`);
      const recent = (entry?.at ?? []).filter((at) => at > now - windowMs);
      const allowed = recent.length < limit;
      if (allowed && count) {
        await this.ctx.storage.put(`rl:${key}`, { at: [...recent, now].slice(-1000), until: now + windowMs });
        await this.sweepLater();
      }
      return json({ allowed });
    }
    // Enrollment challenges (hub only): made for one public key, removed by the first attempt to answer them.
    if (url.pathname === '/challenge' && request.method === 'POST') {
      const body = await request.json<{ op: string; nonce?: string; publicKey?: string; ttlMs?: number }>();
      const key = `en:${body.nonce ?? ''}`;
      if (body.op === 'create' && body.nonce && body.publicKey && body.ttlMs) {
        await this.ctx.storage.put(key, { publicKey: body.publicKey, until: Date.now() + body.ttlMs });
        await this.sweepLater();
        return json(true);
      }
      if (body.op === 'consume' && body.nonce) {
        const entry = await this.ctx.storage.get<{ publicKey: string; until: number }>(key);
        if (!entry) return json(null);
        await this.ctx.storage.delete(key);
        return json(entry.until >= Date.now() ? { publicKey: entry.publicKey } : null);
      }
      return json(null);
    }
    if (url.pathname === '/registry' && request.method === 'POST') {
      const body = await request.json<{ op: string; id?: string; ids?: string[]; tokenSha256?: string; publicKey?: string; target?: string | null; max?: number; idleMs?: number; cursor?: string }>();
      if (body.op === 'ban' && body.ids) { await this.ctx.storage.put(Object.fromEntries(body.ids.map((id) => [`ban:${id}`, Date.now()]))); return json({ banned: body.ids.length }); }
      if (body.op === 'unban' && body.ids) { return json({ unbanned: await this.ctx.storage.delete(body.ids.map((id) => `ban:${id}`)) }); }

      // The operator's list: ids, how each device proves itself, and when it enrolled. Never a key or a token hash.
      if (body.op === 'list') {
        const page = await this.ctx.storage.list<{ tokenSha256?: string; publicKey?: string; createdAt: number; rotatedAt?: number }>({ prefix: 'dev:', limit: 200, ...(body.cursor ? { startAfter: `dev:${body.cursor}` } : {}) });
        const devices = [...page].map(([key, value]) => ({ deviceId: key.slice(4), credential: value.publicKey ? 'key-pair' : 'legacy-token', createdAt: new Date(value.createdAt).toISOString(), ...(value.rotatedAt ? { rotatedAt: new Date(value.rotatedAt).toISOString() } : {}) }));
        return json({ total: (await this.ctx.storage.get<number>('devcount')) ?? 0, devices, ...(devices.length === 200 ? { nextCursor: devices[199]!.deviceId } : {}) });
      }
      // The owner alias: where the owner's own grants are served. Kept beside the device registry, in the strongly consistent hub.
      if (body.op === 'alias-get') return json({ alias: (await this.ctx.storage.get<string>('alias:owner')) ?? null });
      if (body.op === 'alias-set') {
        if (body.target) await this.ctx.storage.put('alias:owner', body.target); else await this.ctx.storage.delete('alias:owner');
        return json({ alias: body.target || null });
      }
      if (!body.id) return json(null);
      const key = `dev:${body.id}`;
      const known = await this.ctx.storage.get<{ tokenSha256?: string; publicKey?: string; createdAt: number; rotatedAt?: number }>(key);
      if (body.op === 'get') return json(known ? { ...(known.tokenSha256 ? { tokenSha256: known.tokenSha256 } : {}), ...(known.publicKey ? { publicKey: known.publicKey } : {}) } : null);
      if (body.op === 'remove') {
        if (!known) return json({ removed: false });
        await this.ctx.storage.delete(key);
        await this.ctx.storage.put('devcount', Math.max(0, ((await this.ctx.storage.get<number>('devcount')) ?? 1) - 1));
        return json({ removed: true });
      }
      const max = Number.isInteger(body.max) && body.max! > 0 ? body.max! : DEFAULT_MAX_DEVICES;
      if (body.op === 'register' && body.tokenSha256) {
        if (known) return json({ status: known.tokenSha256 === body.tokenSha256 ? 'exists' : 'conflict' });
        const count = (await this.ctx.storage.get<number>('devcount')) ?? 0;
        if (count >= max) return json({ status: 'full' });
        await this.ctx.storage.put({ [key]: { tokenSha256: body.tokenSha256, createdAt: Date.now() }, devcount: count + 1 });
        return json({ status: 'created' });
      }
      if (body.op === 'register-key' && body.publicKey) {
        if (known) return json({ status: known.publicKey === body.publicKey ? 'exists' : 'conflict' });
        if (await this.ctx.storage.get<number>(`ban:${body.id}`)) return json({ status: 'banned' });
        let count = (await this.ctx.storage.get<number>('devcount')) ?? 0;
        // At capacity, devices that enrolled more than a day ago and never linked a connector make room, oldest first. Without this,
        // anyone could fill the relay with idle enrollments and shut out every new user. A linked device is never evicted.
        if (count >= max) count -= await this.evictIdle(25, body.idleMs ?? 24 * HOUR_MS);
        if (count >= max) return json({ status: 'full' });
        await this.ctx.storage.put({ [key]: { publicKey: body.publicKey, createdAt: Date.now() }, devcount: count + 1 });
        return json({ status: 'created' });
      }
      if (body.op === 'rotate' && body.publicKey) {
        if (!known?.publicKey) return json({ rotated: false });
        await this.ctx.storage.put(key, { ...known, publicKey: body.publicKey, rotatedAt: Date.now() });
        return json({ rotated: true });
      }
      return json(null);
    }
    if (url.pathname === '/pending' && request.method === 'POST') {
      const body = await request.json<{ op: string; id?: string; code?: string; record?: Pending; deviceId?: string }>();
      /** Failed approval attempts in a sliding window, per device and overall: the code is short, so guessing must be throttled. */
      const failures = async (key: string): Promise<number[]> => ((await this.ctx.storage.get<number[]>(key)) ?? []).filter((at) => at > Date.now() - FAIL_WINDOW_MS);
      const load = async (id: string | undefined): Promise<{ record: Pending; expires: number } | undefined> => {
        const entry = id ? await this.ctx.storage.get<{ record: Pending; expires: number }>(`p:${id}`) : undefined;
        if (entry && entry.expires < Date.now()) { await this.ctx.storage.delete([`p:${id}`, `c:${entry.record.code.replace('-', '')}`]); return undefined; }
        return entry;
      };
      if (body.op === 'create' && body.id && body.code && body.record) {
        await this.ctx.storage.put({ [`p:${body.id}`]: { record: body.record, expires: Date.now() + PENDING_TTL_SECONDS * 1000 }, [`c:${body.code}`]: body.id });
        await this.sweepLater();
        return json(true);
      }
      if (body.op === 'get') return json((await load(body.id))?.record ?? null);
      if (body.op === 'approve') {
        // Wrong codes are counted per device only. A count shared by all devices let a few of them lock approvals for everyone; with
        // enrollment rate limited, five tries per device in ten minutes against a 40-bit code that lives ten minutes is negligible.
        const who = body.deviceId ?? OWNER;
        const mine = await failures(`f:${who}`);
        if (mine.length >= DEVICE_FAIL_LIMIT) return json({ locked: true });
        const id = body.code ? await this.ctx.storage.get<string>(`c:${body.code}`) : undefined;
        const entry = await load(id);
        if (!id || !entry) {
          await this.ctx.storage.put({ [`f:${who}`]: [...mine, Date.now()] });
          return json({ pending: null });
        }
        entry.record.status = 'approved';
        entry.record.deviceId = who;
        await this.ctx.storage.put({ [`p:${id}`]: entry, [`f:${who}`]: [] });
        // The registry lives in this same object: the device is now linked, so it is safe from eviction at capacity.
        const linked = who === OWNER ? undefined : await this.ctx.storage.get<Record<string, unknown>>(`dev:${who}`);
        if (linked && !linked.linkedAt) await this.ctx.storage.put(`dev:${who}`, { ...linked, linkedAt: Date.now() });
        return json({ pending: entry.record });
      }
      if (body.op === 'consume') {
        const entry = await load(body.id);
        if (!entry || entry.record.status !== 'approved') return json(null);
        await this.ctx.storage.delete([`p:${body.id}`, `c:${entry.record.code.replace('-', '')}`]);
        return json(entry.record);
      }
      return json(null);
    }
    if (url.pathname === '/revocation' && request.method === 'GET') return json({ revokedBefore: (await this.ctx.storage.get<number>('revokedBefore')) ?? 0 });
    if (url.pathname === '/revoke' && request.method === 'POST') {
      const revokedBefore = Date.now();
      await this.ctx.storage.put('revokedBefore', revokedBefore);
      return json({ revokedBefore });
    }
    if (url.pathname === '/rpc' && request.method === 'POST') {
      // A grant without an issue time, or one issued at or before the last revocation, is dead.
      // For an owner-aliased call, ApiHandler already verified the owner's revocation cutoff before forwarding to the target device.
      const issued = Number(request.headers.get('x-grant-issued') ?? 0);
      if (!issued) return json({ error: 'invalid_token', error_description: 'This authorization was revoked' }, 401, { 'www-authenticate': 'Bearer error="invalid_token"' });
      if (request.headers.get('x-nas-owner-alias') !== '1') {
        const revokedBefore = (await this.ctx.storage.get<number>('revokedBefore')) ?? 0;
        if (issued <= revokedBefore) return json({ error: 'invalid_token', error_description: 'This authorization was revoked' }, 401, { 'www-authenticate': 'Bearer error="invalid_token"' });
      }
      const socket = this.activeSocket();
      if (!socket) return json({ error: 'The NAS Agent PC is offline or its daemon is not running.' }, 503, { 'retry-after': '30' });
      const id = crypto.randomUUID();
      const body = await request.text();
      const payload: Record<string, unknown> = {
        type: 'rpc', id, body,
        protocolVersion: request.headers.get('x-mcp-protocol-version') || undefined,
      };
      if (request.headers.has('x-mcp-content-type')) payload.contentType = request.headers.get('x-mcp-content-type')!;
      if (request.headers.has('x-mcp-method')) payload.mcpMethod = request.headers.get('x-mcp-method')!;
      if (request.headers.has('x-mcp-name')) payload.mcpName = request.headers.get('x-mcp-name')!;
      const result = await new Promise<RpcResult | null>((resolve) => {
        const timer = setTimeout(() => { this.waiting.delete(id); resolve(null); }, 25_000);
        this.waiting.set(id, {
          socket,
          resolve: (value) => { clearTimeout(timer); this.waiting.delete(id); resolve(value); },
        });
        try {
          socket.send(JSON.stringify(payload));
        } catch {
          clearTimeout(timer);
          this.waiting.delete(id);
          resolve({ type: 'rpc_result', id, status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'The NAS Agent PC is offline or disconnected.' }) });
        }
      });
      if (!result) return json({ error: 'The NAS Agent PC did not answer in time.' }, 504);
      const replyHeaders: Record<string, string> = { 'content-type': result.contentType, 'cache-control': 'no-store' };
      if (result.status === 503) replyHeaders['retry-after'] = '5';
      return new Response(result.body, { status: result.status, headers: replyHeaders });
    }
    return json({ error: 'not found' }, 404);
  }

  /** Removes up to `most` devices that enrolled longer ago than `idleMs` and never linked a connector, oldest first. Returns how many went. */
  private async evictIdle(most: number, idleMs: number): Promise<number> {
    const cutoff = Date.now() - idleMs;
    const all = await this.ctx.storage.list<{ createdAt: number; linkedAt?: number; tokenSha256?: string }>({ prefix: 'dev:' });
    // Token devices from earlier versions are left alone: they have no way to enroll again by themselves.
    const idle = [...all].filter(([, value]) => !value.linkedAt && !value.tokenSha256 && value.createdAt <= cutoff).sort((a, b) => a[1].createdAt - b[1].createdAt).slice(0, most).map(([key]) => key);
    if (idle.length === 0) return 0;
    await this.ctx.storage.delete(idle);
    await this.ctx.storage.put('devcount', Math.max(0, ((await this.ctx.storage.get<number>('devcount')) ?? idle.length) - idle.length));
    return idle.length;
  }

  /** Expired nonces, challenges and rate-limit windows are removed by an hourly alarm, set when the first of them is written. */
  private async sweepLater(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + HOUR_MS);
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    let left = 0;
    for (const prefix of ['rn:', 'en:', 'rl:']) {
      const entries = await this.ctx.storage.list<number | { until: number }>({ prefix, limit: 1000 });
      const expired = [...entries].filter(([, value]) => (typeof value === 'number' ? value : value.until) < now).map(([key]) => key);
      left += entries.size - expired.length;
      if (entries.size === 1000) left += 1;
      for (let index = 0; index < expired.length; index += 128) await this.ctx.storage.delete(expired.slice(index, index + 128));
    }
    const pendingEntries = await this.ctx.storage.list<{ record?: Pending; expires?: number }>({ prefix: 'p:', limit: 1000 });
    const expiredPending: string[] = [];
    const livePendingIds = new Set<string>();
    for (const [key, value] of pendingEntries) {
      if (!value || typeof value.expires !== 'number' || value.expires < now) {
        expiredPending.push(key);
        const codeKey = value?.record?.code ? `c:${value.record.code.replace('-', '')}` : '';
        if (codeKey) expiredPending.push(codeKey);
      } else {
        livePendingIds.add(key.slice(2));
      }
    }
    left += livePendingIds.size;
    if (pendingEntries.size === 1000) left += 1;
    for (let index = 0; index < expiredPending.length; index += 128) await this.ctx.storage.delete(expiredPending.slice(index, index + 128));
    const codeEntries = await this.ctx.storage.list<string>({ prefix: 'c:', limit: 1000 });
    const orphanCodes: string[] = [];
    for (const [key, id] of codeEntries) {
      if (typeof id !== 'string' || (!livePendingIds.has(id) && (pendingEntries.size < 1000 || !(await this.ctx.storage.get(`p:${id}`))))) {
        orphanCodes.push(key);
      }
    }
    if (codeEntries.size === 1000) left += 1;
    for (let index = 0; index < orphanCodes.length; index += 128) await this.ctx.storage.delete(orphanCodes.slice(index, index + 128));
    if (left > 0) await this.ctx.storage.setAlarm(now + HOUR_MS);
  }

  webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): void {
    if (typeof raw !== 'string') return;
    if (raw === 'ping') { try { socket.send('pong'); } catch { /* socket already closed */ } return; }
    let message: RpcResult;
    try { message = JSON.parse(raw) as RpcResult; } catch { return; }
    if (message.type !== 'rpc_result' || typeof message.id !== 'string' || typeof message.body !== 'string') return;
    this.waiting.get(message.id)?.resolve({ ...message, status: Number(message.status) || 502, contentType: String(message.contentType || 'application/json') });
  }

  webSocketClose(socket: WebSocket): void {
    this.failSocket(socket, 503, 'The NAS Agent PC disconnected.');
    try { socket.close(1000, 'closed'); } catch { /* already closed */ }
  }

  webSocketError(socket: WebSocket): void {
    this.failSocket(socket, 503, 'The NAS Agent PC connection failed.');
    try { socket.close(1011, 'socket error'); } catch { /* already closed */ }
  }
}

const providers = new Map<string, OAuthProvider>();
const providerFor = (env: Env, request: Request): OAuthProvider => {
  const origin = originOf(env, request);
  let found = providers.get(origin);
  if (!found) {
    found = new OAuthProvider({
      apiRoute: '/mcp',
      apiHandler: ApiHandler as never,
      defaultHandler: DefaultHandler as never,
      authorizeEndpoint: '/authorize',
      tokenEndpoint: '/token',
      clientRegistrationEndpoint: '/register',
      scopesSupported: ['mcp:use'],
      requiredScopes: ['mcp:use'],
      resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin], resource_name: 'NAS Agent Pro (2NAS)' },
    });
    providers.set(origin, found);
  }
  return found;
};

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> =>
    providerFor(env, request).fetch(request, { ...env, OAUTH_KV: durableKv(env) as unknown as KVNamespace }, ctx),
};
