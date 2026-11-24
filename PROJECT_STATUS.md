# NAS Agent Pro — current status

Updated: 2026-11-24 (Asia/Baghdad)
Canonical path: `G:\PROJECTS\nas-agent`
Branch: `develop`
Latest implementation commit before this task: `f1580e3` — Add guard proxy, native coding harness, command policy and MCP hub host
Remote: no Git remote configured; nothing pushed.
Live relay: `https://nas-agent-relay.sufianaser.workers.dev` (Cloudflare Worker `nas-agent-relay`, deployed 2026-11-24).

## Implemented

- Node.js 24 / TypeScript local modular monolith; architecture and security boundaries are in `AGENTS.md`.
- Daemon with SQLite ledger, audit events, cancellation, persistent halt switch, and the Windows scheduled task `NASAgentPro-Daemon` (current user, limited privileges).
- Recovery: a job interrupted by halt or a graceful stop returns to the queue; a job left running by a killed process is recovered at startup; `maxAttempts` (default 5) bounds restarts; failures by a job's own error are not retried; ledger bookkeeping errors no longer stop the loop.
- Job kinds: `verify_file`, `copy_file`, `agent_task` (read-only Codex/Claude), `browser_task` (declared steps, optional `.png` screenshot, never overwrites), `command_task` (one program from the configured `commands` list, no shell, reduced environment, local only), `code_task` (native coding harness).
- Native coding harness: plan tool, directory listing, ranged reads, literal search, exact-match edits, file writes, named verification commands, repair rounds, rollback from per-file checkpoints, context shortening, OpenAI-compatible model client with retry for local or cloud endpoints.
- MCP hub as host (persistent connections, one reconnect), client (allow-listed tools) and server (`hub_*` tools on local connections only).
- Event feed (`src/events.ts`, version 1) served as authenticated server-sent events on loopback `/events` with a separate read-only token; emits daemon, task, halt and relay events.
- Model providers: ordered `models` list, discovery (`models` command), per-task selection, fallback with a one-minute cooldown.
- External engines: generic `engines` adapter for `agent_task` (OpenCode, Goose, OpenHands, Cline shape); write engines are local only.
- Shared guard proxy on `guardProxyPort` for hosted browser servers.
- Live private config now hosts Desktop Commander (file tools only) and Playwright MCP (behind the guard proxy) through the hub, and lists three commands: `npm-typecheck`, `npm-lint`, `npm-test`. No engine and no model endpoint is configured.
- Revocation: a cutoff time stored in the relay's Durable Object invalidates every earlier token immediately; grant records in KV are then removed.
- Browser network guard: start URL and every page request are refused when they target loopback, private, link-local or internal hosts, or a name resolving to one. Every browser connection goes through a per-task loopback proxy that resolves once and connects to the checked address, with the browser's own resolver, QUIC and non-proxied WebRTC UDP disabled, which closes DNS rebinding. Remote-origin tasks are always guarded. Results are labelled untrusted.
- MCP control plane: `get_capabilities`, `submit_task`, `submit_browser_task`, `submit_agent_task`, `submit_code_task`, `submit_command_task`, `get_status`, `get_result`, `list_tasks`, `cancel_task`, plus `hub_*` when servers are configured. Available over stdio and bearer-protected loopback HTTP. The remote relay gets the task tools only: no command tool, no hub, and `submit_code_task` only if `remote.allowedKinds` lists it (it does not in the live config).
- Remote control plane: Cloudflare Worker in `relay/` with OAuth 2.1 (dynamic client registration, PKCE, refresh tokens) from `@cloudflare/workers-oauth-provider`, its own KV namespace, and a Durable Object that forwards MCP requests to the daemon's outbound WebSocket. Authorization is approved on the PC with `remote-approve <code>`; no password exists. Redirect hosts are limited to `chatgpt.com`, `claude.ai` and loopback.
- Remote scope in the live private config: read and write root `G:\PROJECTS\nas-agent-remote` only; all four job kinds. Remote clients see only remote-origin tasks. The local config still authorizes C: through H: for tasks submitted on the PC.
- MCP client hub for explicitly configured servers and tools.

## Verification evidence (2026-11-24, latest run)

- `npm run typecheck`: PASS. `npm run lint`: PASS. `npm run build`: PASS. Tests: 29 of 29 PASS. `npm --prefix relay run typecheck`: PASS.
- `node scripts/verify-local.mjs data\config.json`: Desktop Commander through the hub (tool filter, live listing, process tool refused), Playwright MCP through the guard proxy (public page loads; loopback and `192.168.1.1` get 403), event feed (401 without token; hello, task.started and task.finished for a live task): all PASS. Model endpoints: SKIPPED, none configured.
- Real model, through the daemon queue: an `agent_task` on the OpenCode engine with `anthropic/claude-haiku-4-5` corrected a file as instructed, PASS. In the same run OpenCode executed a shell command it had been configured to refuse, FAIL for containment. The engine entry was then removed from the live config.
- Live relay check after these changes: see the development log entry for the result of the final run.

## Known limits

- Native coding harness against a real model: NOT VERIFIED. No OpenAI-compatible endpoint is available: Ollama has no models, LM Studio is not running, and the only stored model credentials belong to OpenCode's own sign-in, which this daemon does not read.
- OpenCode's shell tool could not be closed from outside (see `docs/OSS-AUDIT.md`). A write engine is as powerful as the account it runs under.
- Microsoft UFO and Cua: not installed, not run, not integrated. Computer use is not built.
- Goose and OpenHands: not installed; only the adapter shape is ready. No ACP client or server.
- Restart of Windows: NOT VERIFIED; `scripts/verify-reboot.ps1` has not been run.
- Connection from an actual ChatGPT conversation: NOT VERIFIED.
- Open-source capabilities were not checked against source code.
- Hub: one reconnect per call, no background health checks. Each CLI or MCP process that uses the hub starts its own copies of the hosted servers.
- Guard proxy filters by address, not by content. The shared proxy has no per-client authentication; it listens on loopback only.
- A coding task killed with the process and then cancelled before it runs again leaves its partial edits; backups stay under `stateDir/checkpoints/<job>`.
- Approval is bound to the browser that opened the authorization page; approve only self-initiated requests.
- No Git remote.

## Roadmap

`docs/ROADMAP.md` records the planned order: core execution first, then the open-source evolution audit (requirement recorded, not started), then the desktop UI and the Mini & Pets companion (documented, not implemented). It includes the inspected Nasai asset inventory, existing animation timings, the mapping to agent states, and the list of missing animations.

## Next step

Owner: (1) provide one OpenAI-compatible endpoint for the native harness, either a local model loaded in LM Studio or Ollama, or a cloud base URL with its key in an environment variable; (2) decide whether a write engine with its own shell (OpenCode) may be enabled; (3) approve installing UFO and Cua for a computer-use spike, since both take control of the live desktop; (4) run the reboot check; (5) connect ChatGPT. Development without the owner: ACP client, phase events inside tasks, hub health checks.
