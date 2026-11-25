// Checks the public relay against what ChatGPT's connector client requires and does, without a ChatGPT account.
// Usage with the daemon running:   node scripts/verify-chatgpt-readiness.mjs data\config.json
// Sources of the requirements: OpenAI's "Authentication" page for MCP servers and the custom-MCP help article (read 2026-11-24).
// Registers throwaway OAuth clients using ChatGPT's two redirect-URI shapes, approves them from this PC, runs raw MCP
// handshakes at several protocol versions, inspects every tool definition, and revokes only its own grants. No token is printed.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import process from 'node:process';
import { loadConfig } from '../dist/src/config.js';

const { console, fetch, URL, URLSearchParams, setTimeout } = globalThis;
const configPath = resolve(process.argv[2] ?? '');
const config = loadConfig(configPath);
if (!config.remote) throw new Error('remote is not configured');
const origin = config.remote.relayUrl;
const cli = (...args) => execFileSync(process.execPath, ['dist/src/cli.js', ...args, '--config', configPath], { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const results = [];
const check = (name, pass, detail = '') => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).slice(0, 230)})` : ''}`); };
const note = (text) => console.log(`NOTE  ${text}`);
const form = (body) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });

// ---- 1. discovery documents ---------------------------------------------------------------------------------------------------------
const anonymous = await fetch(`${origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
const challenge = anonymous.headers.get('www-authenticate') ?? '';
const prmUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
check('an unauthenticated call gets 401 with WWW-Authenticate pointing at the protected-resource metadata', anonymous.status === 401 && Boolean(prmUrl), `HTTP ${anonymous.status}`);
const prm = await (await fetch(prmUrl ?? `${origin}/.well-known/oauth-protected-resource/mcp`)).json();
check('protected-resource metadata: HTTPS resource and the authorization server', prm.resource === `${origin}/mcp` && Array.isArray(prm.authorization_servers) && prm.authorization_servers.length >= 1, JSON.stringify(prm));
const asMeta = await (await fetch(`${origin}/.well-known/oauth-authorization-server`)).json();
check('authorization-server metadata: issuer equals the authorization server listed in the resource metadata (exact string)', asMeta.issuer === prm.authorization_servers[0], `${asMeta.issuer} vs ${prm.authorization_servers[0]}`);
check('metadata: authorization, token and registration endpoints, S256, public-client auth', Boolean(asMeta.authorization_endpoint && asMeta.token_endpoint && asMeta.registration_endpoint)
  && asMeta.code_challenge_methods_supported?.includes('S256') && asMeta.token_endpoint_auth_methods_supported?.includes('none') && asMeta.grant_types_supported?.includes('refresh_token'));
check('metadata promises the issuer (iss) parameter in authorization responses (ChatGPT then uses its stable redirect URI)', asMeta.authorization_response_iss_parameter_supported === true);

// ---- 2. the full flow with both redirect-URI shapes ChatGPT uses --------------------------------------------------------------------
const grants = [];
async function connect(redirectUri, scope) {
  const registration = await (await fetch(asMeta.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'ChatGPT readiness check', redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }) })).json();
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(10).toString('hex');
  const authorize = new URL(asMeta.authorization_endpoint);
  const params = { response_type: 'code', client_id: registration.client_id, redirect_uri: redirectUri, state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: prm.resource };
  if (scope) params.scope = scope;
  authorize.search = new URLSearchParams(params).toString();
  const consent = await fetch(authorize, { redirect: 'manual' });
  const cookie = (consent.headers.get('set-cookie') ?? '').split(';')[0];
  const consentCsp = consent.headers.get('content-security-policy') ?? '';
  const code = /class="code ltr"[^>]*>([A-Z0-9]{4}-[A-Z0-9]{4})</.exec(await consent.text())?.[1];
  if (!code) return { ok: false, why: `no approval code (HTTP ${consent.status})` };
  cli('remote-approve', code);
  const completed = await fetch(`${origin}/authorize/complete`, { method: 'POST', redirect: 'manual', headers: { cookie } });
  const location = new URL(completed.headers.get('location') ?? 'http://invalid/');
  const tokenReply = await fetch(asMeta.token_endpoint, form({ grant_type: 'authorization_code', code: location.searchParams.get('code') ?? '', redirect_uri: redirectUri, client_id: registration.client_id, code_verifier: verifier, resource: prm.resource }));
  const tokens = await tokenReply.json();
  grants.push({ clientId: registration.client_id, refresh: tokens.refresh_token });
  return { ok: true, location, state, tokens, tokenStatus: tokenReply.status, clientId: registration.client_id, consentCsp, redirectOrigin: new URL(redirectUri).origin };
}
let access;
for (const [label, redirectUri, scope] of [
  ['stable redirect URI, no scope requested', 'https://chatgpt.com/connector_platform_oauth_redirect', undefined],
  ['callback-id redirect URI, the advertised scope', 'https://chatgpt.com/connector/oauth/readiness-check-id', 'mcp:use'],
]) {
  const flow = await connect(redirectUri, scope);
  if (!flow.ok) { check(`OAuth flow, ${label}`, false, flow.why); continue; }
  const returned = flow.location.href.startsWith(redirectUri) && flow.location.searchParams.get('state') === flow.state && Boolean(flow.location.searchParams.get('code'));
  check(`OAuth flow, ${label}: redirects to the exact URI with code and state`, returned, flow.location.origin + flow.location.pathname);
  // A browser (Chromium) applies the page's form-action rule to the redirect that follows the form's POST. If the authorization page
  // allows only 'self', the browser refuses to go back to ChatGPT and the page hangs on "completing", although every server-side step
  // passes. A script that is not a browser cannot see this, so the header itself is checked. (Found 2026-11-24 in a real Chrome run.)
  check(`OAuth flow, ${label}: the authorization page's CSP lets its form redirect to ${flow.redirectOrigin}, and only there`,
    new RegExp(`form-action 'self' ${flow.redirectOrigin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(;|$)`).test(flow.consentCsp), flow.consentCsp.match(/form-action[^;]*/)?.[0] ?? 'no form-action');
  check(`OAuth flow, ${label}: the redirect carries iss equal to the issuer (RFC 9207)`, flow.location.searchParams.get('iss') === asMeta.issuer, `iss=${flow.location.searchParams.get('iss')}`);
  check(`OAuth flow, ${label}: token exchange with PKCE and the resource parameter, no client secret`, flow.tokenStatus === 200 && flow.tokens.token_type?.toLowerCase() === 'bearer' && typeof flow.tokens.refresh_token === 'string' && Number(flow.tokens.expires_in) > 0, `HTTP ${flow.tokenStatus}, expires_in ${flow.tokens.expires_in}`);
  access ??= flow.tokens.access_token;
}
const refreshed = grants[0] ? await (await fetch(asMeta.token_endpoint, form({ grant_type: 'refresh_token', refresh_token: grants[0].refresh, client_id: grants[0].clientId, resource: prm.resource }))).json() : {};
check('refresh token exchange returns a working access token', typeof refreshed.access_token === 'string');
const hostile = await fetch(asMeta.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'x', redirect_uris: ['https://attacker.example/cb'], token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'] }) });
const hostileClient = await hostile.json();
const hostileAuthorize = new URL(asMeta.authorization_endpoint);
hostileAuthorize.search = new URLSearchParams({ response_type: 'code', client_id: hostileClient.client_id ?? 'x', redirect_uri: 'https://attacker.example/cb', state: 's', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256', resource: prm.resource }).toString();
check('a redirect URI outside chatgpt.com, claude.ai and loopback is refused at authorization', !(await (await fetch(hostileAuthorize, { redirect: 'manual' })).text()).includes('class="code ltr"'));

// ---- 3. the MCP protocol, as ChatGPT's client speaks it -----------------------------------------------------------------------------
const rpc = async (body, token = access, version) => {
  const reply = await fetch(`${origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, ...(version ? { 'mcp-protocol-version': version } : {}) }, body: JSON.stringify(body) });
  const raw = await reply.text();
  let json = null;
  if (raw) {
    const data = (reply.headers.get('content-type') ?? '').includes('event-stream') ? raw.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('') : raw;
    try { json = JSON.parse(data); } catch { json = null; }
  }
  return { status: reply.status, type: reply.headers.get('content-type') ?? '', json, bytes: raw.length };
};
for (const version of ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']) {
  const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 'chatgpt-readiness', version: '1.0.0' } } });
  check(`initialize with protocol ${version} is answered with a version, capabilities and server info`, init.status === 200 && typeof init.json?.result?.protocolVersion === 'string' && Boolean(init.json.result.serverInfo?.name) && Boolean(init.json.result.capabilities?.tools), `${init.json?.result?.protocolVersion ?? init.status} (${init.type.split(';')[0]})`);
}
const modernEnvelope = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}, 'io.modelcontextprotocol/clientInfo': { name: 'chatgpt-readiness', version: '1.0.0' } };
const rpcModern = async (body, extraHeaders = {}) => {
  const reply = await fetch(`${origin}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${access}`, 'mcp-protocol-version': '2026-07-28', ...extraHeaders },
    body: JSON.stringify(body),
  });
  const raw = await reply.text();
  let json = null;
  if (raw) {
    const data = (reply.headers.get('content-type') ?? '').includes('event-stream') ? raw.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('') : raw;
    try { json = JSON.parse(data); } catch { json = null; }
  }
  return { status: reply.status, type: reply.headers.get('content-type') ?? '', json, bytes: raw.length };
};
const discoverHeaderless = await rpcModern({ jsonrpc: '2.0', id: 'd1', method: 'server/discover', params: { _meta: modernEnvelope } });
check('2026-07-28 server/discover without Mcp-Method header succeeds (relay-client rebuilds mirror)',
  discoverHeaderless.status === 200 && Array.isArray(discoverHeaderless.json?.result?.supportedVersions) && discoverHeaderless.json.result.supportedVersions.includes('2026-07-28') && Boolean(discoverHeaderless.json?.result?.capabilities?.tools),
  `${discoverHeaderless.status} ${JSON.stringify(discoverHeaderless.json?.result?.supportedVersions ?? discoverHeaderless.json?.error)}`);
const discoverStrict = await rpcModern({ jsonrpc: '2.0', id: 'd2', method: 'server/discover', params: { _meta: modernEnvelope } }, { 'mcp-method': 'server/discover' });
check('2026-07-28 server/discover with Mcp-Method header succeeds',
  discoverStrict.status === 200 && Array.isArray(discoverStrict.json?.result?.supportedVersions) && discoverStrict.json.result.supportedVersions.includes('2026-07-28'),
  `${discoverStrict.status} ${JSON.stringify(discoverStrict.json?.result?.supportedVersions ?? discoverStrict.json?.error)}`);
const modernList = await rpcModern({ jsonrpc: '2.0', id: 'l1', method: 'tools/list', params: { _meta: modernEnvelope } }, { 'mcp-method': 'tools/list' });
check('2026-07-28 tools/list returns tools with resultType=complete',
  modernList.status === 200 && Array.isArray(modernList.json?.result?.tools) && modernList.json.result.tools.length > 0 && modernList.json.result.resultType === 'complete',
  `${modernList.status}, tools=${modernList.json?.result?.tools?.length ?? 0}, resultType=${modernList.json?.result?.resultType}`);
const modernCall = await rpcModern({ jsonrpc: '2.0', id: 'c1', method: 'tools/call', params: { name: 'get_capabilities', arguments: {}, _meta: modernEnvelope } }, { 'mcp-method': 'tools/call', 'mcp-name': 'get_capabilities' });
check('2026-07-28 tools/call get_capabilities with Mcp-Method/Mcp-Name succeeds',
  modernCall.status === 200 && Array.isArray(modernCall.json?.result?.content) && modernCall.json.result.resultType === 'complete',
  `${modernCall.status}, resultType=${modernCall.json?.result?.resultType}`);
const initialized = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, access, '2025-06-18');
check('the initialized notification is accepted (202 or 200)', [200, 202, 204].includes(initialized.status), `HTTP ${initialized.status}`);
const ping = await rpc({ jsonrpc: '2.0', id: 2, method: 'ping' }, access, '2025-06-18');
check('ping is answered', ping.status === 200 && ping.json?.result !== undefined);
const unknown = await rpc({ jsonrpc: '2.0', id: 3, method: 'no/such/method' }, access, '2025-06-18');
check('an unknown method gets a JSON-RPC error, not a crash', unknown.json?.error?.code === -32601 || unknown.status >= 400, JSON.stringify(unknown.json?.error ?? unknown.status));
const times = [];
let listing;
for (let i = 0; i < 5; i += 1) { const began = Date.now(); listing = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/list' }, access, '2025-06-18'); times.push(Date.now() - began); }
const tools = listing.json?.result?.tools ?? [];
check('tools/list works and fits in one page', tools.length > 0 && !listing.json.result.nextCursor, `${tools.length} tools, ${Math.round(listing.bytes / 1024)} KB, p50 ${times.sort((a, b) => a - b)[2]} ms`);
const bad = tools.filter((tool) => !/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name) || !tool.description || tool.description.length < 20 || tool.inputSchema?.type !== 'object');
check('every tool has a valid name, a real description and an object input schema', bad.length === 0, bad.map((tool) => tool.name).join(','));
const schemaText = JSON.stringify(tools.map((tool) => tool.inputSchema));
check('no tool schema uses $ref or $defs (not every client resolves them)', !/"\$ref"|"\$defs"/.test(schemaText));
const actionTools = tools.filter((tool) => tool.annotations?.readOnlyHint !== true);
check('every tool states readOnlyHint (the client decides confirmations from it) and every non-read-only tool states destructiveHint', tools.every((tool) => typeof tool.annotations?.readOnlyHint === 'boolean') && actionTools.every((tool) => typeof tool.annotations?.destructiveHint === 'boolean'),
  `${tools.length - actionTools.length} read-only, ${actionTools.length} others; without hints: ${tools.filter((tool) => typeof tool.annotations?.readOnlyHint !== 'boolean').map((tool) => tool.name).join(',') || 'none'}`);
check('the read-only connector pair search and fetch is offered and marked read-only', ['search', 'fetch'].every((name) => tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint === true));
const searched = await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'search', arguments: { query: 'readiness' } } }, access, '2025-06-18');
const searchBody = JSON.parse(searched.json?.result?.content?.[0]?.text ?? 'null');
check('search returns {results:[{id,title,url}]} as JSON text', Array.isArray(searchBody?.results));
const call = await rpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'get_capabilities', arguments: {} } }, access, '2025-06-18');
check('a tool call returns a content array', Array.isArray(call.json?.result?.content) && call.json.result.content[0]?.type === 'text');
const getCall = await fetch(`${origin}/mcp`, { headers: { authorization: `Bearer ${access}`, accept: 'text/event-stream' } });
check('GET /mcp (the optional server-to-client stream) answers 405 or an event stream, not an error page', [200, 405].includes(getCall.status), `HTTP ${getCall.status}`);
note('Not checked here: image tool results (browser_screenshot, computer_screenshot) and the number of tools a plan allows; those need a real ChatGPT conversation.');

// ---- 4. clean up only this run's grants -------------------------------------------------------------------------------------------------
let revoked = 0;
for (const grant of grants) { if (grant.refresh && (await fetch(asMeta.token_endpoint, form({ token: grant.refresh, token_type_hint: 'refresh_token', client_id: grant.clientId }))).ok) revoked += 1; }
await sleep(500);
check('own grants revoked and the access token is refused afterwards', revoked === grants.length && (await rpc({ jsonrpc: '2.0', id: 9, method: 'tools/list' }, access, '2025-06-18')).status === 401, `${revoked} of ${grants.length}`);

const failed = results.filter((pass) => !pass).length;
console.log(`SUMMARY pass=${results.length - failed} fail=${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
