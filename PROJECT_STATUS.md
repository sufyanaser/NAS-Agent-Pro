# NAS Agent Pro — current status

Updated: 2026-11-24 (Asia/Baghdad)
Canonical path: `G:\PROJECTS\nas-agent`
Branch: `develop`
Latest completed implementation commit before this task: `3b901a4` — Run scoped local engines and loopback MCP daemon
Remote: none configured; no GitHub repository or push verified.

## Implemented

- Node.js 24 / TypeScript local modular monolith.
- Persistent local daemon process with SQLite task ledger, queued/running/terminal states, restart recovery, job cancellation, persistent halt/resume switch, and audit events.
- Scoped file operations: `verify_file` and `copy_file`. Source and destination checks enforce configured roots. Copy checks SHA-256 before publishing and refuses an existing destination.
- CLI for submit, status, list, events, cancel, halt, resume, and daemon operation.
- Local MCP stdio control plane with scoped submit/status/result/list/cancel tools. MCP client hub connects to explicitly configured stdio or HTTP servers and permits only named tools. CLI supports MCP discovery and calls.
- Windows scheduled task `NASAgentPro-Daemon` registered for current-user sign-in with limited privileges, running from this checkout. The live task completed a verified copy job.
- Read-only Codex and Claude local adapters. Both authenticated local CLIs returned `READY` in direct and daemon-queued smoke runs.
- Optional loopback MCP HTTP endpoint with a generated local bearer token and Host/Origin checks. Active local configuration uses `127.0.0.1:4395/mcp`; an unauthenticated live request returned HTTP 401.
- Bounded `browser_task` jobs and the MCP tool `submit_browser_task`: one HTTP(S) URL, up to 20 declared `click`/`fill`/`press`/`wait_for` steps in a fresh headless Edge context through `playwright-core`, optional `.png` screenshot published without overwriting, result with URL, title, page text and screenshot SHA-256.
- The current private local configuration authorizes the fixed drives C: through H: for file reads/writes, while protecting the agent state and config directory.

## Verification evidence

- On 2026-11-24, `npm run typecheck`: PASS; `npm run lint`: PASS; `npm test` (build and four tests): PASS.
- A local daemon smoke run submitted a copy job, held it queued while halted, resumed it, verified copied content, and observed three audit events: PASS.
- Re-run at `G:\PROJECTS\nas-agent` on 2026-11-24: typecheck PASS; lint PASS; build and four tests PASS.
- MCP addition on 2026-11-24: typecheck PASS; lint PASS; build and six tests PASS, including in-memory control-plane calls and a real stdio hub connection.
- Further checks on 2026-11-24: typecheck PASS; lint PASS; build and eleven tests PASS, including adapter parsing, restart recovery, protected state, and authenticated loopback MCP HTTP. Local Codex and Claude adapter smoke runs PASS; queued daemon jobs for both PASS.
- Browser tasks on 2026-11-24 (finished by Claude after the Codex session stopped on its usage limit): typecheck PASS; lint PASS; build and twelve tests PASS, including a real headless Edge run against a local page, a refused overwrite, and rejected non-PNG, `file:` and credentialed URLs. After restarting the scheduled task, a live daemon `browser_task` on `https://example.com/` succeeded with a screenshot whose SHA-256 matched the stored result; a second task to the same path failed with `Destination already exists`; an unauthenticated MCP HTTP request returned 401.

## Known limits

- The scheduled task starts when the current user signs in; reboot and sign-in recovery have not been observed yet.
- MCP has no OAuth, public remote endpoint, management UI, or ChatGPT ordinary-chat connection. Local AI adapters are read only; no independent native coding worker or desktop control is implemented.
- Browser tasks have no URL allowlist, so loopback and LAN addresses are reachable; they run only declared steps in a fresh context without the user's signed-in profile. Returned page text is untrusted and is stored in the ledger and audit table.
- A normal stop, `halt`, or daemon shutdown aborts the running job and records it as `cancelled`; only a crash returns it to the queue. No maximum attempt count exists. The daemon loop itself has no automated test.
- `AGENTS.md` still describes Phase 01 as exposing only `verify_file` and `copy_file`, with MCP, adapters and browser control as later phases. The code has moved past that on the user's instruction to Codex; the user has not yet restated the phase boundary in `AGENTS.md`.
- Codex asked about a public HTTPS MCP link and the user answered "create a new link". Nothing was created: no tunnel, domain, OAuth server, or remote endpoint exists.
- No Git remote is configured.

## Next step

Decide the remote MCP design before any exposure: host, OAuth, and which tools a remote client may call, given that the local configuration grants read and write on all fixed drives. Then update the phase boundary in `AGENTS.md`. Independent of that: fix stop/halt so the running job returns to the queue, add an attempt limit, and add an automated daemon-loop test. The loopback bearer endpoint must not be exposed directly to the internet.
