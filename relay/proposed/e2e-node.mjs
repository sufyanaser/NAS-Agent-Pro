// Offline test of the proposed storage adapter with the REAL @cloudflare/workers-oauth-provider, no Cloudflare account needed.
//   node relay/proposed/e2e-node.mjs
// It copies the installed library to a temp directory, replaces its only Workers-specific import (`cloudflare:workers`)
// with a stub, backs `env.OAUTH_KV` with OAuthStore over an in-memory SQLite (node:sqlite) and walks the whole flow:
// dynamic registration, PKCE authorization, code exchange, protected call, refresh rotation, replay detection, listing, revocation.
// It also checks the two properties KV cannot give: a write is visible to the very next read, and a key can be rewritten at once.
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { OAuthStore, DurableKv } from './oauth-store.ts';

const here = dirname(fileURLToPath(import.meta.url));
const libSource = join(here, '..', 'node_modules', '@cloudflare', 'workers-oauth-provider', 'dist', 'oauth-provider.js');
const work = mkdtempSync(join(tmpdir(), 'oauth-store-e2e-'));
let failed = 0;
const check = (name, pass, detail = '') => { if (!pass) failed += 1; console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };

try {
  const original = readFileSync(libSource, 'utf8');
  if (!original.startsWith('import { WorkerEntrypoint } from "cloudflare:workers";')) throw new Error('library layout changed; update the stub step');
  writeFileSync(join(work, 'provider.mjs'), original.replace('import { WorkerEntrypoint } from "cloudflare:workers";', 'class WorkerEntrypoint {}'));
  const { default: OAuthProvider } = await import(pathToFileURL(join(work, 'provider.mjs')).href);

  // SQL shim over node:sqlite with the same shape as ctx.storage.sql.exec(...).toArray()
  const db = new DatabaseSync(':memory:');
  // Like the real API, statements run when exec is called, not when the cursor is read.
  const sql = { exec(query, ...bindings) { const statement = db.prepare(query); const rows = /^\s*select/i.test(query) ? statement.all(...bindings) : (statement.run(...bindings), []); return { toArray: () => rows }; } };
  let clock = Date.now();
  const store = new OAuthStore(sql, () => clock);
  const kv = new DurableKv(async (request) => JSON.parse(JSON.stringify(store.handle(request).body))); // JSON round trip like the real fetch hop

  // --- storage semantics
  await kv.put('a:1', JSON.stringify({ n: 1 }), { metadata: { clientId: 'x' } });
  check('read-your-write: the next get sees a new key', (await kv.get('a:1', { type: 'json' }))?.n === 1);
  await kv.put('a:1', JSON.stringify({ n: 2 }));
  await kv.put('a:1', JSON.stringify({ n: 3 }));
  check('same key rewritten twice in a row (KV would answer 429)', (await kv.get('a:1', { type: 'json' }))?.n === 3);
  await kv.put('a:2', 'two', { expirationTtl: 60 });
  await kv.put('b:1', 'other');
  const listed = await kv.list({ prefix: 'a:' });
  check('list by prefix with key metadata', listed.keys.map((k) => k.name).join() === 'a:1,a:2' && listed.keys[1].expiration > 0 && listed.list_complete === true);
  let cursor; const seen = [];
  do { const page = await kv.list({ prefix: 'a:', limit: 1, cursor }); seen.push(...page.keys.map((k) => k.name)); cursor = page.list_complete ? undefined : page.cursor; } while (cursor);
  check('list pages with a cursor', seen.join() === 'a:1,a:2');
  clock += 61_000;
  check('expired key is gone from get and list', (await kv.get('a:2')) === null && (await kv.list({ prefix: 'a:' })).keys.length === 1);
  await kv.delete('a:1');
  check('delete is immediate', (await kv.get('a:1')) === null);
  clock = Date.now();

  // --- the real provider on top of it
  const origin = 'https://relay.test';
  const redirectUri = 'http://127.0.0.1:8976/callback';
  const env = { OAUTH_KV: kv };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const provider = new OAuthProvider({
    clientIdMetadataDocumentEnabled: false,
    apiRoute: '/mcp',
    apiHandler: { async fetch(request, _env, apiCtx) { return Response.json({ user: apiCtx.props?.userId }); } },
    defaultHandler: { async fetch(request, e) {
      const url = new URL(request.url);
      if (url.pathname === '/authorize') {
        const authRequest = await e.OAUTH_PROVIDER.parseAuthRequest(request);
        const { redirectTo } = await e.OAUTH_PROVIDER.completeAuthorization({ request: authRequest, userId: 'owner', metadata: {}, scope: authRequest.scope, props: { userId: 'owner', issuedAt: Date.now() } });
        return Response.redirect(redirectTo, 302);
      }
      return new Response('nf', { status: 404 });
    } },
    authorizeEndpoint: '/authorize', tokenEndpoint: '/token', clientRegistrationEndpoint: '/register', scopesSupported: ['mcp:use'],
    resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin] },
  });
  const call = (path, init) => provider.fetch(new Request(`${origin}${path}`, init), env, ctx);

  const registration = await (await call('/register', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'e2e', redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }) })).json();
  check('client registration, then the very next request finds the client', typeof registration.client_id === 'string');
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({ response_type: 'code', client_id: registration.client_id, redirect_uri: redirectUri, scope: 'mcp:use', state: 's1',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${origin}/mcp` });
  const authorize = await call(`/authorize?${query}`);
  const code = new URL(authorize.headers.get('location') ?? 'http://invalid/').searchParams.get('code');
  check('authorization redirects with a code', authorize.status === 302 && Boolean(code));
  const form = (values) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values) });
  const tokenReply = await call('/token', form({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: registration.client_id, code_verifier: verifier, resource: `${origin}/mcp` }));
  const tokens = await tokenReply.json();
  check('code exchange immediately after authorization (no 1 s write limit, no stale read)', tokenReply.status === 200 && typeof tokens.access_token === 'string', `HTTP ${tokenReply.status}`);
  const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` } });
  const api = await call('/mcp', bearer(tokens.access_token));
  check('protected call with the new access token at once', api.status === 200 && (await api.json()).user === 'owner');
  const refreshed = await (await call('/token', form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: registration.client_id, resource: `${origin}/mcp` }))).json();
  check('refresh rotation at once, new access token works', typeof refreshed.access_token === 'string' && (await call('/mcp', bearer(refreshed.access_token))).status === 200);
  const previous = await call('/token', form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: registration.client_id, resource: `${origin}/mcp` }));
  check('previous refresh token is still accepted once (concurrent refresh tolerance)', previous.status === 200);
  const grants = await env.OAUTH_PROVIDER?.listUserGrants('owner'); // the library attaches its helpers to env on the first request
  check('grant listing is exact right after issuance', grants?.items.length === 1, `${grants?.items.length}`);
  const replay = await call('/token', form({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: registration.client_id, code_verifier: verifier, resource: `${origin}/mcp` }));
  check('authorization code replay is refused', replay.status === 400, `HTTP ${replay.status}`);
  check('replay revoked the grant: access token now 401', (await call('/mcp', bearer(refreshed.access_token))).status === 401);
  check('no grant or token key is left behind', (await kv.list({ prefix: 'grant:' })).keys.length === 0 && (await kv.list({ prefix: 'token:' })).keys.length === 0);
} catch (error) {
  failed += 1;
  console.log(`FAIL  run stopped by an error (${String(error?.stack ?? error).slice(0, 700)})`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`SUMMARY fail=${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
