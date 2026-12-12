# Connecting ChatGPT to NAS Agent Pro

Updated: 2026-11-25 (Asia/Baghdad). Live Worker version: `7e1697f5-0403-4157-b4d4-ceb4e275cd25` (OAuth Durable Object storage + authorization-page `form-action` CSP fix). `node scripts/verify-chatgpt-readiness.mjs data\config.json` now passes **35 of 35** (including MCP `2026-07-28` `server/discover`, `tools/list`, and `tools/call` checks); the daemon exposes **79** remote tools (**94** local tools) with the current owner config. Note: `relay/src/index.ts` improvements on `integrate/stage-d-fixes` are not yet deployed (deployment requires owner authorization).

> **Status (2026-11-25): connected and accepted.** The connector "NAS Agent Pro MCP" is authorized in the owner's ChatGPT (web). In ordinary ChatGPT conversations it has been verified for `get_capabilities`, interactive sessions (files, edits, `npm-test`, checkpoints, Git, rollback, memory), desktop control acceptance (7/7: status, discovery, Arabic input, fitted screenshots, multi-step task with evidence, long-page browser screenshot, approval gate), and the bridge connector route (7/7). See `PROJECT_STATUS.md` and `docs/DESKTOP-CONTROL.md` section 16 for exact verified vs `NOT VERIFIED` items.

## Installed copies on other PCs (multi-device relay, 2026-11-30)

Status: **implemented and tested locally; NOT deployed.** The live Worker (`7e1697f5-0403-4157-b4d4-ceb4e275cd25`) still runs the previous single-owner code, so an installed copy gets `401` on registration until the owner approves and performs the deployment below.

Goal: install the program, see the connector link inside the program, add it to ChatGPT, approve once, and it works.

> **Superseded from 0.4.0 (2026-12-08).** The rest of this section describes the 0.2.x–0.3.x design with one enrollment key shipped in every installer. That key is in a public release and must be treated as public (`PUBLIC_RELEASE_AUDIT.md`, A1). From 0.4.0 the installer carries no key: each copy makes its own key pair, enrolls by signing a challenge, and contacts the relay only after its owner turns the remote link on. `scripts/make-enroll-key.mjs` was removed. Read `DEVICE_IDENTITY.md` for the current design; what follows is kept as the record of the legacy path, which the relay still serves until the operator removes `ENROLL_KEY_SHA256`.

How it worked up to 0.3.x:

- One shared connector URL for every copy: `https://nas-agent-relay.sufianaser.workers.dev/mcp`. The grant ChatGPT receives is bound to the device that approved it (`userId = deviceId`), so two copies never see each other's PC.
- The installer embeds the relay URL and an enrollment key in `data\config.json` (`remote.relayUrl`, `remote.enrollKey`) with conservative remote scopes: files only inside `Input` and `Output`, kinds `verify_file` and `copy_file`, interactive sessions and memory on, git, browser, computer, bridge and shell off.
- On first start the daemon writes `remote-device.id` (32 hex) and `remote-device.token` (64 hex) in its state folder and calls `POST /device/register` with the id and the SHA-256 of the token (the token itself never leaves the PC). It retries in the background (20 s; 5 minutes after 401, 403 or 409). The relay client then connects to `wss://<relay>/device?d=<id>`.
- The program has a **ChatGPT** screen (`#/connect`, opened first on an enrolled install) that shows the link with a copy button, relay status and an approval field. In ChatGPT the owner of that PC adds the custom connector, ChatGPT shows a code `ABCD-2345`, and the code is typed into the program and approved there. The old way (`remote-approve` on the CLI) still works; the CLI also has `remote-enroll`.
- The owner's own PC keeps the legacy path (no `?d=`, secret `DEVICE_TOKEN_SHA256`, no enrollment file) and cannot be unregistered.

Worker endpoints added: `POST /device/register` (gated by `ENROLL_KEY_SHA256`: 201 created, 200 same id and token, 409 different token, 400 bad format, 401 wrong key, 403 when the secret is not set, 507 at 500 devices), `/device/status` and `/device/approve` (per device: 5 wrong codes lock that device for 10 minutes, 429; plus a global limit of 60), `/device/revoke`, `/device/unregister`, and `/health?d=<id>`.

Security of the embedded key (read this): the key is inside the distributed installer and can be extracted. Anyone who has it can register devices on the relay (cost and abuse, capped at 500), but cannot reach any PC: a connection needs an approval code typed on that PC, and the owner's path is separate. Rotate with `node scripts/make-enroll-key.mjs --rotate`, then update the Worker secret and rebuild the installer. Installers already handed out keep the old key and will receive 401.

Tests (local, workerd through `wrangler dev --local`, throwaway secrets): `node test/run-e2e.mjs 8799` from `relay\`, 29 checks (registration, per-device tunnels, approval binding, revocation, offline, throttling, unregister, owner path). The real daemon against the new Worker over TLS is NOT VERIFIED (config requires `https`, local wrangler is `http`).

Deployment gate (owner decides; nothing here was done):

1. Approve the deployment.
2. Set the secret yourself, so the key never passes through a chat: `cd relay`, then `npx wrangler secret put ENROLL_KEY_SHA256` and paste the hash printed by `node scripts/make-enroll-key.mjs` (`release\enroll.key` holds the key itself, gitignored).
3. `npx wrangler deploy` (or approve it being run). Rollback versions: `c8a167a6-6edf-4bcc-965a-0831ee7240e3` and `7e1697f5-0403-4157-b4d4-ceb4e275cd25`.
4. Live check on an installed copy (status shows connected, then a real ChatGPT connection). The existing owner connector must be re-checked once after the deployment because the Durable Object code changed.

Known gaps: Uninstall does not call `/device/unregister`; an existing install keeps its old `config.json` (it is only generated when missing), so it needs the `remote` section added or a reinstall with the config removed.

## Setup card

| Field in ChatGPT | Value |
|---|---|
| Name | NAS Agent Pro |
| MCP server URL | `https://agent.nascw.net/mcp` (legacy hostname `https://nas-agent-relay.sufianaser.workers.dev/mcp` remains accepted as a secondary origin) |
| Protected Resource Metadata | `https://agent.nascw.net/.well-known/oauth-protected-resource/mcp` (`resource_name`: `NAS Agent Pro (2NAS)`, `scopes_supported`: `["mcp:use"]`) |
| Authorization Server Metadata | `https://agent.nascw.net/.well-known/oauth-authorization-server` |
| Authentication | OAuth (ChatGPT registers itself; no client id or secret to enter) |
| Scopes | leave the default (the server advertises `mcp:use`) |
| Approval | open NAS Agent Pro → Connect and approve the 8-character code (or on CLI: `npm run cli -- remote-approve <CODE> --config data\config.json`) |

Before you start, on the PC (both should look like this; the daemon is a scheduled task that starts at sign-in):

```powershell
npm run cli -- remote-status --config data\config.json
# expect: {"deviceConnected":true,"grants":0,...}
```

`grants: 0` means no authorization from my own verification runs is left, so the first grant you see afterwards is ChatGPT's. If `deviceConnected` is false, start the task: `Start-ScheduledTask -TaskName NASAgentPro-Daemon`.

## What ChatGPT requires, and where this relay stands

Requirements are from OpenAI's "Authentication" page for MCP servers and the custom-MCP help article, read on 2026-11-24. OpenAI changes these pages; re-read them if something fails.

| Requirement | Status |
|---|---|
| Public HTTPS MCP endpoint, Streamable HTTP | `https://agent.nascw.net/mcp` (legacy `https://nas-agent-relay.sufianaser.workers.dev/mcp` also recognized). Initialize answered at protocol versions 2026-07-28, 2025-11-25, 2025-06-18, 2025-03-26 and 2024-11-05; MCP `2026-07-28` (`server/discover`, `tools/list`, `tools/call`) verified by `verify-chatgpt-readiness.mjs` (35/35); `notifications/initialized` returns 202; `ping`, unknown methods and `tools/list` behave; `GET /mcp` answers 405 (the optional server-to-client stream is not offered). |
| `401` with `WWW-Authenticate` pointing at the protected-resource metadata | Yes, with `resource_metadata` pointing to `/.well-known/oauth-protected-resource/mcp`. |
| Protected-resource metadata: `resource`, `resource_name`, `authorization_servers`, `scopes_supported` | Yes, served at `https://agent.nascw.net/.well-known/oauth-protected-resource/mcp` with `resource_name: "NAS Agent Pro (2NAS)"` and `scopes_supported: ["mcp:use"]`. |
| Authorization-server metadata: `issuer` identical to the listed authorization server, endpoints, S256, `none` client auth | Yes (exact string match checked). |
| Client registration | Dynamic client registration. Client ID Metadata Documents are not offered (`client_id_metadata_document_supported: false`); ChatGPT supports both. |
| `resource` on authorization and token requests | Accepted and bound to the token. |
| Issuer identification (RFC 9207): `iss` in every authorization response, advertised with `authorization_response_iss_parameter_supported: true` | Yes, checked in the redirect. ChatGPT therefore uses its stable redirect URI `https://chatgpt.com/connector_platform_oauth_redirect`; the callback-id form `https://chatgpt.com/connector/oauth/{id}` also works. Both were run through the full flow. |
| Redirect URIs | Only `chatgpt.com`, `claude.ai` and loopback hosts are accepted at authorization; anything else is refused. |
| Refresh tokens | Issued, rotated, and accepted at once. Access tokens live 3600 seconds. |
| Tool definitions | 79 remote tools (94 local tools) with the current owner config; every name is valid, every tool has a real description and an object input schema, no `$ref` or `$defs`, one `tools/list` page. |
| Tool hints | Every tool states `readOnlyHint`; every other tool states `destructiveHint`. ChatGPT decides confirmations from these, so routine reads, edits and checks inside the granted scope should not prompt. Rollback and memory deletion are marked destructive. |
| Read-only pair `search` and `fetch` | Offered, read-only. They cover notes, work items and known conversations. |

## Plan caveat (read this before expecting the action tools)

OpenAI's help article says custom MCP servers have full MCP support on ChatGPT Business and Enterprise/Edu on the web, and that Pro users can connect custom MCP servers with read and fetch permissions. If your plan only allows read and fetch, ChatGPT may offer `search` and `fetch` but not the 50-odd action tools. Which plan does what is OpenAI's to say and has changed before; it could not be verified from here. The same article says ChatGPT may ask for confirmation, or block, actions it judges risky, whatever the hints say.

## Steps (owner)

1. **Done: the OAuth storage fix is deployed** (`docs/OAUTH-INVESTIGATION.md` section 10; rollback target `c8a167a6-6edf-4bcc-965a-0831ee7240e3`). Nothing to do.
2. In ChatGPT on the web, add a custom MCP server (Settings → Apps / Connectors). URL: `https://agent.nascw.net/mcp`. Authentication: OAuth. Name: NAS Agent Pro.
3. ChatGPT registers itself and opens `https://agent.nascw.net/authorize` (displaying the official NAS Agent Pro icon and an 8-character code like `ABCD-EFGH`). The page waits; nothing completes until you approve on the PC.
4. On the PC, in `G:\PROJECTS\NAS Agent Pro`:

```powershell
npm run cli -- remote-approve ABCD-EFGH --config data\config.json
```

   The code expires after ten minutes. The page then finishes the authorization by itself.
5. Check: `npm run cli -- remote-status --config data\config.json` shows `deviceConnected: true` and `grants: 1`.
6. Start a new chat, enable the connector for it, and try the prompts below.

## Custom MCP Connector Icon Refresh & Portable Plugin ZIP Package

- **Canonical icon provenance:** `integrations/chatgpt/assets/icon.png` is an unmodified copy of `ui/public/nasai/nasai-app-icon.png` (SHA-256 `85d406b6860631a39e8afb085a80fd63157deb5befac919780966a89f13c9712`). The live relay also serves the canonical favicon/icon suite from `ui/build/nas-agent-pro.ico` (SHA-256 `618d0c4db6642ada9099e630d991e4501509ec9a3799f67a13c6c19c2b9ce44a`) at `/favicon.ico`, `/favicon.png`, `/icon.png`, and on `/authorize`.
- **Refreshing an existing ChatGPT Custom MCP Connector icon:**
  1. Ensure the latest relay Worker is deployed to `https://agent.nascw.net`.
  2. In ChatGPT → **Settings → Apps / Connectors**, point the connector at `https://agent.nascw.net/mcp` (replace any old `workers.dev` entry) and click **Refresh tools** — or remove and re-add the custom connector if ChatGPT caches the prior favicon.
- **Uploading the OpenAI Portable Agent Plugin ZIP:**
  1. The portable plugin manifest lives in `integrations/chatgpt/` (`plugin.json`, `mcp.json`, and `assets/icon.png`), declaring `extensions["com.openai"].interface` (`displayName`, `developerName`, `logo`, `composerIcon`, `websiteURL`, `privacyPolicyURL`, `termsOfServiceURL`).
  2. Package a root-level ZIP containing `plugin.json`, `mcp.json`, and `assets/`:
     ```powershell
     Compress-Archive -Path integrations\chatgpt\plugin.json, integrations\chatgpt\mcp.json, integrations\chatgpt\assets -DestinationPath release\nas-agent-pro-chatgpt-plugin.zip -Force
     ```
  3. Upload the ZIP in the **OpenAI Developer Platform → Plugins Dashboard** under the NAS CodeWorks publisher account, verify the rendered icon and `https://agent.nascw.net/mcp` OAuth flow, and submit when ready. See `integrations/chatgpt/SUBMISSION.md` for full submission details.

## First conversation (test script)

Ask ChatGPT, one at a time:

1. "Use NAS Agent Pro: get its capabilities and tell me what you can do." It should list sessions, files, Git, memory, browser, bridge, and the remote workspace root.
2. "Open a session on `G:\PROJECTS\NAS Agent Pro\remote\chat-demo` (create nothing else), write a small `sum.js` with a bug and a `sum.test.js`, run the `npm-test` check, and tell me it fails." The folder must exist first: create it yourself.
3. "Fix the bug with an edit, verify again, and show me the diff." Then "make a commit on a new branch".
4. "Make a bad change, then roll back to the checkpoint."
5. "Save a note about what you did, start a work item, and tell me its id." In a new chat: "Resume that work item."
6. "Hand this review to Claude and give me its answer" (Claude Code channel, read-only).
7. "Open example.com in the browser and take a screenshot." Whether the image renders is unknown.

If something is refused, the error text says why; that text is the intended behaviour more often than a fault (outside the remote workspace, credential file names, no `push`).

## When something goes wrong

| Symptom | Cause and action |
|---|---|
| "The NAS Agent PC is offline" (503) | The daemon is not running or the tunnel dropped. `Get-ScheduledTask NASAgentPro-Daemon`; start it. `https://agent.nascw.net/health` should say `deviceConnected: true`. |
| 504 after 25 seconds | The PC did not answer in time; a half-open connection. Restart the daemon task. Long commands should be polled with `run_status`, not waited for. |
| `invalid_token` or 401 on every call | The authorization was revoked or replaced (a global `remote-revoke` kills every grant). Remove and re-add the connector. |
| `invalid_grant` while connecting | The code was used twice or expired; start the connection again. The library revokes a grant whose code is replayed. |
| Page stays on "approved, completing" after the code was approved | Fixed in Worker `7e1697f5…`: the page allows its form to redirect to the validated redirect URI's origin. If it returns, check the CSP header of `/authorize` with `verify-chatgpt-readiness.mjs`. |
| "Refresh tools" says "Couldn't update the app" | See `data\relay-refused.log` on the PC (method, protocol version header and the daemon's refusal; never arguments). The 2026-07-28 revision needs `Mcp-Method`/`Mcp-Name`, which the daemon rebuilds from the body. A new MCP revision may need a similar adjustment. |
| Approval page never completes | The code was not approved within ten minutes, or the browser lost its cookie; reload and approve the new code. |
| `needs_human` from a bridge call | A sign-in or verification page is showing in the bridge profile; see `docs/BRIDGE.md`. |
| Tools missing | The plan may limit connectors (see the caveat), or a switch in `remote.interactive` is off. `get_capabilities` shows what is on. |

## Revoking

Revocation is now exact and immediate: the grant count is right straight after a connection, and a revoke removes exactly the grants that exist and refuses their tokens at once (measured live on the new Worker).

- Everything at once: `npm run cli -- remote-revoke --config data\config.json` (kills the ChatGPT grant too).
- Without deleting the connector in ChatGPT, set `remote.interactive` switches to false and restart the daemon; the tools disappear at the next `tools/list`.

## Not verified

Live ChatGPT write, interactive, and image tool calls against the `integrate/stage-d-fixes` (`2ddd1d0`) build (earlier interactive, desktop, and bridge connector runs passed on `feature/universal-desktop-control`), undeployed `relay/src/index.ts` changes (pending owner-authorized `wrangler deploy`), the Claude (`claude.ai`) side of the connector two-way, and plan-dependent limits across other ChatGPT tiers.
