# NAS Agent Pro — current status

Updated: 2026-11-24 (Asia/Baghdad)
Canonical path: `G:\PROJECTS\NAS Agent Pro` (the earlier `nas-agent`, `nas-agent-lab` and `nas-agent-remote` folders were merged into it: the repository at its root, experiments in `lab\`, remote clients' workspace in `remote\`; the last two are ignored by Git)
Branch: `feature/interactive-sessions`, cut from `develop` at `84b3504`
Remote: no Git remote configured; nothing pushed.
Live relay: `https://nas-agent-relay.sufianaser.workers.dev` (Worker unchanged by this work; no deployment).

## Direction (owner, 2026-11-24)

ChatGPT is the primary intelligence and orchestration engine; NAS Agent Pro is its local execution platform. No further models or agent engines. Claude, Codex and OpenCode stay as they are. Details: `AGENTS.md`, `docs/ROADMAP.md`.

## Implemented

Everything from `84b3504` is kept (daemon and ledger, recovery, job kinds, native harness, hub, event feed, model providers including the optional `bonsai-local`, engines, containment, computer use, OAuth relay). Added in this change set:

- **Unified path guard.** `src/path-guard.ts` and `src/policy.ts` apply one rule set to jobs, the harness, sessions and hosted tools; `src/hub-guard.ts` puts it in front of every tool of every hosted MCP server and strips credential entries from listings. The state directory, tokens, the config, `protectedPaths`, credential-looking files, private folders (`.ssh`, `.aws`, browser profiles, `.git\config`...) and Windows path tricks are refused. The harness uses the same rules.
- **Interactive sessions** (`src/sessions.ts`, `src/mcp-workbench.ts`): durable sessions; `fs_list/read/search/write/edit/patch/delete` with a journal of previous content; checkpoints and rollback with conflict detection; background command runs with polling (`run_command`, `verify`, `run_status`, `run_cancel`); verification records that say whether the current state has been verified. State in `data/workbench.db`.
- **Git** (`src/git.ts`): `git` tool and `git_task` job kind: init, status, diff, log, show, branch, add, commit. No network or history-rewriting operation exists; hooks off; credential files never staged or shown; repository must be rooted at the workspace.
- **Task memory** (`src/memory.ts`): notes and work items per origin, `work_resume` for a new conversation; credentials refused.
- **Interactive browser and desktop** (`src/interactive.ts`): `browser_*` over the hosted Playwright MCP (public addresses only, images returned), `computer_*` over the Windows driver (permitted applications only, screenshots scaled to fit the reply limit); one holder at a time; audit records.
- **Cross-chat navigator and context bridge** (`src/bridge.ts`, `src/bridge-web.ts`): persistent registry, hand-offs, context transfer, `claude-code` channel (official, resumable, read-only) and `web` channel (signed-in browser profile for chatgpt.com and claude.ai, `bridge-login`). `bridge_task` job kind. See `docs/BRIDGE.md`.
- **Remote exposure** behind `remote.interactive` (all off by default). The live config enables sessions, the three `npm-*` commands, Git, memory, browser and bridge for the remote root only; desktop control stays local. 52 tools are offered through the relay.
- **OAuth investigation** (`docs/OAUTH-INVESTIGATION.md`, `scripts/probe-oauth.mjs`, prepared fix in `relay/proposed/`): not deployed.
- New CLI command `bridge-login`; new scripts `verify-workflow.mjs`, `verify-interactive-local.mjs`, `probe-oauth.mjs`; `verify-remote.mjs` now revokes only its own grant unless `--global-revoke`.

## Verification evidence (2026-11-24, final build)

- `npm run typecheck`: PASS. `npm run lint`: PASS. `npm run build`: PASS. Tests: **48 of 48 PASS** (31 before; 17 new covering the guard, hub guard, patching, sessions, rollback conflicts, async runs, origin isolation, Git, queued Git tasks, memory, MCP tool surface and the bridge). `npm --prefix relay run typecheck`: PASS.
- **Live end-to-end workflow through the public relay** (`node scripts/verify-workflow.mjs data\config.json`): **48 of 48 PASS** on the final build. It connects with OAuth, builds a small project with a bug, sees the test fail, finds and fixes the cause, applies a patch, verifies, makes a bad change and rolls back, commits on a new branch, saves and resumes task memory, hands a task to Claude and gets the answer back through the bridge (and resumes the same Claude conversation), opens a public page in the interactive browser and receives a screenshot as an image. It also checks the refusals (a workspace outside the remote roots, a stale file hash, credential files, the parent folder, `.git`, unlisted and unknown commands, `push`, loopback, `localhost`, `file:`, a closed session). Earlier the same day: 48 of 48 once, 46 of 48 once (one check was a script assumption, fixed; one own-grant revocation check failed once with its detail not captured and did not recur in the 5 later runs; the check now measures how long the token stays valid and reports it).
- Live relay regression (`node scripts/verify-remote.mjs data\config.json`): **25 of 25 PASS** with the new tools offered.
- Live local (`node scripts/verify-local.mjs data\config.json`): **22 PASS, 1 FAIL**. The failure is `bonsai-local` not running: it is the optional local model, started by hand; it was not started in this round, its code and start script are unchanged, and the provider is still registered. The path-guard checks against the real Desktop Commander all pass; one of them found a real hole (a bare relative path such as `data` was accepted) that is now closed.
- Live desktop (`node scripts/verify-interactive-local.mjs data\config.json`): **8 of 8 PASS** on a Notepad window the script opened itself.
- OAuth probe: 34 live runs, 0 failures (see the investigation).
- Web channel of the bridge, against a local stand-in chat site (real Edge): discovery, extraction, new conversation with id taken from the changed address, continuing, answer capture after streaming, challenge page stops with `needs_human`, redirect to another host blocked: PASS in the test suite.

## Known limits

- **Real ChatGPT conversation driving the tools: NOT VERIFIED.** The owner has not added the connector. Which tools and how many (52) a ChatGPT plan lets a conversation call is unknown. Whether ChatGPT renders image results from tools is unknown.
- **Remote commands are code execution.** With `npm-test` in `remote.interactive.commands`, a remote client that can write files can run project scripts as the Windows user. This is not an OS sandbox. It is enabled in the live config for the remote workspace only, following the owner's instruction; **the owner should confirm it** (`docs/INTERACTIVE-TOOLS.md`). To remove it set `remote.interactive.commands` to `[]`.
- **Bridge web channel against the real chatgpt.com and claude.ai: NOT VERIFIED.** No signed-in profile exists (the owner signs in with `bridge-login`), the selectors are untested against the live sites, and automated use of the consumer UIs may conflict with the platforms' terms (`docs/BRIDGE.md`). `bridge.web.platforms` is empty in the live config. The Claude Code channel is verified live. A channel for the ChatGPT and Claude desktop apps is not built.
- **OAuth.** The earlier 1-in-7 failure is still unexplained; 34 probe runs and every run today passed. The strongest finding is design-level: `remote-revoke` invalidates every grant, including a real ChatGPT grant, so `verify-remote.mjs` no longer calls it by default. The KV-consistency fix is prepared, typechecked and tested against the real library in Node, but not run in the Workers runtime and **not deployed (needs the owner)**. 16 grants created by the probe remain on the relay; one `remote-revoke` clears them (it also clears any real grant, so do it before connecting ChatGPT).
- A file whose name looks like a credential (`tokens.json`, `secrets.md`, `password.ts`) cannot be used through any tool even if harmless.
- The interactive browser cannot reach `localhost` or private addresses; it is not left to idle-close automatically (a remote client should call `browser_close`).
- Session journals keep previous file content under `data\sessions\<id>\blobs` and are not pruned automatically.
- `G:\PROJECTS\nas-agent` is an empty folder left behind because the session had it open; delete it. The Python environment in `lab\cua-venv` was created at the old path, so its launcher scripts may need recreating; it was not used in this change.
- Restart of Windows: NOT VERIFIED (`scripts\verify-reboot.ps1`). Computer use only permits Notepad. UFO and Cua not run. Local model needs a manual start. Hub: one reconnect per call, no health checks. No Git remote.

## Roadmap

`docs/ROADMAP.md`: Track A status per step, then the open-source audit, the desktop UI and Mini & Pets (documented, not implemented).

## Next step

Owner: (1) decide whether remote clients may run named commands (above); (2) connect ChatGPT (`https://nas-agent-relay.sufianaser.workers.dev/mcp`, approve the code on the PC) and run `node scripts/verify-workflow.mjs data\config.json` again from a real conversation by asking ChatGPT to do the same steps; (3) sign in once with `npm run cli -- bridge-login chatgpt` (and `claude`) if the web channel is wanted, then enable it and verify against the real sites; (4) decide on deploying `relay/proposed/` (`relay/proposed/APPLY.md`); (5) delete the empty `G:\PROJECTS\nas-agent`; (6) reboot check. Development: a ChatGPT-driven chained task across hub, browser and computer use; idle close for the browser; session journal pruning.
