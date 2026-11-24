# NAS Agent Pro — current status

Updated: 2026-11-24, late evening (Asia/Baghdad)
Canonical path: `G:\PROJECTS\NAS Agent Pro` (the earlier `nas-agent`, `nas-agent-lab` and `nas-agent-remote` folders were merged into it: the repository at its root, experiments in `lab\`, remote clients' workspace in `remote\`; the last two are ignored by Git)
Branch: `develop`. `feature/interactive-sessions` (cut from `develop` at `84b3504`) was merged into it locally with a merge commit after the validation below; the feature branch is kept.
Remote: no Git remote configured; nothing pushed.
Live relay: `https://nas-agent-relay.sufianaser.workers.dev` (Worker unchanged by this work; nothing deployed).

## Direction (owner, 2026-11-24)

ChatGPT is the primary intelligence and orchestration engine; NAS Agent Pro is its local execution platform. No further models or agent engines. Claude, Codex and OpenCode stay as they are. Details: `AGENTS.md`, `docs/ROADMAP.md`.

## Implemented

Everything from `84b3504` is kept (daemon and ledger, recovery, job kinds, native harness, hub, event feed, model providers including the optional `bonsai-local`, engines, containment, computer use, OAuth relay). Added since:

- **Unified path guard.** `src/path-guard.ts` and `src/policy.ts` apply one rule set to jobs, the harness, sessions and hosted tools; `src/hub-guard.ts` puts it in front of every tool of every hosted MCP server and strips credential entries from listings. The state directory, tokens, the config, `protectedPaths`, credential-looking files, private folders (`.ssh`, `.aws`, browser profiles, `.git\config`...) and Windows path tricks are refused.
- **Interactive sessions** (`src/sessions.ts`, `src/mcp-workbench.ts`): durable sessions; `fs_*` tools with a journal of previous content; checkpoints and rollback with conflict detection; background command runs with polling; verification records. State in `data/workbench.db`.
- **Git** (`src/git.ts`): `git` tool and `git_task` job kind; no network or history-rewriting operation; hooks off; credential files never staged or shown.
- **Task memory** (`src/memory.ts`): notes and work items per origin, `work_resume`; credentials refused.
- **Interactive browser and desktop** (`src/interactive.ts`): `browser_*` over the hosted Playwright MCP (public addresses only), `computer_*` over the Windows driver (permitted applications only); images returned.
- **Cross-chat navigator and context bridge** (`src/bridge.ts`, `src/bridge-web.ts`): registry, hand-offs, context transfer, `claude-code` channel (official, resumable, read-only) and `web` channel (`bridge-login`). See `docs/BRIDGE.md`.
- **ChatGPT connector readiness** (this round): every tool now carries MCP annotations, including the original task tools that had none (a test enforces it); the read-only `search` and `fetch` pair (`src/mcp-search.ts`) over notes, work items and conversations; `docs/CHATGPT-CONNECTOR.md`; `scripts/verify-chatgpt-readiness.mjs`. The stale line telling remote clients that no command execution exists was corrected.
- **OAuth** (`docs/OAUTH-INVESTIGATION.md`, `relay/proposed/`): the prepared Durable Object storage fix was reviewed and run inside the real Workers runtime locally (`relay/proposed/e2e-runtime.mjs`); not deployed.
- **Remote exposure** behind `remote.interactive` (all off by default). The live config enables sessions, the three `npm-*` commands, Git, memory, browser and bridge for the remote root only; desktop control stays local. 54 tools are offered through the relay.

## Verification evidence (2026-11-24, final build, run before the merge)

- `npm run typecheck`, `npm run lint`, `npm run build`, `npm --prefix relay run typecheck`: PASS. Tests: **50 of 50 PASS** (48 at the start of this round; added: `search` and `fetch`, and the annotation check).
- **Live end-to-end workflow through the public relay** (`node scripts/verify-workflow.mjs data\config.json`): **55 of 55 PASS**. OAuth; a project built with a bug; test fails; search; edit; patch; verification; bad change rolled back; Git branch and commits; memory and `work_resume`; every refusal (outside the remote roots, stale hash, credential files, parent folder, `.git`, unlisted and unknown commands, `push`, loopback, `localhost`, `file:`, closed session); a hand-off to Claude answered through the bridge and the same Claude conversation resumed; **navigation**: an existing ChatGPT conversation registered by address (normalised, foreign address refused), found by project and by title, recorded messages read, queued extraction, `search` and `fetch`; **context transfer**: a brand-new Claude conversation answered from the last messages of another, with no copy and paste; the interactive browser with an image screenshot; own-grant revocation measured at 0 seconds.
- **ChatGPT readiness against the live relay** (`node scripts/verify-chatgpt-readiness.mjs data\config.json`): **29 of 29 PASS**: discovery documents and exact issuer match, `iss` in the authorization response, both ChatGPT redirect-URI shapes through the full flow (with and without a scope), PKCE and `resource`, refresh, foreign redirect refused, initialize at four protocol versions, 202 for the initialized notification, ping, unknown-method error, 54 tools with valid names and descriptions and no `$ref`, every tool annotated, `search`/`fetch` shape, `GET /mcp` 405.
- Live relay regression (`node scripts/verify-remote.mjs data\config.json`): **25 of 25 PASS**. Live local (`node scripts/verify-local.mjs data\config.json`): **22 PASS, 1 FAIL**: `bonsai-local` is not running (the optional model is started by hand; code, script and registration unchanged). Live desktop (`node scripts/verify-interactive-local.mjs data\config.json`): **8 of 8 PASS**.
- **OAuth fix, runtime test** (`relay/proposed/e2e-runtime.mjs`, patched Worker in workerd through `wrangler dev --local`): **11 of 11 PASS**; a token issued before a full restart of the Worker was recognised after it; the identical suite on the unpatched Worker also passes 11 of 11 (equivalent behaviour; local KV emulation is consistent, so the consistency benefit itself is not measurable locally).
- **Grants:** all 21 leftover OAuth records were revoked on the owner's instruction (16, then 5 that the first listing did not show); `remote-status` reports **0 grants**.
- **Permissions preserved:** read and write roots, `commands`, hub servers, models, engines and computer-use settings in the private config are identical to the backup taken before the interactive features were enabled; only `remote.interactive`, two `remote.allowedKinds`, `gitExecutable` and `bridge` were added then.

## Known limits

- **Real ChatGPT conversation driving the tools: NOT VERIFIED.** The owner has not added the connector. OpenAI's help article says custom MCP servers have full support on Business and Enterprise/Edu on the web and read and fetch permissions for Pro; which applies to this owner's plan, how many of the 54 tools are allowed, whether image results render and how often ChatGPT confirms are unknown. The scripts behave like ChatGPT's client; they are not ChatGPT.
- **Remote commands are code execution.** With `npm-test` in `remote.interactive.commands`, a remote client that can write files can run project scripts as the Windows user. Not an OS sandbox. Owner decision, 2026-11-24: kept enabled for the remote workspace. To remove it set `remote.interactive.commands` to `[]` (`docs/INTERACTIVE-TOOLS.md`).
- **Bridge web channel against the real chatgpt.com and claude.ai: NOT VERIFIED.** No signed-in profile exists (the owner signs in with `bridge-login`), selectors are untested against the live sites, and automated use of the consumer UIs may conflict with the platforms' terms (`docs/BRIDGE.md`). `bridge.web.platforms` is empty in the live config. The Claude Code channel is verified live. A channel for the ChatGPT and Claude desktop apps is not built.
- **OAuth.** The earlier 1-in-7 failure is still unexplained; 34 probe runs and every run since passed. `remote-revoke` invalidates every grant, including a real ChatGPT grant, so `verify-remote.mjs` no longer calls it by default (use `--global-revoke`). The storage fix is reviewed and runtime-tested but **not deployed (the owner's action)**; its value against real cross-location KV can only be shown by a real ChatGPT connection or a probe from another region.
- A file whose name looks like a credential (`tokens.json`, `secrets.md`, `password.ts`) cannot be used through any tool even if harmless.
- The interactive browser cannot reach `localhost` or private addresses and is not closed automatically when idle.
- Session journals keep previous file content under `data\sessions\<id>\blobs` and are not pruned automatically.
- The Python environment in `lab\cua-venv` was created at the old path; its launcher scripts may need recreating. It is unused.
- Restart of Windows: NOT VERIFIED (`scripts\verify-reboot.ps1`). Computer use only permits Notepad. UFO and Cua not run. Local model needs a manual start. Hub: one reconnect per call, no health checks. No Git remote.

## Roadmap

`docs/ROADMAP.md`: Track A status per step, then the open-source audit, the desktop UI and Mini & Pets (documented, not implemented).

## Next step

Owner, in this order: (1) optionally deploy `relay/proposed/` now, while nothing real is connected (runbook in `docs/OAUTH-INVESTIGATION.md` section 9); (2) connect ChatGPT and approve the code (`docs/CHATGPT-CONNECTOR.md`), then run the test conversation there; (3) if the web channel is wanted, `npm run cli -- bridge-login chatgpt` (and `claude`), enable it in the config and verify against the real sites; (4) reboot check. Development: a ChatGPT-driven chained task across hub, browser and computer use; idle close for the browser; session journal pruning; per-grant revocation if the owner wants it.
