# NAS Agent Pro — current status

Updated: 2026-11-24 (Asia/Baghdad)
Canonical path: `G:\PROJECTS\nas-agent`
Branch: `develop`
Latest implementation commit before this task: `e88a4e5` — Add model providers, external engines, event transport and hosted MCP servers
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
- Engine containment files, detection of installed engines (`engines` command), `auto` routing in `engineOrder` with fallback; remote tasks never reach a write engine.
- Computer use: `computer_task` with declared steps through one driver interface; native Windows driver (UI Automation, capture, input); permitted applications only; local only.
- Live private config: hub hosts Desktop Commander (file tools only) and Playwright MCP (behind the guard proxy); commands `npm-typecheck`, `npm-lint`, `npm-test`; engine `opencode` with shell denied; `engineOrder` opencode, codex, claude; computer use enabled for `notepad.exe` only. No model endpoint is configured.
- Revocation: a cutoff time stored in the relay's Durable Object invalidates every earlier token immediately; grant records in KV are then removed.
- Browser network guard: start URL and every page request are refused when they target loopback, private, link-local or internal hosts, or a name resolving to one. Every browser connection goes through a per-task loopback proxy that resolves once and connects to the checked address, with the browser's own resolver, QUIC and non-proxied WebRTC UDP disabled, which closes DNS rebinding. Remote-origin tasks are always guarded. Results are labelled untrusted.
- MCP control plane: `get_capabilities`, `submit_task`, `submit_browser_task`, `submit_agent_task`, `submit_code_task`, `submit_command_task`, `get_status`, `get_result`, `list_tasks`, `cancel_task`, plus `hub_*` when servers are configured. Available over stdio and bearer-protected loopback HTTP. The remote relay gets the task tools only: no command tool, no hub, and `submit_code_task` only if `remote.allowedKinds` lists it (it does not in the live config).
- Remote control plane: Cloudflare Worker in `relay/` with OAuth 2.1 (dynamic client registration, PKCE, refresh tokens) from `@cloudflare/workers-oauth-provider`, its own KV namespace, and a Durable Object that forwards MCP requests to the daemon's outbound WebSocket. Authorization is approved on the PC with `remote-approve <code>`; no password exists. Redirect hosts are limited to `chatgpt.com`, `claude.ai` and loopback.
- Remote scope in the live private config: read and write root `G:\PROJECTS\nas-agent-remote` only; all four job kinds. Remote clients see only remote-origin tasks. The local config still authorizes C: through H: for tasks submitted on the PC.
- MCP client hub for explicitly configured servers and tools.

## Verification evidence (2026-11-24, latest run)

- `npm run typecheck`: PASS. `npm run lint`: PASS. `npm run build`: PASS. Tests: 31 of 31 PASS. `npm --prefix relay run typecheck`: PASS.
- `node scripts/verify-local.mjs data\config.json --engine opencode`: hub with Desktop Commander PASS (3 checks); Playwright MCP behind the guard proxy PASS (3 checks); event feed PASS (2 checks); OpenCode with a real model through the daemon queue: file edit PASS, shell stayed closed PASS.
- Computer use on a Notepad window opened by the check: control tree PASS, click and screenshot PASS, outside click refused PASS, other application refused PASS, typed text read back FAIL.
- Engines detected as installed: codex, claude, opencode.

## Known limits

- Native coding harness against a real model: NOT VERIFIED. No OpenAI-compatible endpoint exists on this PC; verifying needs a model download or a cloud key variable, both owner decisions.
- Computer use: reading text back from the Notepad editor failed; the cause is not yet found. No vision model takes part. Only Notepad is permitted. Two Notepad windows from the checks were left open for the owner to close.
- UFO was cloned and inspected, not installed or run. Cua was installed and imported, not run.
- Goose and OpenHands are not installed; no ACP client or server exists.
- Interoperability across engines, hub, browser and computer use was exercised one integration at a time; no single task has chained them.
- Live relay check after moving pending approvals into the Durable Object: 6 of 7 consecutive runs passed 25 of 25. One run exited with an error whose text was not captured; the cause is unknown. Suspect: the OAuth library keeps tokens in KV, where a token written by one request may not be readable by the next. Treat the relay as working with an unexplained intermittent failure.
- Restart of Windows: NOT VERIFIED. ChatGPT connection: NOT VERIFIED.
- Hub: one reconnect per call, no background health checks.
- Guard proxy filters by address, not by content.
- A containment file restricts an engine only as far as the engine honours its own policy; it is not an operating-system sandbox.
- No Git remote.

## Roadmap

`docs/ROADMAP.md` records the planned order: core execution first, then the open-source evolution audit (requirement recorded, not started), then the desktop UI and the Mini & Pets companion (documented, not implemented). It includes the inspected Nasai asset inventory, existing animation timings, the mapping to agent states, and the list of missing animations.

## Next step

Owner: (1) approve one model download (for example `ollama pull qwen3.5:9b`, 6.55 GB into `G:\AI\Models\Ollama`) or name a cloud endpoint with its key in an environment variable, so the native harness can be verified; (2) close the two test Notepad windows; (3) run the reboot check; (4) connect ChatGPT. Development: find why the Notepad editor is not readable, ACP client, one chained task across engine, hub, browser and computer use.
