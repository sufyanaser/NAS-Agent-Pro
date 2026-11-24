# NAS Agent Pro — current status

Updated: 2026-11-24 (Asia/Baghdad)
Canonical path: `G:\PROJECTS\nas-agent`
Branch: `develop`
Latest implementation commit before this task: `f2e9e50` — Add engine containment and routing and a computer-use adapter
Remote: no Git remote configured; nothing pushed.
Live relay: `https://nas-agent-relay.sufianaser.workers.dev` (Cloudflare Worker `nas-agent-relay`, deployed 2026-11-24).

## Direction (owner, 2026-11-24)

ChatGPT is the primary intelligence and orchestration engine; NAS Agent Pro is its local execution platform. No further models or agent engines. The Qwen/Ollama download, Goose, OpenHands and ACP are cancelled. Claude, Codex and OpenCode stay as they are. UFO and Cua are computer-control candidates only. Details: `AGENTS.md` (Direction) and `docs/ROADMAP.md`.

## Implemented

- Node.js 24 / TypeScript local modular monolith; architecture and security boundaries are in `AGENTS.md`.
- Daemon with SQLite ledger, audit events, cancellation, persistent halt switch, and the Windows scheduled task `NASAgentPro-Daemon` (current user, limited privileges).
- Recovery: a job interrupted by halt or a graceful stop returns to the queue; a job left running by a killed process is recovered at startup; `maxAttempts` (default 5) bounds restarts; failures by a job's own error are not retried; ledger bookkeeping errors no longer stop the loop.
- Job kinds: `verify_file`, `copy_file`, `agent_task` (read-only Codex/Claude), `browser_task` (declared steps, optional `.png` screenshot, never overwrites), `command_task` (one program from the configured `commands` list, no shell, reduced environment, local only), `code_task` (native coding harness).
- Native coding harness: plan tool, directory listing, ranged reads, literal search, exact-match edits, file writes, named verification commands, repair rounds, rollback from per-file checkpoints, context shortening, OpenAI-compatible model client with retry for local or cloud endpoints.
- MCP hub as host (persistent connections, one reconnect), client (allow-listed tools) and server (`hub_*` tools on local connections only).
- Event feed (`src/events.ts`, version 1) served as authenticated server-sent events on loopback `/events` with a separate read-only token; emits daemon, task, halt and relay events.
- Model providers: ordered `models` list, discovery (`models` command), per-task selection, fallback with a one-minute cooldown.
- External engines: generic `engines` adapter for `agent_task`; OpenCode is the only entry and no others are planned; write engines are local only.
- Shared guard proxy on `guardProxyPort` for hosted browser servers.
- Engine containment files, detection of installed engines (`engines` command), `auto` routing in `engineOrder` with fallback; remote tasks never reach a write engine.
- Computer use: `computer_task` with declared steps through one driver interface; native Windows driver (UI Automation, capture, input, polite window close); permitted applications only; local only.
- Live private config: hub hosts Desktop Commander (file tools only) and Playwright MCP (behind the guard proxy); commands `npm-typecheck`, `npm-lint`, `npm-test`; engine `opencode` with shell denied; `engineOrder` opencode, codex, claude; computer use enabled for `notepad.exe` only; one optional model provider `bonsai-local` (loopback port 4397), running only when the owner starts it with `scripts/start-local-model.ps1`.
- Revocation: a cutoff time stored in the relay's Durable Object invalidates every earlier token immediately; grant records in KV are then removed.
- Browser network guard: start URL and every page request are refused when they target loopback, private, link-local or internal hosts, or a name resolving to one. Every browser connection goes through a per-task loopback proxy that resolves once and connects to the checked address, with the browser's own resolver, QUIC and non-proxied WebRTC UDP disabled, which closes DNS rebinding. Remote-origin tasks are always guarded. Results are labelled untrusted.
- MCP control plane: `get_capabilities`, `submit_task`, `submit_browser_task`, `submit_agent_task`, `submit_code_task`, `submit_command_task`, `get_status`, `get_result`, `list_tasks`, `cancel_task`, plus `hub_*` when servers are configured. Available over stdio and bearer-protected loopback HTTP. The remote relay gets the task tools only: no command tool, no hub, and `submit_code_task` only if `remote.allowedKinds` lists it (it does not in the live config).
- Remote control plane: Cloudflare Worker in `relay/` with OAuth 2.1 (dynamic client registration, PKCE, refresh tokens) from `@cloudflare/workers-oauth-provider`, its own KV namespace, and a Durable Object that forwards MCP requests to the daemon's outbound WebSocket. Authorization is approved on the PC with `remote-approve <code>`; no password exists. Redirect hosts are limited to `chatgpt.com`, `claude.ai` and loopback.
- Remote scope in the live private config: read and write root `G:\PROJECTS\nas-agent-remote` only; all four job kinds. Remote clients see only remote-origin tasks. The local config still authorizes C: through H: for tasks submitted on the PC.
- MCP client hub for explicitly configured servers and tools.

## Verification evidence (2026-11-24, latest run)

- `npm run typecheck`: PASS. `npm run lint`: PASS. `npm run build`: PASS. Tests: 31 of 31 PASS. `npm --prefix relay run typecheck`: PASS.
- `node scripts/verify-local.mjs data\config.json`: 16 PASS, 0 FAIL, 0 SKIPPED — model endpoint, hub with Desktop Commander (3), Playwright MCP behind the guard proxy (3), event feed (2), computer use on a Notepad window opened by the check (7): control tree, typed text read back, click and screenshot, outside click refused, other application refused, Ctrl+A and Delete, window closed on request. A Notepad window of the owner's was open during the run and was not touched.
- Computer-use fault found and fixed: the driver tapped ALT to obtain the foreground, which put the window into menu mode; the next keys went to the menu and a shortcut lost its modifier (Ctrl+A typed "a"). It now uses an unassigned key and only when the window is not already in front.
- Native coding harness with a real model, through the daemon queue: PASS. `code_task` on `G:\PROJECTS\nas-agent-lab\harness-check` with `bonsai-local`: two source files fixed (three faults), required check `npm-test` passed, 10 model steps, no repair round; the tests were run again by hand and pass.
- Local model (`node scripts/verify-model.mjs`): tool calls well-formed in 6 of 6 runs; a fact recalled from 8691-, 17444- and 27958-token prompts at context 32768; six small coding tasks 4 of 6 at a 4000-token answer budget and 6 of 6 at 12000; about 55 tokens/s. Figures and limits are in `README.md`.
- Live relay (`node scripts/verify-remote.mjs data\config.json`): 14 consecutive runs, each 25 of 25 PASS. The run now prints the text of any error that stops it.
- OpenCode with a real model (earlier the same day): file edit PASS, shell stayed closed PASS. Not re-run in this round.
- Engines detected as installed: codex, claude, opencode.

## Known limits

- Direct control from a real ChatGPT conversation: NOT VERIFIED. The owner has not yet added the connector; which tools his ChatGPT plan lets a conversation call is unknown.
- ChatGPT can submit whole tasks only. It cannot yet drive the harness step by step (read, search, edit, check); that is the next development step in `docs/ROADMAP.md`.
- Live relay: the one unexplained failure seen earlier (1 run in 7) did not recur in the runs above, so its cause is still not known. Suspect unchanged: the OAuth library keeps tokens in KV, where a token written by one request may not be readable by the next. If it recurs, the error text is now printed. A fix would mean a Worker change and a deployment, which need the owner.
- The hub's Desktop Commander lists and reads files by its own rules, not by `src/policy.ts`: the verification lists the `data` folder through it. Hub tools are offered on local connections only, but the state folder is not protected there the way it is for jobs. Not fixed in this round.
- Computer use: only Notepad is permitted. No screen analysis beyond the control tree and a screenshot file; ChatGPT does not yet receive the image. UFO cloned, not run; Cua installed, not run.
- Local model: optional and manual. At context 32768 it takes about 7.9 GB of the 12 GB card; do not run it together with OpenClaw's own instance. It reasons before answering, so small answer budgets can be used up.
- Interoperability across engines, hub, browser and computer use was exercised one integration at a time; no single task has chained them.
- Restart of Windows: NOT VERIFIED (needs the owner to reboot; `scripts\verify-reboot.ps1`).
- Hub: one reconnect per call, no background health checks.
- Guard proxy filters by address, not by content.
- A containment file restricts an engine only as far as the engine honours its own policy; it is not an operating-system sandbox.
- No Git remote.

## Roadmap

`docs/ROADMAP.md` records the planned order: core execution first, then the open-source evolution audit (requirement recorded, not started), then the desktop UI and the Mini & Pets companion (documented, not implemented). It includes the inspected Nasai asset inventory, existing animation timings, the mapping to agent states, and the list of missing animations.

## Next step

Owner: (1) add the connector in ChatGPT with `https://nas-agent-relay.sufianaser.workers.dev/mcp` and approve the code on the PC with `npm run cli -- remote-approve <CODE> --config data\config.json`; (2) decide whether session tools (step-by-step file and check tools) may be offered through the relay for the remote root, or on local connections only; (3) run the reboot check. Development, in roadmap order: session tools for the harness, Git job kind, task memory, screenshots returned to the caller, policy guard for hub file tools.
