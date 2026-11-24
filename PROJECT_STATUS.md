# NAS Agent Pro — current status

Updated: 2026-11-24 (Asia/Baghdad)
Canonical path: `G:\PROJECTS\nas-agent`
Branch: `develop`
Latest implementation commit before this task: `050d346` — Document roadmap: desktop UI, Mini & Pets, open-source evolution
Remote: no Git remote configured; nothing pushed.
Live relay: `https://nas-agent-relay.sufianaser.workers.dev` (Cloudflare Worker `nas-agent-relay`, deployed 2026-11-24).

## Implemented

- Node.js 24 / TypeScript local modular monolith; architecture and security boundaries are in `AGENTS.md`.
- Daemon with SQLite ledger, audit events, cancellation, persistent halt switch, and the Windows scheduled task `NASAgentPro-Daemon` (current user, limited privileges).
- Recovery: a job interrupted by halt or a graceful stop returns to the queue; a job left running by a killed process is recovered at startup; `maxAttempts` (default 5) bounds restarts; failures by a job's own error are not retried; ledger bookkeeping errors no longer stop the loop.
- Job kinds: `verify_file`, `copy_file`, `agent_task` (read-only Codex/Claude), `browser_task` (declared steps, optional `.png` screenshot, never overwrites), `command_task` (one program from the configured `commands` list, no shell, reduced environment, local only), `code_task` (native coding harness).
- Native coding harness: plan tool, directory listing, ranged reads, literal search, exact-match edits, file writes, named verification commands, repair rounds, rollback from per-file checkpoints, context shortening, OpenAI-compatible model client with retry for local or cloud endpoints.
- MCP hub as host (persistent connections, one reconnect), client (allow-listed tools) and server (`hub_*` tools on local connections only).
- Typed in-process event feed (`src/events.ts`, version 1) for the future desktop UI and computer-use adapters.
- Revocation: a cutoff time stored in the relay's Durable Object invalidates every earlier token immediately; grant records in KV are then removed.
- Browser network guard: start URL and every page request are refused when they target loopback, private, link-local or internal hosts, or a name resolving to one. Every browser connection goes through a per-task loopback proxy that resolves once and connects to the checked address, with the browser's own resolver, QUIC and non-proxied WebRTC UDP disabled, which closes DNS rebinding. Remote-origin tasks are always guarded. Results are labelled untrusted.
- MCP control plane: `get_capabilities`, `submit_task`, `submit_browser_task`, `submit_agent_task`, `submit_code_task`, `submit_command_task`, `get_status`, `get_result`, `list_tasks`, `cancel_task`, plus `hub_*` when servers are configured. Available over stdio and bearer-protected loopback HTTP. The remote relay gets the task tools only: no command tool, no hub, and `submit_code_task` only if `remote.allowedKinds` lists it (it does not in the live config).
- Remote control plane: Cloudflare Worker in `relay/` with OAuth 2.1 (dynamic client registration, PKCE, refresh tokens) from `@cloudflare/workers-oauth-provider`, its own KV namespace, and a Durable Object that forwards MCP requests to the daemon's outbound WebSocket. Authorization is approved on the PC with `remote-approve <code>`; no password exists. Redirect hosts are limited to `chatgpt.com`, `claude.ai` and loopback.
- Remote scope in the live private config: read and write root `G:\PROJECTS\nas-agent-remote` only; all four job kinds. Remote clients see only remote-origin tasks. The local config still authorizes C: through H: for tasks submitted on the PC.
- MCP client hub for explicitly configured servers and tools.

## Verification evidence (2026-11-24, latest run)

- `npm run typecheck`: PASS. `npm run lint`: PASS. `npm run build`: PASS. Tests: 26 of 26 PASS. `npm --prefix relay run typecheck`: PASS.
- New tests: coding harness accept-after-repair, rollback, refusal of secrets, outside paths, `.git`, interpreters and unknown checks; command runner without shell and without inherited secrets; context shortening; hub host and server roles with remote exclusion; a page on a name that exists in no DNS loading only through the guard proxy; a name whose DNS answer flips to loopback being refused; junction escape and write-outside refusal on the remote plane; event feed order.
- Live relay, `node scripts/verify-remote.mjs data\config.json`: 25 of 25 PASS after the revocation fix, including browser tasks through the guard proxy (public page succeeds, loopback blocked). The run with `--restart-task` just before that fix: 27 of 28 PASS; the one FAIL was revocation (see log), since fixed and re-verified without the restart flag. Kill-and-restart recovery itself passed in that run.
- Scheduled task re-registered with battery and idle stop rules off; state Running; tunnel connected; zero grants listed.

## Known limits

- Native coding harness against a real model: NOT VERIFIED. No model endpoint is configured on this PC (no Ollama or LM Studio listening, no API key variable). All harness tests use a scripted model.
- Restart of Windows: NOT VERIFIED. It needs the owner to restart; `scripts/verify-reboot.ps1` is ready and its arm and check steps have not been run.
- Connection from an actual ChatGPT conversation: NOT VERIFIED, and whether the owner's plan permits write tools is unchecked.
- `commands` is empty in the live config, so `command_task` and harness checks have nothing to run until the owner lists programs.
- Open-source audit: licences, releases and activity are verified from the GitHub API; capabilities were not checked against source code; no project has been integrated. See `docs/OSS-AUDIT.md`.
- Hub: one reconnect attempt per call, no background health checks, no server manager UI. Hosting Playwright MCP or Desktop Commander has not been tried.
- Event feed is in-process only; no loopback transport, no phase events inside a task.
- Computer use (mouse, keyboard, screen) is not built.
- Guard proxy: plain HTTP is forwarded and HTTPS is tunnelled without inspection; it filters by address, not by content.
- A coding task killed with the process and then cancelled before it runs again leaves its partial edits in place; the backups stay under `stateDir/checkpoints/<job>`.
- Approval is bound to the browser that opened the authorization page; approve only self-initiated requests.
- Remote `agent_task` returns model text about files under the remote read root to the remote client.
- No Git remote.

## Roadmap

`docs/ROADMAP.md` records the planned order: core execution first, then the open-source evolution audit (requirement recorded, not started), then the desktop UI and the Mini & Pets companion (documented, not implemented). It includes the inspected Nasai asset inventory, existing animation timings, the mapping to agent states, and the list of missing animations.

## Next step

Owner actions: (1) name a model endpoint in `model` and list programs in `commands`, then run one real `code_task`; (2) run `scripts\verify-reboot.ps1 -Arm`, restart Windows, run it again; (3) connect ChatGPT to `https://nas-agent-relay.sufianaser.workers.dev/mcp` and approve the code. Development: OpenCode engine adapter spike, Playwright MCP through the hub with the guard proxy, loopback event transport.
