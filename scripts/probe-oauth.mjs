// Read-mostly probe of the live OAuth flow. Usage after `npm run build`:
//   node scripts/probe-oauth.mjs [runs=20] [--config data/config.json] [--token-delay ms] [--burst n]
//        [--mix] [--no-refresh] [--pause ms] [--json out.json] [--no-revoke] [--cleanup-own]
// Each run: register -> authorize -> approve (local CLI) -> complete -> token -> /mcp tools/list at +0, +1 s, +5 s,
// plus a parallel burst right after the token, and one refresh-token rotation. It records timestamps, HTTP status,
// the Cloudflare colo (from cf-ray) and the error text of every step, then prints a per-step failure table.
// The only MCP method called is tools/list, so no job is created. No token, code or secret is ever printed.
//
// Safety: before the run it reads `remote-status`. If grants > 0 it NEVER calls `remote-revoke` (the owner may hold a
// real ChatGPT grant). It calls `remote-revoke` only when the count was 0 at the start and still no more grants than
// the probe created are visible at the end. With --cleanup-own the probe may revoke just its own grants through the
// standard token-revocation endpoint (RFC 7009) with its own tokens; that cannot touch any other grant.
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const { console, URL, URLSearchParams, setTimeout } = globalThis;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name, fallback) => { const index = argv.indexOf(name); return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : fallback; };
const RUNS = /^\d+$/.test(argv[0] ?? '') ? Math.max(1, Number.parseInt(argv[0], 10)) : 20;
const configPath = resolve(option('--config', join(root, 'data', 'config.json')));
const TOKEN_DELAY = Number(option('--token-delay', '0')) || 0;
const BURST = Math.max(0, Number.parseInt(option('--burst', '3'), 10) || 0);
const PAUSE = Number(option('--pause', '0')) || 0;
const MIX = flag('--mix');
const DO_REFRESH = !flag('--no-refresh');
const jsonOut = option('--json', '');

const { loadConfig } = await import(new URL('../dist/src/config.js', import.meta.url));
const config = loadConfig(configPath);
if (!config.remote) throw new Error('remote is not configured');
const origin = config.remote.relayUrl;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// Anything that looks like a token, code, hash or long secret is replaced before text is printed or stored.
const scrub = (value) => String(value ?? '')
  .replace(/[\w-]+:[\w-]{8,}:[\w-]{16,}/g, '[token]')
  .replace(/\b[A-Za-z0-9]{4}-[A-Za-z0-9]{4}\b/g, '[code]')
  .replace(/[A-Fa-f0-9]{32,}/g, '[hex]')
  .replace(/[A-Za-z0-9_-]{40,}/g, '[long]')
  .replace(/\s+/g, ' ').trim().slice(0, 220);

const cli = (...args) => new Promise((done) => {
  execFile(process.execPath, [join(root, 'dist', 'src', 'cli.js'), ...args, '--config', configPath], { encoding: 'utf8', cwd: root, timeout: 40_000 },
    (error, stdout, stderr) => done({ ok: !error, stdout: String(stdout).trim(), stderr: scrub(stderr || error?.message) }));
});

/** One HTTPS exchange on its own connection. `family` 4 or 6 forces the IP family, which can change which colo answers. */
function http(method, target, { headers = {}, body, family, timeoutMs = 35_000 } = {}) {
  return new Promise((done) => {
    const url = new URL(target);
    const started = Date.now();
    const finish = (extra) => done({ started, ms: Date.now() - started, family: family ?? 0, status: 0, headers: {}, text: '', ...extra });
    const req = httpsRequest({ method, hostname: url.hostname, port: url.port || 443, path: url.pathname + url.search, family, agent: false, timeout: timeoutMs,
      headers: { ...headers, ...(body !== undefined ? { 'content-length': Buffer.byteLength(body) } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => finish({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', (error) => finish({ error: error.code ?? error.message }));
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })));
    req.on('error', (error) => finish({ error: error.code ?? error.message }));
    if (body !== undefined) req.write(body);
    req.end();
  });
}
const colo = (res) => /-([A-Z]{3})$/.exec(String(res.headers?.['cf-ray'] ?? ''))?.[1] ?? '';
const jsonOf = (res) => { try { return JSON.parse(res.text); } catch { return undefined; } };
const errorText = (res) => {
  if (res.error) return `network: ${res.error}`;
  const parsed = jsonOf(res);
  if (parsed && (parsed.error || parsed.error_description)) return scrub(`${parsed.error ?? ''}: ${parsed.error_description ?? ''}`);
  const sse = /^data: (.*)$/m.exec(res.text)?.[1];
  if (sse) { try { const rpc = JSON.parse(sse); if (rpc.error) return scrub(`rpc ${rpc.error.code}: ${rpc.error.message}`); } catch { /* not JSON */ } }
  return scrub(res.text.replace(/<[^>]*>/g, ' '));
};

const STEPS = ['register', 'authorize', 'approve', 'complete', 'token', 'mcp+0', 'mcp-burst', 'mcp+1s', 'mcp+5s', 'refresh', 'mcp-after-refresh'];
const records = [];
let current = 0;
const record = (step, ok, res, note = '') => {
  const entry = { run: current, step, at: new Date(res?.started ?? Date.now()).toISOString(), ms: res?.ms ?? 0, status: res?.status ?? 0, ok, colo: res ? colo(res) : '', family: res?.family ?? 0, note: ok ? '' : note };
  records.push(entry);
  return entry;
};
const skip = (step, why) => records.push({ run: current, step, at: new Date().toISOString(), ms: 0, status: 0, ok: null, colo: '', family: 0, note: why });

// ---- start-up checks: the probe refuses to run when it cannot see the grant count --------------------------------
const initialStatus = await cli('remote-status');
let startGrants;
try { startGrants = JSON.parse(initialStatus.stdout).grants; } catch { /* handled below */ }
if (!initialStatus.ok || typeof startGrants !== 'number') {
  console.log(`ABORT remote-status failed, cannot tell whether grants exist: ${initialStatus.stderr}`);
  process.exit(2);
}
const health = jsonOf(await http('GET', `${origin}/health`));
if (!health?.ok || health.deviceConnected !== true) { console.log(`ABORT relay health: ${JSON.stringify(health)}`); process.exit(2); }
const ipv6 = MIX ? (await http('GET', `${origin}/health`, { family: 6, timeoutMs: 8000 })).status === 200 : false;
const meta = jsonOf(await http('GET', `${origin}/.well-known/oauth-authorization-server`));
if (!meta?.token_endpoint) { console.log('ABORT oauth metadata unavailable'); process.exit(2); }
console.log(`PROBE start ${new Date().toISOString()}  runs=${RUNS} tokenDelay=${TOKEN_DELAY}ms burst=${BURST} refresh=${DO_REFRESH} mix=${MIX}${MIX ? ` (ipv6 ${ipv6 ? 'reachable' : 'NOT reachable'})` : ''}`);
console.log(`PROBE grants at start: ${startGrants} -> global revoke at the end: ${startGrants === 0 && !flag('--no-revoke') ? 'allowed (re-checked before use)' : 'DISABLED'}`);

const redirectUri = 'http://127.0.0.1:8976/callback';
const created = []; // { clientId, refresh, access } of every grant this probe obtained
const mcpHeaders = (token) => ({ 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` });
const toolsList = (token, family) => http('POST', `${origin}/mcp`, { headers: mcpHeaders(token), family, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
const mcpOk = (res) => res.status === 200 && /"tools"|\\"tools\\"/.test(res.text) && !/"error"\s*:/.test(res.text.slice(0, 200));
const fam = (index) => (MIX && ipv6 ? (index % 2 === 0 ? 4 : 6) : undefined);

for (let run = 1; run <= RUNS; run += 1) {
  current = run;
  // 1. dynamic client registration
  const reg = await http('POST', meta.registration_endpoint, { headers: { 'content-type': 'application/json' }, body: JSON.stringify({
    client_name: 'NAS Agent OAuth probe', redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }) });
  const client = jsonOf(reg);
  const clientId = client?.client_id;
  record('register', reg.status === 201 && typeof clientId === 'string', reg, errorText(reg));
  if (typeof clientId !== 'string') { for (const step of STEPS.slice(1)) skip(step, 'register failed'); continue; }

  // 2. authorization page (the browser step)
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(12).toString('hex');
  const authorizeUrl = new URL(meta.authorization_endpoint);
  authorizeUrl.search = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope: 'mcp:use', state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${origin}/mcp` }).toString();
  const page = await http('GET', authorizeUrl.toString());
  const cookieHeader = [].concat(page.headers['set-cookie'] ?? []).map((entry) => entry.split(';')[0]).find((entry) => entry.startsWith('__Host-nas_auth='));
  const approvalCode = /class="code ltr"[^>]*>([A-Z0-9]{4}-[A-Z0-9]{4})</.exec(page.text)?.[1];
  record('authorize', page.status === 200 && Boolean(approvalCode) && Boolean(cookieHeader), page, approvalCode ? 'no cookie' : `no approval code on the page (${errorText(page)})`);
  if (!approvalCode || !cookieHeader) { for (const step of STEPS.slice(2)) skip(step, 'authorize failed'); continue; }

  // 3. approval from this PC through the local CLI
  const approveStarted = Date.now();
  const approval = await cli('remote-approve', approvalCode);
  let approved = false;
  try { approved = approval.ok && JSON.parse(approval.stdout).approved === true; } catch { approved = false; }
  record('approve', approved, { started: approveStarted, ms: Date.now() - approveStarted, status: approved ? 200 : 0, headers: {}, family: 0 }, approval.stderr || scrub(approval.stdout));
  if (!approved) { for (const step of STEPS.slice(3)) skip(step, 'approve failed'); continue; }

  // 4. complete: the Worker writes the grant to KV and redirects with the code
  const done = await http('POST', `${origin}/authorize/complete`, { headers: { cookie: cookieHeader } });
  const callback = new URL(done.headers.location ?? 'http://invalid/');
  const code = callback.searchParams.get('code');
  record('complete', done.status === 302 && Boolean(code) && callback.searchParams.get('state') === state, done, `no redirect (${errorText(done)})`);
  if (!code) { for (const step of STEPS.slice(4)) skip(step, 'complete failed'); continue; }
  const completedAt = Date.now();

  // 5. token: the library reads the grant it has just written (and rewrites the same key)
  if (TOKEN_DELAY > 0) await sleep(TOKEN_DELAY);
  const tokenFamily = MIX && ipv6 ? 4 : undefined;
  const tokenRes = await http('POST', meta.token_endpoint, { family: tokenFamily, headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier, resource: `${origin}/mcp` }).toString() });
  const tokens = jsonOf(tokenRes);
  const gap = tokenRes.started - completedAt;
  const tokenEntry = record('token', tokenRes.status === 200 && typeof tokens?.access_token === 'string', tokenRes, errorText(tokenRes));
  tokenEntry.gapAfterCompleteMs = gap;
  if (typeof tokens?.access_token !== 'string') { for (const step of STEPS.slice(5)) skip(step, 'token failed'); continue; }
  const grantRef = { clientId, refresh: tokens.refresh_token, access: tokens.access_token };
  created.push(grantRef);
  const tokenDone = Date.now();

  // 6. first /mcp calls, back to back with the token response; the burst goes out at the same instant
  const first = toolsList(tokens.access_token, MIX && ipv6 ? 6 : undefined);
  const burst = Promise.all(Array.from({ length: BURST }, (_, index) => toolsList(tokens.access_token, fam(index + 1))));
  const firstRes = await first;
  const firstEntry = record('mcp+0', mcpOk(firstRes), firstRes, errorText(firstRes));
  firstEntry.tokenColo = colo(tokenRes);
  const burstRes = await burst;
  if (BURST > 0) {
    const failures = burstRes.filter((res) => !mcpOk(res));
    const entry = record('mcp-burst', failures.length === 0, failures[0] ?? burstRes[0], `${failures.length}/${BURST} failed: ${failures.map(errorText).filter((v, i, a) => a.indexOf(v) === i).join(' | ')}`);
    entry.status = failures[0]?.status ?? burstRes[0].status;
    entry.colos = [...new Set(burstRes.map(colo))].join(',');
    entry.statuses = burstRes.map((res) => res.status).join(',');
  } else skip('mcp-burst', 'burst disabled');
  await sleep(Math.max(0, 1000 - (Date.now() - tokenDone)));
  const oneSecond = await toolsList(tokens.access_token);
  record('mcp+1s', mcpOk(oneSecond), oneSecond, errorText(oneSecond));
  await sleep(Math.max(0, 5000 - (Date.now() - tokenDone)));
  const fiveSeconds = await toolsList(tokens.access_token);
  record('mcp+5s', mcpOk(fiveSeconds), fiveSeconds, errorText(fiveSeconds));

  // 7. refresh-token rotation: rewrites the grant key again, then the new access token is used at once
  if (DO_REFRESH && tokens.refresh_token) {
    const refresh = await http('POST', meta.token_endpoint, { headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId, resource: `${origin}/mcp` }).toString() });
    const rotated = jsonOf(refresh);
    record('refresh', refresh.status === 200 && typeof rotated?.access_token === 'string', refresh, errorText(refresh));
    if (typeof rotated?.access_token === 'string') {
      grantRef.refresh = rotated.refresh_token ?? grantRef.refresh; grantRef.access = rotated.access_token;
      const afterRefresh = await toolsList(rotated.access_token);
      record('mcp-after-refresh', mcpOk(afterRefresh), afterRefresh, errorText(afterRefresh));
    } else skip('mcp-after-refresh', 'refresh failed');
  } else { skip('refresh', 'disabled'); skip('mcp-after-refresh', 'disabled'); }

  const last = records.filter((entry) => entry.run === run);
  console.log(`run ${String(run).padStart(2)}  ${last.map((entry) => `${entry.step}=${entry.ok === null ? '-' : entry.ok ? 'ok' : `FAIL(${entry.status})`}`).join(' ')}  gap=${gap}ms`);
  if (PAUSE) await sleep(PAUSE);
}

// ---- clean-up --------------------------------------------------------------------------------------------------
let revokeNote = 'not attempted';
let afterRevokeNote = '';
if (flag('--no-revoke')) revokeNote = 'skipped (--no-revoke)';
else if (startGrants > 0) {
  revokeNote = `SKIPPED: ${startGrants} grant(s) existed at the start, global revoke is never run in that case`;
  if (flag('--cleanup-own')) {
    let n = 0;
    for (const grant of created) {
      if (!grant.refresh) continue;
      const res = await http('POST', meta.token_endpoint, { headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: grant.refresh, token_type_hint: 'refresh_token', client_id: grant.clientId }).toString() });
      if (res.status === 200) n += 1;
    }
    revokeNote += `; revoked ${n}/${created.length} of the probe's own grants through the token-revocation endpoint`;
    const lastToken = created.at(-1)?.access;
    if (lastToken) { const check = await toolsList(lastToken); afterRevokeNote = `after own-grant revoke the last probe access token gets HTTP ${check.status} (expected 401)`; }
  } else if (created.length) revokeNote += `; ${created.length} grant(s) created by this probe stay active (their tokens are discarded at exit). Re-run with --cleanup-own to revoke just those`;
} else {
  const endStatus = await cli('remote-status');
  let endGrants;
  try { endGrants = JSON.parse(endStatus.stdout).grants; } catch { /* below */ }
  if (typeof endGrants !== 'number') revokeNote = `SKIPPED: end status unreadable (${endStatus.stderr})`;
  else if (endGrants > created.length) revokeNote = `SKIPPED: ${endGrants} grants visible but the probe created only ${created.length}; another grant appeared, left untouched`;
  else {
    const revoked = await cli('remote-revoke');
    revokeNote = revoked.ok ? `remote-revoke done (${scrub(revoked.stdout)})` : `remote-revoke failed: ${revoked.stderr}`;
    const lastToken = created.at(-1)?.access;
    if (revoked.ok && lastToken) { const check = await toolsList(lastToken); afterRevokeNote = `after revoke the last probe access token gets HTTP ${check.status} (expected 401)`; }
  }
}

// ---- report ------------------------------------------------------------------------------------------------------
const pct = (values, p) => values.length ? [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))] : 0;
console.log('\nPER-STEP TABLE (ms = request duration incl. TLS handshake; approve = local CLI process)');
console.log(['step'.padEnd(18), 'tried', 'ok', 'FAIL', 'skip', 'p50ms', 'p95ms', 'maxms', 'statuses'].join('  '));
for (const step of STEPS) {
  const rows = records.filter((entry) => entry.step === step);
  const tried = rows.filter((entry) => entry.ok !== null);
  const times = tried.map((entry) => entry.ms);
  const statuses = {};
  for (const entry of tried) statuses[entry.status] = (statuses[entry.status] ?? 0) + 1;
  console.log([step.padEnd(18), String(tried.length).padStart(5), String(tried.filter((e) => e.ok).length).padStart(2), String(tried.filter((e) => !e.ok).length).padStart(4),
    String(rows.length - tried.length).padStart(4), String(pct(times, 0.5)).padStart(5), String(pct(times, 0.95)).padStart(5), String(Math.max(0, ...times)).padStart(5),
    Object.entries(statuses).map(([k, v]) => `${k}x${v}`).join(' ')].join('  '));
}
const failures = records.filter((entry) => entry.ok === false);
console.log(`\nFAILURES: ${failures.length}`);
for (const entry of failures) console.log(`  run ${entry.run} ${entry.step} at ${entry.at} HTTP ${entry.status} colo=${entry.colo || '?'} ${entry.statuses ? `statuses=${entry.statuses} ` : ''}${entry.gapAfterCompleteMs !== undefined ? `gap=${entry.gapAfterCompleteMs}ms ` : ''}-> ${entry.note}`);

const tokens = records.filter((entry) => entry.step === 'token' && entry.ok !== null);
const lowGap = tokens.filter((entry) => entry.gapAfterCompleteMs < 1000);
console.log('\nSAME-KEY WRITE WINDOW (complete writes the grant key, token rewrites it; KV allows 1 write/s/key)');
console.log(`  token requests sent <1000 ms after complete: ${lowGap.length}, failed ${lowGap.filter((e) => !e.ok).length}; sent >=1000 ms after: ${tokens.length - lowGap.length}, failed ${tokens.filter((e) => e.gapAfterCompleteMs >= 1000 && !e.ok).length}`);
const gaps = tokens.map((entry) => entry.gapAfterCompleteMs);
if (gaps.length) console.log(`  complete->token gap ms: min ${Math.min(...gaps)} p50 ${pct(gaps, 0.5)} max ${Math.max(...gaps)}`);

const firstCalls = records.filter((entry) => entry.step === 'mcp+0' && entry.ok !== null);
const crossColo = firstCalls.filter((entry) => entry.tokenColo && entry.colo && entry.tokenColo !== entry.colo);
console.log('\nCROSS-LOCATION (only what one machine can show)');
console.log(`  colos seen: ${[...new Set(records.map((entry) => entry.colo).filter(Boolean))].join(',') || 'none'}`);
console.log(`  runs where /token and the first /mcp were served from different colos: ${crossColo.length} of ${firstCalls.length}; failures among them: ${crossColo.filter((e) => !e.ok).length}`);
const bursts = records.filter((entry) => entry.step === 'mcp-burst' && entry.ok !== null);
if (bursts.length) console.log(`  parallel bursts of ${BURST}: ${bursts.length}, with at least one failure: ${bursts.filter((e) => !e.ok).length}; colo sets seen: ${[...new Set(bursts.map((e) => e.colos))].join(' / ')}`);
console.log('  NOT testable here: requests from other regions or from the ChatGPT backend.');
console.log(`\nCLEANUP: ${revokeNote}${afterRevokeNote ? `; ${afterRevokeNote}` : ''}`);
const failedRuns = new Set(failures.map((entry) => entry.run)).size;
console.log(`SUMMARY runs=${RUNS} runsWithAnyFailure=${failedRuns} stepFailures=${failures.length}`);
if (jsonOut) { writeFileSync(resolve(jsonOut), JSON.stringify({ startedWith: { runs: RUNS, tokenDelayMs: TOKEN_DELAY, burst: BURST, mix: MIX, grantsAtStart: startGrants }, records }, null, 1)); console.log(`records written to ${resolve(jsonOut)}`); }
process.exitCode = failures.length === 0 ? 0 : 1;
