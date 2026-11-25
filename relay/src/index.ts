import OAuthProvider, { type AuthRequest, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { DurableObject } from 'cloudflare:workers';
import { DurableKv, OAuthStore, type StoreRequest, type StoreResponse } from './oauth-store';

/** Must match the deployed origin; OAuth metadata is derived from it. */
const PUBLIC_ORIGIN = 'https://nas-agent-relay.sufianaser.workers.dev';
const OWNER = 'owner';
const SUBPROTOCOL = 'nas-agent.v1';
const PENDING_TTL_SECONDS = 600;
const MAX_BODY_BYTES = 256_000;

interface Env {
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  TUNNEL: DurableObjectNamespace<DeviceTunnel>;
  DEVICE_TOKEN_SHA256: string;
  ALLOWED_REDIRECT_HOSTS: string;
}

interface Pending { request: AuthRequest; code: string; clientName: string; redirectHost: string; status: 'pending' | 'approved' }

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

/** The daemon proves itself with its device token: a bearer header for HTTPS calls, a subprotocol entry for the WebSocket. */
async function isDevice(request: Request, env: Env): Promise<boolean> {
  if (!/^[a-f0-9]{64}$/.test(env.DEVICE_TOKEN_SHA256 ?? '')) return false;
  const bearer = request.headers.get('authorization');
  let token = bearer?.startsWith('Bearer ') ? bearer.slice(7) : '';
  if (!token) {
    const offered = (request.headers.get('sec-websocket-protocol') ?? '').split(',').map((entry) => entry.trim());
    token = offered.find((entry) => entry.startsWith('token.'))?.slice(6) ?? '';
  }
  if (!/^[a-f0-9]{64}$/.test(token)) return false;
  return sameText(await sha256Hex(token), env.DEVICE_TOKEN_SHA256);
}

const tunnel = (env: Env): DurableObjectStub<DeviceTunnel> => env.TUNNEL.get(env.TUNNEL.idFromName(OWNER));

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
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:dark}*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1118;color:#e8eef5;font:16px/1.7 system-ui,"Segoe UI",Tahoma,sans-serif;padding:24px}
main{width:100%;max-width:520px;background:#121b26;border:1px solid #263447;border-radius:14px;padding:28px}
h1{font-size:1.3rem;margin:0 0 12px}p{margin:0 0 12px;color:#c3cfdc}
code,.ltr{direction:ltr;unicode-bidi:isolate;font-family:ui-monospace,Consolas,monospace}
code{display:block;background:#0b1118;border:1px solid #263447;border-radius:8px;padding:10px 12px;overflow-wrap:anywhere;text-align:left;color:#e8eef5}
.code{font-size:2rem;letter-spacing:.14em;text-align:center;font-weight:700;padding:14px;margin:8px 0 16px}
.muted{font-size:.9rem;color:#9fb0c3}.status{margin-top:16px;padding:10px 12px;border-radius:8px;background:#0b1118;border:1px solid #263447}
</style></head><body><main>${body}</main>${script}</body></html>`;
  return new Response(html, { headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
    'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'${redirectOrigin ? ` ${redirectOrigin}` : ''}; base-uri 'none'; frame-ancestors 'none'`,
  } });
}

const DefaultHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const oauth = env.OAUTH_PROVIDER;

    if (url.pathname === '/health' && request.method === 'GET') {
      const state = await (await tunnel(env).fetch('https://tunnel/connected')).json<{ connected: boolean }>();
      return json({ ok: true, service: 'nas-agent-relay', deviceConnected: state.connected });
    }

    // ---- daemon side: authenticated with the device token ----
    if (url.pathname.startsWith('/device')) {
      if (!(await isDevice(request, env))) return json({ error: 'unauthorized' }, 401);
      if (url.pathname === '/device' && request.headers.get('upgrade')?.toLowerCase() === 'websocket') return tunnel(env).fetch(request);
      if (url.pathname === '/device/status' && request.method === 'GET') {
        const state = await (await tunnel(env).fetch('https://tunnel/connected')).json<{ connected: boolean }>();
        const grants = await oauth.listUserGrants(OWNER);
        return json({ deviceConnected: state.connected, grants: grants.items.length, origin: PUBLIC_ORIGIN });
      }
      if (url.pathname === '/device/approve' && request.method === 'POST') {
        const { code } = await request.json<{ code?: string }>();
        const normalized = String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (normalized.length !== 8) return json({ error: 'invalid code' }, 400);
        const pending = await pendingCall<Pending | null>(env, { op: 'approve', code: normalized });
        if (!pending) return json({ error: 'code not found or expired' }, 404);
        return json({ approved: true, client: pending.clientName, redirectHost: pending.redirectHost });
      }
      if (url.pathname === '/device/revoke' && request.method === 'POST') {
        // The cutoff lives in the Durable Object, which is strongly consistent: every token issued before it stops working
        // at once. Deleting the KV grant records is cleanup; KV listing can lag behind a grant created seconds ago.
        const cutoff = await (await tunnel(env).fetch('https://tunnel/revoke', { method: 'POST' })).json<{ revokedBefore: number }>();
        const grants = await oauth.listUserGrants(OWNER);
        for (const grant of grants.items) await oauth.revokeGrant(grant.id, OWNER);
        return json({ revoked: grants.items.length, revokedBefore: new Date(cutoff.revokedBefore).toISOString() });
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
<p>شغّل هذا الأمر داخل مجلد المشروع على حاسوبك:</p>
<code>npm run cli -- remote-approve ${code} --config data\\config.json</code>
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
      const { redirectTo } = await oauth.completeAuthorization({
        request: pending.request, userId: OWNER, metadata: { client: pending.clientName, approvedAt: new Date().toISOString() },
        scope: pending.request.scope, props: { userId: OWNER, issuedAt: Date.now() },
      });
      return new Response(null, { status: 302, headers: {
        location: redirectTo, 'set-cookie': '__Host-nas_auth=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax' } });
    }

    if (url.pathname === '/' && request.method === 'GET') {
      return page('NAS Agent Pro', '<h1>NAS Agent Pro</h1><p>واجهة تحكم خاصة. لا توجد خدمات عامة هنا.</p>');
    }
    return json({ error: 'not found' }, 404);
  },
};

/** Reached only with a valid OAuth access token; the provider has already rejected everything else with 401. */
const ApiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext & { props?: { userId?: string; issuedAt?: number } }): Promise<Response> {
    if (ctx.props?.userId !== OWNER) return json({ error: 'forbidden' }, 403);
    if (request.method !== 'POST') return json({ error: 'Only POST is supported on this endpoint' }, 405, { allow: 'POST' });
    const body = await request.text();
    if (body.length > MAX_BODY_BYTES) return json({ error: 'request too large' }, 413);
    const headers: Record<string, string> = {
      'x-mcp-protocol-version': request.headers.get('mcp-protocol-version') ?? '',
      'x-grant-issued': String(ctx.props.issuedAt ?? 0),
    };
    const contentType = request.headers.get('content-type');
    if (contentType !== null) headers['x-mcp-content-type'] = contentType;
    const mcpMethod = request.headers.get('mcp-method');
    if (mcpMethod !== null) headers['x-mcp-method'] = mcpMethod;
    const mcpName = request.headers.get('mcp-name');
    if (mcpName !== null) headers['x-mcp-name'] = mcpName;
    return tunnel(env).fetch('https://tunnel/rpc', { method: 'POST', body, headers });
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
      return new Response(null, { status: 101, webSocket: pair[0], headers: { 'sec-websocket-protocol': SUBPROTOCOL } });
    }
    if (url.pathname === '/connected') return json({ connected: Boolean(this.activeSocket()) });
    if (url.pathname === '/pending' && request.method === 'POST') {
      const body = await request.json<{ op: string; id?: string; code?: string; record?: Pending }>();
      const load = async (id: string | undefined): Promise<{ record: Pending; expires: number } | undefined> => {
        const entry = id ? await this.ctx.storage.get<{ record: Pending; expires: number }>(`p:${id}`) : undefined;
        if (entry && entry.expires < Date.now()) { await this.ctx.storage.delete([`p:${id}`, `c:${entry.record.code.replace('-', '')}`]); return undefined; }
        return entry;
      };
      if (body.op === 'create' && body.id && body.code && body.record) {
        await this.ctx.storage.put({ [`p:${body.id}`]: { record: body.record, expires: Date.now() + PENDING_TTL_SECONDS * 1000 }, [`c:${body.code}`]: body.id });
        return json(true);
      }
      if (body.op === 'get') return json((await load(body.id))?.record ?? null);
      if (body.op === 'approve') {
        const id = body.code ? await this.ctx.storage.get<string>(`c:${body.code}`) : undefined;
        const entry = await load(id);
        if (!id || !entry) return json(null);
        entry.record.status = 'approved';
        await this.ctx.storage.put(`p:${id}`, entry);
        return json(entry.record);
      }
      if (body.op === 'consume') {
        const entry = await load(body.id);
        if (!entry || entry.record.status !== 'approved') return json(null);
        await this.ctx.storage.delete([`p:${body.id}`, `c:${entry.record.code.replace('-', '')}`]);
        return json(entry.record);
      }
      return json(null);
    }
    if (url.pathname === '/revoke' && request.method === 'POST') {
      const revokedBefore = Date.now();
      await this.ctx.storage.put('revokedBefore', revokedBefore);
      return json({ revokedBefore });
    }
    if (url.pathname === '/rpc' && request.method === 'POST') {
      // A grant without an issue time, or one issued at or before the last revocation, is dead.
      const issued = Number(request.headers.get('x-grant-issued') ?? 0);
      const revokedBefore = (await this.ctx.storage.get<number>('revokedBefore')) ?? 0;
      if (!issued || issued <= revokedBefore) return json({ error: 'invalid_token', error_description: 'This authorization was revoked' }, 401, { 'www-authenticate': 'Bearer error="invalid_token"' });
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

const provider = new OAuthProvider({
  apiRoute: '/mcp',
  apiHandler: ApiHandler as never,
  defaultHandler: DefaultHandler as never,
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/token',
  clientRegistrationEndpoint: '/register',
  scopesSupported: ['mcp:use'],
  resourceMetadata: { resource: `${PUBLIC_ORIGIN}/mcp`, authorization_servers: [PUBLIC_ORIGIN] },
});

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> =>
    provider.fetch(request, { ...env, OAUTH_KV: durableKv(env) as unknown as KVNamespace }, ctx),
};
