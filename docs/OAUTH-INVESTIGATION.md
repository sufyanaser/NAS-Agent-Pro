# OAuth relay: intermittent failure investigation

Date: 2026-11-24 (Asia/Baghdad). Branch: `feature/interactive-sessions` (nothing committed by this work).
Scope: diagnosis, evidence and a prepared fix. Nothing was deployed; `relay/src/*`, `relay/wrangler.jsonc` and every Cloudflare resource are unchanged.

## 1. Result in one paragraph

The one unexplained failure (1 run in 7, earlier in the day) is still not explained, and it did not recur: a new read-mostly probe ran the full OAuth flow 34 times against the live relay with 0 failures in 374 step attempts. The most likely real-world causes are not the one first suspected. Ranked by likelihood of hurting a real ChatGPT connection: (1) the global revocation design, which kills every grant, including the owner's ChatGPT grant, whenever `remote-revoke` or `scripts/verify-remote.mjs` runs, and leaves refresh working while `/mcp` stays at 401; (2) the Workers KV limits on the grant key (1 write per second per key, stale overwrites for up to 60 s); (3) KV cross-location propagation and negative caching; (4) a half-open or absent daemon WebSocket answering 503 or 504. KV eventual consistency is a documented, real risk but weaker than assumed for this flow, and it could not be tested from one location. A fix for it is prepared in `relay/proposed/` and needs the owner's approval to deploy.

## 2. Every place a KV read depends on a write made moments earlier

Library: `@cloudflare/workers-oauth-provider` 1.3.0 installed (`relay/package.json` asks for `^1.2.4`; the lock file resolves 1.3.0). It reads `env.OAUTH_KV` with `get(key)`, `get(key,{type:'json'})`, `put` (with `expirationTtl`, `expiration`, `metadata`), `delete` and `list({prefix,limit,cursor})`. It never passes `cacheTtl`, so KV's default 60 s applies, and 1.3.0 has no option to change the store or the TTL (checked in `dist/oauth-provider.d.ts` and the docs folder; a source comment refers to future "serialised storage", issue 237).

Cloudflare documentation (checked 2026-11-24): a write is visible at once in the location that made it and "may take up to 60 seconds or more" elsewhere; negative lookups (key not found) are cached too; writes to the binding are limited to 1 per second per key (429 beyond that). A cold read in a location that never read the key goes to the central store, so a brand-new random key is much less exposed than a key that is overwritten or that a location already looked up.

| Step | Write | Read that depends on it | Fails under KV effects as | What the client sees |
|---|---|---|---|---|
| `/register` | `client:<id>` (no TTL) | `/authorize` (`parseAuthRequest`, `lookupClient`, `index.ts:136`), `completeAuthorization`, `/token` client lookup | key not visible in the browser's location | `/authorize` renders the Arabic "invalid request" page with HTTP 200 (the Worker catches the library error); `/token` answers 401 `invalid_client` "Client not found". Exposure: low, the id is random and nobody reads it before registration, and seconds pass before the redirect |
| `/authorize/complete` | `grant:owner:<g>` (TTL 600 s, metadata) | `/token` code exchange | stale or missing grant at the ChatGPT backend's location (not the browser's) | 400 `invalid_grant` "Grant not found or authorization code expired". This is the hop most exposed to cross-location effects: browser (user's location) writes, ChatGPT backend reads. Exposure: low-medium; a never-cached key is fetched from the central store |
| `/token` (code) | rewrites the same `grant:owner:<g>` key (removes the code material), writes `token:owner:<g>:<h>` | first `/mcp` call | (a) second write to the grant key within 1 s of the first; (b) token key not yet visible where `/mcp` lands | (a) 429 `temporarily_unavailable`, `Retry-After: 30` (the library maps the KV 429); (b) 401 `invalid_token` "Invalid access token". If a retry happens at the same location after a miss, the miss is served from cache for up to 60 s, so a one-off becomes a minute of 401 |
| `/token` retry with a used code | n/a | grant read | stale copy still holds the code material, so a second set of tokens is issued; fresh copy gives `code_replayed` | 400 `invalid_grant` "Authorization code already used", and the library revokes the whole grant. Same result with a strongly consistent store: a client that repeats `/token` after success loses its grant by design |
| `/token` (refresh) | rewrites the grant key (rotation, keeps one previous refresh token), writes a new token key | next refresh, `/mcp` | two rotations within 60 s seen from different locations; two rotations inside 1 s | 400 `invalid_grant` "Invalid refresh token" or 429 |
| `/mcp` | none | `token:owner:<g>:<h>` | see above | 401 `invalid_token` with `WWW-Authenticate: Bearer error="invalid_token"` |
| `/device/status`, `/device/revoke` | none | `list({prefix:'grant:owner:'})` then `get` per key | list does not show grants written seconds ago | wrong `grants` count; `revoked` too low. Measured, see section 4 |
| Approval, revocation cutoff, `x-grant-issued` check | Durable Object storage | Durable Object | not affected (strongly consistent) | n/a |

Concurrency inside the library is also not atomic (read, then write, with no compare-and-set): two parallel `/token` calls for one code can both pass the "code not yet used" check.

## 3. Other causes in this system

- Revocation design (`index.ts:120-127`, `ApiHandler`, `DeviceTunnel /rpc`). `remote-revoke` sets one cutoff (`revokedBefore`) in the Durable Object; `/rpc` rejects any request whose grant `issuedAt` is at or below it with 401 "This authorization was revoked". The cutoff is global, not per grant, and `scripts/verify-remote.mjs` calls `remote-revoke` as its last step. So any verification run, or any manual `remote-revoke`, invalidates the owner's ChatGPT authorization. Revoking also deletes grants through `listUserGrants`, which lags: in this investigation `remote-revoke` reported `revoked: 0` after 2 fresh grants and `revoked: 19` after 20. A grant that survives the delete can still refresh (refresh keeps the old `issuedAt` in its props because no `tokenExchangeCallback` is set), so the client would refresh successfully and then get 401 on every `/mcp` call. That last interaction is derived from reading the code; I did not exercise it.
- Daemon offline or half-open socket (`DeviceTunnel /rpc`, `src/relay-client.ts`). No socket gives 503 with `retry-after: 30`. A socket that died without a close (PC sleep, network change) still counts as connected (`/health` says `deviceConnected: true`), the request waits the full 25 s and returns 504. The Durable Object has no liveness check beyond answering the daemon's 25 s ping.
- Socket replacement. A new daemon connection closes the old one (`close(4000)`); an RPC in flight on the old socket is never answered (the daemon only replies on its current open socket) and ends as 504 after 25 s. Narrow window around reconnects.
- Timeouts. The daemon aborts its local answer at 20 s (500 "Local MCP response timed out"), the Durable Object gives up at 25 s (504). The order is consistent; the 25 s `waiting` map is in memory, but a pending request keeps the object awake, so eviction mid-request is unlikely. The tools exposed are submit/status calls and answer in milliseconds, so this is low.
- `x-grant-issued` itself. `issuedAt` is set from `Date.now()` at completion and compared with a millisecond cutoff; a tie is treated as revoked. Negligible.

## 4. Probe and real results

Tool: `scripts/probe-oauth.mjs [runs]` (options: `--token-delay`, `--burst`, `--mix`, `--no-refresh`, `--pause`, `--json`, `--no-revoke`, `--cleanup-own`). Each run: register, authorize, approve through `dist/src/cli.js remote-approve`, complete, token, `tools/list` at +0 (back to back with the token response), a parallel burst of `tools/list` released at the same instant, `tools/list` at +1 s and +5 s, one refresh rotation, then `tools/list` with the new token. Only `tools/list` is called, so no job is created. It records timestamps, status, colo (from `cf-ray`) and scrubbed error text, prints a per-step table, and never prints tokens, codes or secrets. Each request uses its own TLS connection.

Safety logic, as run: it reads `remote-status` first; with `grants > 0` it never calls `remote-revoke`. It calls it only when the count was 0 at the start and the end count does not exceed what the probe created. With `--cleanup-own` it revokes only its own grants through the standard token-revocation endpoint, using its own tokens.

Runs against `https://nas-agent-relay.sufianaser.workers.dev` from this PC (Cloudflare colo FRA for every request), daemon connected, started with 0 grants:

| Run | Runs | Burst | Step attempts | Failures |
|---|---|---|---|---|
| smoke | 2 | 3 | 22 | 0 |
| main | 20 | 3 | 220 | 0 |
| `--mix` (IPv6 not reachable, so same as default) | 10 | 6 | 110 | 0 |
| `--cleanup-own` | 2 | 2 | 22 | 0 |
| Total | 34 | | 374 | 0 |

There were 266 `/mcp` calls in total (130 of them parallel burst calls); all returned 200. Step timing in the 20-run main set (ms, includes TLS handshake; approve is the local CLI process): register p50 334 / p95 616, authorize 293 / 352, approve 689 / 762, complete 408 / 537, token 403 / 580, first `/mcp` 391 / 702, burst 385 / 505, `/mcp` +1 s 373 / 454, +5 s 377 / 462, refresh 440 / 562, `/mcp` after refresh 369 / 474. HTTP status distribution: 201 x20 (register), 200 (authorize, approve, token, every `/mcp`, refresh), 302 x20 (complete).

What the numbers say:
- Token exchange sent within about a second of the grant write (all 34 were) never returned the KV 429 and never missed the grant. The documented one-write-per-second limit did not bite on this pattern.
- Token followed by `/mcp` with no delay, a parallel burst, and a rotation followed by an immediate call all succeeded. Where a location serves both, read-your-write holds.
- Grant listing lags: `remote-revoke` reported 0 of 2 and 19 of 20 grants right after they were created, and the count seen by `remote-status` at the start of later runs (3, then 16) did not match what had been created and revoked. This is the only KV inconsistency actually observed.
- Own-grant cleanup works: 2 of 2 revoked, the last access token then got 401.

What could not be tested: every request came from one location (FRA, IPv4 only), so cross-location staleness and negative caching, and the real ChatGPT backend, are untested. The probe prints "runs where /token and the first /mcp were served from different colos: 0 of N".

Side effect to know about: the smoke run and the 20-run set each started with `grants = 0` and ended with `remote-revoke`, as intended. The `--mix` run then saw 3 leftover grants, all created by the earlier probe runs (listing lag had hidden them from the revokes), so it correctly skipped the global revoke and left its own 10 grants active, with their tokens discarded when the process exited. `remote-status` now reports 16 grants, all believed to come from these probes (the status file says the owner has not added the connector; I could not prove that from the count alone). They hold no usable secret, but the owner may want to run `npm run cli -- remote-revoke --config data\config.json` once while nothing real is connected. I did not run it, because the rule was never to revoke when grants existed at the start.

## 5. Ranked causes

| Rank | Cause | Evidence | Status |
|---|---|---|---|
| 1 | Global revocation cutoff run by `verify-remote.mjs` / `remote-revoke` kills the owner's ChatGPT grant; surviving grants refresh but get 401 on `/mcp` | Code in `index.ts` and `verify-remote.mjs`; list lag measured (0/2, 19/20) | Code-proven for the kill; the refresh-then-401 state is inferred, not run. Not yet applicable (no real grant exists) |
| 2 | KV 1-write-per-second and stale-overwrite on the grant key (`/token`, refresh) | Cloudflare docs; library maps the 429; the grant key is written at completion, at the code exchange and at every refresh | Not reproduced in 34 runs; documented behaviour |
| 3 | KV cross-location propagation / negative cache between browser, ChatGPT backend `/token` and `/mcp` | Cloudflare docs; library has no cacheTtl or storage option | Suspected; not testable from one location; low-medium for random fresh keys |
| 4 | Daemon offline (503) or half-open socket (504) | Code; the `--restart-task` check of `verify-remote.mjs` already expects 503/504 | Plausible in daily use (sleep, network change); not seen in the probe |
| 5 | In-flight RPC lost on socket replacement; 20 s/25 s timeouts | Code | Low |
| 6 | The one earlier failure being outside OAuth: `verify-remote.mjs` also runs browser tasks to example.com, halt/cancel, restart and 20-60 s polls | The log says the error text was not captured | Unknown; the probe covers only OAuth plus `tools/list` and found nothing |

## 6. Proven, suspected, unknown

Proven: the dependency map in section 2 (from library source); the cutoff semantics (source); list lag (measured); 34 of 34 complete flows pass from FRA, including no-delay token-then-MCP and rotation; own-grant revocation works.
Suspected: cross-location KV effects on `/token` and `/mcp` for the real ChatGPT backend; the refresh-then-401 state after a partial revoke; a half-open socket producing 504.
Unknown: the cause of the earlier 1-in-7 failure; behaviour from other regions or from ChatGPT itself.

## 7. Prepared fix (not deployed): Durable Object storage for the OAuth library

Files in `relay/proposed/`: `oauth-store.ts`, `index.patch`, `e2e-node.mjs`, `APPLY.md`.

- Design: `OAuthStore` runs inside the existing `DeviceTunnel` object over its SQLite storage (table `oauth_kv`: key, value, metadata, expiry), implementing exactly the KV calls the library makes: `get` text or json, `put` with `expirationTtl`/`expiration`/`metadata`, `delete`, and `list` with prefix, limit and cursor returning name, expiration and metadata. `DurableKv` is handed to the library as `env.OAUTH_KV` by wrapping the default export (`{ ...env, OAUTH_KV: durableKv(env) }`); each call is one `fetch` to the object on a new internal `/kv` route that public routes never reach. No `wrangler.jsonc` change: the existing `v1` migration already makes `DeviceTunnel` a SQLite class.
- Effect: read-your-write from every location, exact grant listing and revocation, no one-write-per-second limit, no negative caching. It does not change the replay-revokes-grant rule or the global cutoff.
- Smaller mitigation: none found. The library has no cacheTtl or storage option in 1.3.0; retrying a read at the same location returns the cached miss, so a retry wrapper would not help. Operational mitigations that cost nothing: do not run `verify-remote.mjs` or `remote-revoke` once ChatGPT is connected, or first change revocation to per-grant.
- Checks run: `npm --prefix relay run typecheck` before: PASS; after (relay/src untouched, so unchanged): PASS. `relay/proposed/oauth-store.ts` type-checked separately with a temporary tsconfig (deleted afterwards): PASS. The patched `index.ts` plus `oauth-store.ts` type-checked in a scratch copy (deleted): PASS. `git apply --check relay/proposed/index.patch`: PASS. `node relay/proposed/e2e-node.mjs` (real library, in-memory SQLite stand-in for the Durable Object storage): 16 of 16 PASS, covering registration then immediate authorize, code exchange immediately after authorization, immediate refresh rotation, previous-token tolerance, exact grant listing, replay refusal and revocation.
- First pass, NOT VERIFIED: behaviour inside the real Workers runtime. This was closed in the second pass, section 9.
- Risks: every OAuth read and every `/mcp` token check now goes through one Durable Object (already a single point for the tunnel, adds a hop that is far for distant locations); records move out of KV, so connected clients must connect again once (today only probe junk exists); a bug in the adapter would break authorization, which is why the offline test and a local smoke test should precede deployment; KV data is left in place for rollback.

## 8. What the owner must approve

- Deploying a Worker change (`npx wrangler deploy`) for the storage fix. Deployment is the owner's action; nothing was deployed here.
- Whether to change revocation to per-grant (affects OAuth behaviour; not prepared).
- Done on the owner's instruction (second pass): `remote-revoke` was run. It removed 16 records, a second run removed the 5 that the first listing had not shown (the listing lag again), and `remote-status` then reported 0 grants.
- Next evidence that would settle the KV question: run the probe's authorize/complete from this PC and `/token` plus `/mcp` from a machine in another region (for example a cloud shell); this was not possible here.

## 9. Second pass: review and runtime test of the prepared fix (2026-11-24, evening)

### Review of `oauth-store.ts` and `index.patch`

Read line by line against the library's actual calls (`get`, `put`, `delete`, `list` on `OAUTH_KV`; no `getWithMetadata`, checked by search of the installed 1.3.0 build). Findings:

- **Correct as designed.** Expiry (`expirationTtl` and absolute `expiration`), metadata round trip, prefix listing with a last-key cursor and a one-row look-ahead for `list_complete`, text and JSON reads. Expired rows are filtered on read and removed on write, so no alarm is needed.
- **Boundary.** The `/kv` route exists only inside the Durable Object and is reached only through the Worker's stub call with a fixed path; no public route forwards to it. The object is not publicly addressable.
- **Concurrency.** Each operation is one synchronous SQL statement inside the object, so single operations are atomic and ordered. The library's own read-then-write sequences are still not atomic (two parallel `/token` calls for one code can both pass the "unused" check); the store does not make that worse and does not fix it.
- **Load.** Every `/mcp` call now makes extra round trips to the one object that already carries the tunnel. Measured locally: `/mcp` p50 6 ms. From a distant location the extra hop is the object's round-trip time; the object is single-homed, as the tunnel already was.
- **Not changed, by design:** replayed authorization codes revoke the grant; the global revocation cutoff.
- No defects found that required changing `oauth-store.ts` or `index.patch`.

### Runtime test in the real Workers runtime

`relay/proposed/e2e-runtime.mjs` runs against a patched scratch copy of the Worker served by `wrangler dev --local` (wrangler 4.168, library 1.3.0), with a stand-in for the PC's WebSocket and a throwaway device token. The live relay is not involved. The scratch copy typechecks.

| Check | Result |
|---|---|
| 10 complete OAuth flows, first `/mcp` call with no delay | PASS, 0 failures, `/mcp` p50 6 ms |
| 20 parallel `/mcp` calls on one token | PASS, all 200 |
| Refresh rotation, new access token accepted at once | PASS |
| Grant count exact immediately after creation | PASS (baseline-relative) |
| Replayed authorization code refused; the library then revokes that grant and its tokens stop at once | PASS |
| Revoking one grant through the token endpoint: access token refused with no delay | PASS |
| Global revoke: exact count removed, none left, every earlier token refused at once | PASS |
| PC offline: a valid token gets 503, not a token error | PASS |
| **Restart persistence:** a token issued, then the whole Worker process tree stopped and started again on the same state, the token still recognised | PASS (HTTP 200, different process) |
| The same suite after the restart | PASS, 11 of 11 |
| Control: the identical suite on the **unpatched** Worker (local KV) | PASS, 11 of 11 |

What this shows: the patched Worker runs in workerd (the spread of `env` works, the Durable Object SQL store works, it persists across a restart), and it behaves the same as the unpatched one for every flow. What it cannot show: the consistency benefit itself. Local KV emulation is strongly consistent, so the unpatched control also passes; the benefit exists only against real cross-location KV, where it comes from the design (one serialised object) and from the measured listing lag on the live relay (0 of 2 and 19 of 20 records seen right after creation). So the claim is "equivalent behaviour, persistent, and strongly consistent by construction", not "a measured improvement on the live site".

### Deployment runbook (owner)

```powershell
cd "G:\PROJECTS\NAS Agent Pro\relay"
copy proposed\oauth-store.ts src\oauth-store.ts
git apply proposed\index.patch
npm run typecheck
node proposed\e2e-node.mjs                  # offline, 16 checks
npx wrangler deploy
cd ..
node scripts\verify-remote.mjs data\config.json
node scripts\verify-workflow.mjs data\config.json
node scripts\verify-chatgpt-readiness.mjs data\config.json
```

Expected effects: existing OAuth records in KV stop being visible, so every connected client connects once more (nothing real is connected now). The `PUBLIC_ORIGIN` constant must stay as the deployed origin. Rollback: `git apply -R proposed\index.patch`, delete `src\oauth-store.ts`, `npx wrangler deploy`; records written to the object meanwhile are not visible to the old code. The KV binding can stay in `wrangler.jsonc`.

### State after this pass

Live grants: 0 (`remote-status`). Nothing deployed, `relay/src` unchanged. The earlier 1-in-7 failure is still unexplained; no OAuth failure has occurred in the 34 probe runs, the readiness check or the workflow runs since. A real ChatGPT connection remains the only test of the cross-location suspicion.

## 10. Deployment (2026-11-24, late evening, on the owner's instruction)

The reviewed storage fix is **deployed** and verified live.

### Checkpoint and rollback

- Git: annotated tag `rollback/pre-oauth-do-store` on `1488b71` (the repository state that matched the live Worker; `relay/src` had not changed since the previous deployment). Work was done on branch `deploy/oauth-do-store`.
- Cloudflare: the version serving all traffic before the change was `c8a167a6-6edf-4bcc-965a-0831ee7240e3`; the deployment created `448f39d3-e233-4df3-9e7e-5fcef7adb568`. Deployments are listed with `npx wrangler deployments list --name nas-agent-relay` (run in `relay`).
- Private config backed up as `data/config.pre-oauth-deploy.json` (and found byte-identical to the live config afterwards). KV held 83 dead test client registrations and no grants or tokens, so nothing needed saving.
- **Rollback:** from `relay`, `npx wrangler rollback c8a167a6-6edf-4bcc-965a-0831ee7240e3 --name nas-agent-relay`; or `git switch` to the tag, `npx wrangler deploy`. Effect: OAuth records written to the Durable Object are not visible to the old code, so any connected client must connect again once; the Worker's secrets and bindings are unchanged either way. The rollback was documented and its target confirmed in the deployment list; it was not executed.

### What was deployed

`relay/src/oauth-store.ts` (new, identical to `proposed/oauth-store.ts`) and the four edits of `index.patch` in `relay/src/index.ts`. Git rejected the patch at first because the working copy has CRLF line endings; `git apply --ignore-whitespace` applied it, and the result was compared with the source that passed the runtime test: identical apart from the local origin constant. Typecheck, the offline adapter test and a dry-run bundle (282.6 KiB, same bindings) passed before uploading. `DEVICE_TOKEN_SHA256` was confirmed present as a secret. No `wrangler.jsonc` change.

### Results after deployment (live relay)

| Check | Result |
|---|---|
| Daemon tunnel after the Durable Object restart | reconnected on its own within 5 seconds |
| ChatGPT readiness (`verify-chatgpt-readiness.mjs`) | 29 of 29 PASS |
| Remote regression (`verify-remote.mjs`) | 25 of 25 PASS |
| Complete workflow (`verify-workflow.mjs`) | 55 of 55 PASS; own-grant revocation effective in 0 s |
| Local hub and path guard (`verify-local.mjs`) | 22 PASS, 1 FAIL (optional `bonsai-local` not running; unchanged) |
| Desktop tools (`verify-interactive-local.mjs`) | 8 of 8 PASS |
| Token issued, then used after 1.4 idle minutes, refreshed, revoked | access 200; refresh 200; after revoke 401 |
| Second token, idle for **10.5 minutes** (the Durable Object had gone to sleep), then used, refreshed, revoked | access 200; refresh 200; after revoke 401 |
| **Exact grant count right after creating 4 grants** | 4 (the old Worker listed 0 of 2 and 19 of 20) |
| **Global revoke** | removed exactly 4, `remote-status` 0 at once, all 3 earlier tokens 401 at once (the old Worker left 5 of 21 records after the first revoke) |
| KV namespace after dozens of registrations and flows | still 84 keys, all dead `client:` entries: the library no longer writes OAuth records to KV |
| Tools, hints, schemas, scope, roots, enabled commands, both OAuth metadata documents before vs after | identical |
| Private config before vs after | byte-identical |

The repository checks pass with the change: typecheck, lint, build, 50 of 50 tests, relay typecheck, offline adapter test.

### What this does and does not show

It shows that the Worker behaves exactly as before for every client-visible flow, that OAuth records now live in the Durable Object and persist, and that listing and revocation are exact immediately, which is where the old design visibly lagged. It does not show a change in the earlier 1-in-7 failure (it never recurred, so there is nothing to compare), nor behaviour from another region or from ChatGPT's own backend.

## 11. A browser-only defect found while connecting ChatGPT (2026-11-24, night)

**Symptom.** Adding the connector in ChatGPT on the web (Add, custom MCP server, OAuth) reached the relay's authorization page, the code was approved on the PC (`approved: true`, one grant created), and the page then stayed on "approved, completing" forever. ChatGPT never received its authorization code, so the connector could not finish connecting.

**Cause, proven.** The authorization page is served with `form-action 'self'`. When the page submits its hidden form to `/authorize/complete`, the Worker answers with a 302 to ChatGPT's redirect URI on another origin. Chromium applies the page's `form-action` rule to that redirect, so the browser refuses to follow it. Reproduced in Chrome against a local copy of the Worker: a `securitypolicyviolation` event for `form-action`, the page unchanged. Every earlier check (`verify-remote`, the probe, the workflow, the readiness script) drives the flow with HTTP calls, not a browser, so none could see it.

**Fix, tested in Chrome locally, not deployed.** Let the authorization page allow its form to redirect to the origin of the redirect URI that was just validated against the allow-list, and only that origin: `form-action 'self' https://chatgpt.com`. In the same Chrome run, the fixed copy sent the browser to `.../callback?code=...&state=...&iss=...`. No redirect rule, allow-list or token logic changes. Patch: `relay/proposed/authorize-form-action.patch` (three small hunks in `relay/src/index.ts`; applies cleanly to `HEAD`; `git apply --ignore-whitespace` from `relay`). A test mistake worth recording: reading the authorization page a second time from inside the page creates a new pending request and replaces the cookie, which looks like a failure of the fix and is not.

**Guard against regression.** `scripts/verify-chatgpt-readiness.mjs` now checks the page's CSP header for each redirect shape. Against the current live Worker it **fails 2 checks** (`form-action 'self'` only); it will pass after the patch is deployed.

**State.** The connector exists in ChatGPT as "NAS Agent Pro MCP" but is not authorized; one orphaned grant on the relay belongs to that attempt. Deploying the patch is the owner's decision. Afterwards: apply the patch, `npm --prefix relay run typecheck`, `npx wrangler deploy` (rollback target `448f39d3-e233-4df3-9e7e-5fcef7adb568`), run the readiness check, then reconnect from the connector's page in ChatGPT and approve the new code.

**Update (same night): deployed and confirmed.** On the owner's instruction the fix went live as Worker version `7e1697f5-0403-4157-b4d4-ceb4e275cd25` (rollback tag `rollback/pre-authorize-form-action`). ChatGPT then reconnected through the same authorization page and shows the account as connected; the readiness script passes 31 of 31, including the CSP check. The earlier "fails 2 checks" statements above describe the state before the deployment.

**A second, separate defect appeared right after connecting.** ChatGPT's first authenticated request is `server/discover` with `mcp-protocol-version: 2026-07-28` and per-request `_meta` keys. The daemon's SDK refused it with -32020 because the required `Mcp-Method` header was absent (the relay forwards only the body and the protocol version). The daemon now rebuilds `Mcp-Method` (and `Mcp-Name` for `tools/call`, `prompts/get`, `resources/read`, `tasks/*`) from the body; no Worker change. After that "Refresh tools" worked and `get_capabilities` was called from a ChatGPT conversation. The scripts used until then only tested 2025 protocol revisions, so they could not have seen it; a 2026-07-28 request still needs adding to `verify-chatgpt-readiness.mjs`.
