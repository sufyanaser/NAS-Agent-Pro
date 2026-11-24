# NAS Agent Pro — current status

Updated: 2026-11-24 (Asia/Baghdad)
Canonical path: `G:\PROJECTS\nas-agent`
Branch: `develop`
Latest implementation commit before this task: `8e7eb69` — Add bounded browser tasks with verified screenshots
Remote: no Git remote configured; nothing pushed.
Live relay: `https://nas-agent-relay.sufianaser.workers.dev` (Cloudflare Worker `nas-agent-relay`, deployed 2026-11-24).

## Implemented

- Node.js 24 / TypeScript local modular monolith; architecture and security boundaries are in `AGENTS.md`.
- Daemon with SQLite ledger, audit events, cancellation, persistent halt switch, and the Windows scheduled task `NASAgentPro-Daemon` (current user, limited privileges).
- Recovery: a job interrupted by halt or a graceful stop returns to the queue; a job left running by a killed process is recovered at startup; `maxAttempts` (default 5) bounds restarts; failures by a job's own error are not retried; ledger bookkeeping errors no longer stop the loop.
- Job kinds: `verify_file`, `copy_file`, `agent_task` (read-only Codex/Claude), `browser_task` (declared steps, optional `.png` screenshot, never overwrites).
- Browser network guard: start URL and every page request are refused when they target loopback, private, link-local or internal hosts, or a name resolving to one. Remote-origin tasks are always guarded. Results are labelled untrusted.
- MCP control plane with eight tools: `get_capabilities`, `submit_task`, `submit_browser_task`, `submit_agent_task`, `get_status`, `get_result`, `list_tasks`, `cancel_task`. Available over stdio, bearer-protected loopback HTTP, and the remote relay.
- Remote control plane: Cloudflare Worker in `relay/` with OAuth 2.1 (dynamic client registration, PKCE, refresh tokens) from `@cloudflare/workers-oauth-provider`, its own KV namespace, and a Durable Object that forwards MCP requests to the daemon's outbound WebSocket. Authorization is approved on the PC with `remote-approve <code>`; no password exists. Redirect hosts are limited to `chatgpt.com`, `claude.ai` and loopback.
- Remote scope in the live private config: read and write root `G:\PROJECTS\nas-agent-remote` only; all four job kinds. Remote clients see only remote-origin tasks. The local config still authorizes C: through H: for tasks submitted on the PC.
- MCP client hub for explicitly configured servers and tools.

## Verification evidence (2026-11-24)

- `npm run typecheck`: PASS. `npm run lint`: PASS. `npm test` (build and 21 tests): PASS. `npm --prefix relay run typecheck`: PASS.
- New automated tests: daemon loop end to end, cancel while running, halt requeue and resume, graceful stop and resume in a second daemon, crash recovery with retry limit, failure without retry, address classification, URL guard, blocked internal subrequest in a real Edge run, remote isolation and execution-time remote policy.
- `node scripts/verify-remote.mjs data\config.json --restart-task` against the live relay: 28 of 28 PASS. Covered: 401 without or with a made-up token, discovery metadata, registration, PKCE, approval from the PC, single-use approval, refused redirect host, tool list, capability discovery, refused paths outside the remote roots and inside the state directory, copy lifecycle, no overwrite, cancellation, invisibility of local tasks, blocked loopback browser task, public browser task marked untrusted, 503 while the daemon was killed mid-task, tunnel reconnect, recovered task re-run (events `submitted>started>recovered>started>failed`, attempts 2), token rejected after revocation, refused code replay.
- After the run: scheduled task Running, tunnel connected, zero OAuth grants, halt switch off.

## Known limits

- Connection from an actual ChatGPT conversation is NOT VERIFIED. The OAuth and MCP flow was exercised with a standards-based test client. Whether the owner's ChatGPT plan permits custom MCP servers with write tools has not been checked.
- Reboot and sign-in recovery of the scheduled task is NOT VERIFIED. Recovery after killing the process is verified.
- Approval is bound to the browser that opened the authorization page. If the owner approves a code from a request someone else started, that party gets access. Approve only self-initiated requests; `remote-revoke` removes all grants.
- The browser guard resolves names separately from the browser, so a DNS answer that changes between the two lookups is not covered. Local tasks can opt out per host or entirely in the config.
- Remote `agent_task` returns model text about files under the remote read root to the remote client. Keep secrets out of that folder.
- `Stop-ScheduledTask` kills the daemon without a signal, so the graceful path runs only for console signals; the crash-recovery path covers the rest.
- The relay's public origin is a constant in `relay/src/index.ts`; a custom domain needs that constant, a redeploy, and a config change.
- Local AI adapters are read only. No native coding worker, desktop control, management UI, or Git remote.

## Roadmap

`docs/ROADMAP.md` records the planned order: core execution first, then the open-source evolution audit (requirement recorded, not started), then the desktop UI and the Mini & Pets companion (documented, not implemented). It includes the inspected Nasai asset inventory, existing animation timings, the mapping to agent states, and the list of missing animations.

## Next step

Owner action: add `https://nas-agent-relay.sufianaser.workers.dev/mcp` as a custom MCP server in ChatGPT with OAuth, approve the code with `npm run cli -- remote-approve <CODE> --config data\config.json`, and report whether write tools are offered on the current plan. Then decide whether to widen `remote.readRoots` beyond `G:\PROJECTS\nas-agent-remote`.
