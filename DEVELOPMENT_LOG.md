# NAS Agent Pro — development log

Record each coherent development or modification task here. Use the date in Asia/Baghdad, tool/author, branch, changed area, reason, checks with actual results, commit or uncommitted state, and next step or blocker. Never include secrets.

## 2026-11-24 — Browser tasks completed after Codex interruption

- Tool/author: Claude, resuming the Codex session that stopped on its usage limit at 18:05 Asia/Baghdad.
- Branch: `develop`.
- Changed area: `browser_task` job kind and MCP tool `submit_browser_task` (started by Codex, uncommitted at the interruption: `src/browser.ts`, `src/hash.ts`, `test/browser.test.ts`, and edits to config, ledger, operations, types, MCP server, MCP test, `playwright-core` dependency). Claude changed `src/browser.ts`, `src/ledger.ts`, `test/browser.test.ts`, `README.md`, and the two shared files.
- Reason: finish and verify the in-flight change set without starting new features. Codex's last test edit (screenshot assertions) had not been run. The screenshot was written straight to its destination, so a file created after the policy check could be overwritten; it is now captured in memory and published with an exclusive create. The destination must end in `.png` and is checked before the browser starts.
- Checks: typecheck PASS; lint PASS; build PASS; twelve tests PASS. Live daemon after scheduled-task restart: `browser_task` with screenshot PASS (stored SHA-256 matched the file), repeat to the same path failed with `Destination already exists` PASS, unauthenticated MCP HTTP 401 PASS. Reboot/sign-in restart NOT VERIFIED. `submit_browser_task` over the live HTTP endpoint NOT VERIFIED (covered by the in-memory MCP test only).
- Commit: this local change set; no push, no remote.
- Not done on purpose: no public link, tunnel, domain or OAuth server was created for the remote MCP question Codex had open; that exposes a daemon with read/write on all fixed drives and needs the user's design decision. `AGENTS.md` phase boundary left unchanged for the user to restate.
- Remaining: remote MCP design and OAuth, native coding worker, desktop control, stop/halt requeue semantics, attempt limit, daemon-loop test.

## 2026-11-24 — Local engines, recovery, startup and loopback MCP

- Tool/author: Codex.
- Branch: `develop`.
- Changed area: copy recovery verification, protected state/config policy for broad drive roots, local Codex/Claude read-only adapters, agent task ledger migration, Windows sign-in task installer, bearer-protected loopback MCP HTTP, tests, and documentation.
- Reason: user authorized all local paths and requested both installed local engines; continue the durable control foundation without unrestricted shell or admin execution.
- Checks: typecheck PASS; lint PASS; build PASS; eleven tests PASS. Direct Codex and Claude smoke calls returned READY. Both daemon-queued agent tasks succeeded. Windows scheduled task was Running, a live copy job succeeded, TCP 127.0.0.1:4395 listened, and an unauthenticated request returned 401. Reboot/sign-in restart NOT VERIFIED.
- Commit: this local change set when final checks pass; no push.
- Remaining: native coding worker, browser/desktop control, OAuth remote MCP, ordinary-chat integration, management UI.

## 2026-11-24 — MCP control plane and local hub foundation

- Tool/author: Codex.
- Branch: `develop`.
- Changed area: MCP v2 stdio server, scoped job tools, configurable MCP client hub, CLI commands, tests, and README.
- Reason: continue beyond the verified Phase 01 foundation without exposing raw machine control to chat clients.
- Checks: typecheck PASS; lint PASS; build PASS; six tests PASS, including a real stdio client/server call. One initial test found premature SQLite closure; fixed and rerun PASS.
- Commit: this local change set when checks pass; no push.
- Remaining: OAuth, remote HTTP serving, persistent hub connections, MCP server manager, AI worker, and later integrations.

## 2026-11-24 — Shared Codex/Claude handoff

- Tool/author: Codex.
- Branch: `develop`.
- Changed area: project instructions and shared status/log files.
- Reason: user moved the canonical project to `G:\PROJECTS\nas-agent` and requested a shared, persistent record for Codex and Claude.
- Checks: at `G:\PROJECTS\nas-agent`, typecheck PASS; lint PASS; build PASS; four tests PASS. Git status showed only the four new handoff files before staging.
- Commit: the local handoff commit containing this entry; no push.
- Next: use these files for all future handoffs.

## 2026-11-24 — Phase 01 Core Foundation

- Tool/author: Codex.
- Branch: `develop`.
- Changed area: Node.js/TypeScript project, SQLite ledger, scoped file operations, daemon, CLI, tests, and README.
- Reason: implement the approved Phase 01 foundation.
- Checks: typecheck PASS; lint PASS; build PASS; four tests PASS; local daemon smoke test PASS in the original checkout.
- Commit: `02d33d9` (local only).
- Remaining: no automatic Windows startup or later phase integrations; moved checkout not yet independently rechecked at this entry.
