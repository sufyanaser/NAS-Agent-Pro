# Connecting ChatGPT to NAS Agent Pro

Updated: 2026-11-24 (Asia/Baghdad), after the OAuth storage fix was deployed (Worker version `448f39d3-e233-4df3-9e7e-5fcef7adb568`). Everything that can be checked without a ChatGPT account has been checked against the live relay on that version (`node scripts/verify-chatgpt-readiness.mjs data\config.json`, 29 of 29; the full workflow 55 of 55). What remains needs you: adding the connector in ChatGPT and approving it on the PC.

> **Status (2026-11-24, night): connected.** The connector "NAS Agent Pro MCP" is authorized in the owner's ChatGPT (web) and a conversation with `@NAS Agent Pro MCP` called `get_capabilities` through the relay. Two defects had to be fixed first: the authorization page's `form-action` rule (Worker version `7e1697f5…`) and ChatGPT's newer MCP protocol revision 2026-07-28, whose `server/discover` request needs `Mcp-Method`/`Mcp-Name` headers (daemon, `src/relay-client.ts`). Details: `PROJECT_STATUS.md`, `docs/OAUTH-INVESTIGATION.md` section 11. Only the read-only call is verified from ChatGPT so far.

## Setup card

| Field in ChatGPT | Value |
|---|---|
| Name | NAS Agent Pro |
| MCP server URL | `https://nas-agent-relay.sufianaser.workers.dev/mcp` |
| Authentication | OAuth (ChatGPT registers itself; no client id or secret to enter) |
| Scopes | leave the default (the server advertises `mcp:use`) |
| Approval | on the PC, in `G:\PROJECTS\NAS Agent Pro`: `npm run cli -- remote-approve <CODE> --config data\config.json` |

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
| Public HTTPS MCP endpoint, Streamable HTTP | `https://nas-agent-relay.sufianaser.workers.dev/mcp`. Initialize answered at protocol versions 2025-11-25, 2025-06-18, 2025-03-26 and 2024-11-05; `notifications/initialized` returns 202; `ping`, unknown methods and `tools/list` behave; `GET /mcp` answers 405 (the optional server-to-client stream is not offered). |
| `401` with `WWW-Authenticate` pointing at the protected-resource metadata | Yes, with `resource_metadata`. |
| Protected-resource metadata: `resource`, `authorization_servers` | Yes. |
| Authorization-server metadata: `issuer` identical to the listed authorization server, endpoints, S256, `none` client auth | Yes (exact string match checked). |
| Client registration | Dynamic client registration. Client ID Metadata Documents are not offered (`client_id_metadata_document_supported: false`); ChatGPT supports both. |
| `resource` on authorization and token requests | Accepted and bound to the token. |
| Issuer identification (RFC 9207): `iss` in every authorization response, advertised with `authorization_response_iss_parameter_supported: true` | Yes, checked in the redirect. ChatGPT therefore uses its stable redirect URI `https://chatgpt.com/connector_platform_oauth_redirect`; the callback-id form `https://chatgpt.com/connector/oauth/{id}` also works. Both were run through the full flow. |
| Redirect URIs | Only `chatgpt.com`, `claude.ai` and loopback hosts are accepted at authorization; anything else is refused. |
| Refresh tokens | Issued, rotated, and accepted at once. Access tokens live 3600 seconds. |
| Tool definitions | 54 tools; every name is valid, every tool has a real description and an object input schema, no `$ref` or `$defs`, one `tools/list` page of 39 KB. |
| Tool hints | Every tool states `readOnlyHint`; every other tool states `destructiveHint`. ChatGPT decides confirmations from these, so routine reads, edits and checks inside the granted scope should not prompt. Rollback and memory deletion are marked destructive. |
| Read-only pair `search` and `fetch` | Offered, read-only. They cover notes, work items and known conversations. |

## Plan caveat (read this before expecting the action tools)

OpenAI's help article says custom MCP servers have full MCP support on ChatGPT Business and Enterprise/Edu on the web, and that Pro users can connect custom MCP servers with read and fetch permissions. If your plan only allows read and fetch, ChatGPT may offer `search` and `fetch` but not the 50-odd action tools. Which plan does what is OpenAI's to say and has changed before; it could not be verified from here. The same article says ChatGPT may ask for confirmation, or block, actions it judges risky, whatever the hints say.

## Steps (owner)

1. **Done: the OAuth storage fix is deployed** (`docs/OAUTH-INVESTIGATION.md` section 10; rollback target `c8a167a6-6edf-4bcc-965a-0831ee7240e3`). Nothing to do.
2. In ChatGPT on the web, add a custom MCP server (Settings, then Connectors or Plugins, depending on the current layout). URL: `https://nas-agent-relay.sufianaser.workers.dev/mcp`. Authentication: OAuth. Name: NAS Agent Pro.
3. ChatGPT registers itself, opens the relay's authorization page, which shows a code like `ABCD-EFGH`. The page waits; nothing completes until you approve on the PC.
4. On the PC, in `G:\PROJECTS\NAS Agent Pro`:

```powershell
npm run cli -- remote-approve ABCD-EFGH --config data\config.json
```

   The code expires after ten minutes. The page then finishes the authorization by itself.
5. Check: `npm run cli -- remote-status --config data\config.json` shows `deviceConnected: true` and `grants: 1`.
6. Start a new chat, enable the connector for it, and try the prompts below.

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
| "The NAS Agent PC is offline" (503) | The daemon is not running or the tunnel dropped. `Get-ScheduledTask NASAgentPro-Daemon`; start it. `https://nas-agent-relay.sufianaser.workers.dev/health` should say `deviceConnected: true`. |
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

A real ChatGPT conversation, image results in ChatGPT, the number of tools your plan accepts, and ChatGPT's own confirmation behaviour. Everything above the line "Steps" was checked with scripts that behave like ChatGPT's client; they are not ChatGPT.
