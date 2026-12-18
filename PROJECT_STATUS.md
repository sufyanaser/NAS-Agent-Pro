# NAS Agent Pro — current status

## 2026-12-18 | Claude | feature/desktop-app-allowlist (from develop c79a5ec) | Desktop app allowlist CLI and hard-deny — committed 4ba99b8 (not pushed)

- Owner chose (2026-12-18) to build the allowlist as a wrapper on the approved `permissions.json` rather than a second file. One source of truth: its existing digest covers every change, and a tampered, damaged or unexpected file still falls closed into lockdown.
- New CLI, PC only: `nas-agent apps list`, `apps allow <exe> [--tier observe|interact] [--via cli|ui]` (defaults to observe; `manage` is refused and stays config.json-only), `apps revoke <exe>`. Each change is audited (`desktop:apps-allow|revoke`, and `desktop:app-apply` for the App Manager path), and so is every no-prompt answer from `desktop_request_app` (`desktop:request-app`), all in SQLite `interactive_audit` (`audit.jsonl` does not exist). An allowed app is live without a restart through the existing hot reload, and `desktop_request_app` then answers it with no prompt and no approvalId, local and remote. Everything not allowlisted keeps today's answer unchanged.
- Hard-deny: `NOT_REQUESTABLE` now also lists remote-access tools (`REMOTE_ACCESS_APPS`: mstsc, msra, quickassist, TeamViewer, AnyDesk, RustDesk, VNC, Chrome Remote Desktop host, Parsec, Splashtop, ScreenConnect, UltraViewer) plus regedt32, regsvr32, eventvwr, perfmon and resmon. New `AGENT_OWN_APPS` (NAS Agent Pro and its UI, electron.exe, node.exe) is part of `deniedApps()`: never controllable, masked in captures, refused by `apps allow` and `app-apply`. It is kept out of `BUILT_IN_DENIED` on purpose, because `config.ts` rejects a config listing those names and an existing install must not fall into lockdown.
- `readApproved` now rejects unknown fields in the record, the policy and `policy.remote` (fail closed into lockdown). The writers never produce such fields, so existing files are unaffected.
- Security fix: before this change a `shell_run` script could run `permissions app-apply` / `permissions app` (verdict `run`, no approval) and grant itself apps. The `NEVER` pattern in `src/shell.ts` now refuses those and `apps allow|revoke`.
- PASS: typecheck, lint, `npm test` 361/361 (353 + 8 new in `test/desktop-allowlist.test.ts`). UI not changed (App Manager already calls `permissions app-apply --via ui`); UI verify not run.
- NOT VERIFIED: live end-to-end on the installed daemon (it runs the installed build, not this worktree). Known limits: `permissions app-apply` / `apps allow` fail on a config with no `remote` section (`editPolicy` always creates `remote.interactive`; `test/permissions.test.ts` asserts that, so it is left as it was). An owner-named `commands` entry that runs `node` with extra arguments can still reach the CLI (existing, documented code-execution risk). Hard-deny is enforced everywhere (owner decision 2026-12-18): `NOT_REQUESTABLE` (terminals, script hosts, consoles, remote-access tools) is part of `deniedApps()`, so even when the policy in force lists one, it is not controllable, not listed in `get_capabilities`, and its windows are masked in captures. Owner-added terminals stop working after upgrade, but the config still loads (no lockdown).
- Next: owner review, commit, and build an installer. Then on the PC: `nas-agent apps allow figma.exe --tier interact`, then via MCP `desktop_request_app("figma.exe","interact")` → granted; `powershell.exe` → refused.

## 2026-12-17 | Antigravity | develop | v0.4.7 Immediate Desktop App Permission Activation

- Implemented one-click immediate desktop application permission activation (`Observe`, `Interact`, `Revoke`) from the trusted local App Manager UI with zero secondary approval step (`applyAppPermissionDirect`, CLI `permissions app-apply`, Electron IPC `permissions-app-apply`, direct `Observe` ↔ `Interact` transitions).
- Implemented zero-restart live desktop policy synchronization (`Workbenches.syncDesktopPolicy` + `updateConfig` on `DesktopGuard`, `WindowManager`, `InputControl`, `hostDriver`, `ComputerFacade`, `VisionFacade`) so approved apps become immediately controllable via Desktop Host, `get_capabilities`, `desktop_status`, and active 2NAS sessions.
- Fixed Windows installed-app discovery (`src/app-probe.ts`) to exclude suffixed uninstallers/updaters/helpers and resolve real executables (`Adobe Creative Cloud` -> `creative cloud.exe` instead of `creative cloud uninstaller.exe`).
- PASS: root typecheck, lint, `npm test` (353/353), UI verify (lint, typecheck, 575/575 vitest, build), live Windows 11 acceptance (11/11 across Brave, Chrome, Adobe Photoshop, Adobe Creative Cloud, and Visual Studio Code).

## 2026-12-17 | Antigravity | develop | v0.4.6 Browser & Desktop Control Fix

Fixed browser and desktop control capability synchronization on installed copies:
- Root causes fixed: (1) `editPolicy` toggled `remote.interactive.browser` without adding/removing `browser_task` in `remote.allowedKinds`, and `mcp-server.ts` did not honor `remote.interactive.browser` for `browser_task` on existing approved policies; (2) installed copies ship `mcpServers: []` while bundling `@playwright/mcp`, so `wantsBrowser` was always false and interactive `browser_*` tools never attached; (3) `Daemon.syncPermissions()` did not hot-sync `remote.browser`, `remote.memory`, `remote.vision`, or `remote.sessions`; (4) `Permissions.tsx` and `AppManager.tsx` displayed green Enabled for Remote Desktop even when `desktop.running` was false (0 approved apps or restart pending).
- Added `src/builtin-browser.ts` to run bundled `@playwright/mcp/cli.js` lazily through the public-only `GuardProxy` when no custom `playwright` MCP server is configured, plus `Workbenches.attachBrowser` and live `syncPermissions()` propagation.
- PASS: `npm run typecheck`, `npm run lint`, `npm test` (351/351), `npm --prefix ui run verify` (lint, typecheck, 575/575 vitest, build), `npm --prefix relay run typecheck`, `relay/test/run-e2e.mjs` (5/5 suites: 18/52/53/8/3), `secret-scan.mjs`, `content-gate.mjs --self-test` (14/14), `npm audit --omit=dev` (0 across root/ui/relay), and live Windows 11 acceptance tests (12/12 including Notepad observe/capture/interact, built-in Playwright MCP `browser_open`/`browser_snapshot`/`submit_browser_task`, read-only Meta Business Suite in approved Brave browser, observe-only tier enforcement, unauthorized app exclusion, Emergency Stop, app revocation + restart persistence).
- Next: build signed Windows v0.4.6 installer, publish GitHub Release & signed `channel-stable` update manifest, upgrade installed copy, and verify live 2NAS capabilities.

## 2026-12-14 | Codex | develop | 0.4.4 candidate

Owner authorized integrating the existing app manager, approval recovery, developer workspace picker and related tests. Added per-origin desktop discovery, policy invalidation handling, first application proposals, broad-folder consent before mutation, RTL isolation, Windows write diagnostics and enrolled-device relay verification. Base dde5274. Candidate commit pending.

PASS engine typecheck, lint, build and 345 tests, UI verify including 575 tests, relay typecheck and five suites, version sync, dependency audits. Windows development host input 19/19 and window-only vision subset 6/6. Installed 0.4.3 passed 25/25 relay checks including grant revocation. The checkout identity is offline and distinct from the installed identity. Windows Controlled Folder Access blocked a protected-folder write (1123). No security settings changed.

Next verify CI, installer, signed update, clean guest lifecycle and installed 0.4.4. Live remote desktop remains unverified. No publication yet.

## 2026-12-12 (6) — Claude — candidate 65bb14b installed locally; draft refreshed

Two more installer defects found while installing on the build PC, both fixed: (1) a reinstall after an uninstall that kept data nested a new copy with default settings (`Installer.Normalize`); a kept folder is now claimed only with data\config.json, data\config.example.json, logs\ and a stateDir equal to this product's own state folder; (2) a fixed `.rollback` backup folder that could not be deleted blocked the next upgrade; each run now uses its own backup folder. CI 48914009605 (65bb14b) PASS.
Evidence on 65bb14b: installer sha256 `dd056688b797dbf534e6d8115da26d73aa88e82048afde462cea26b026acdc3f`, Authenticode Valid on this PC (internal EFF3F5D5); engine 335/335; packaged engine 22/22 with the legacy "git" value; installer scenarios PASS (fresh and upgrade at a custom path with spaces, reinstall over kept data, unrelated folder not claimed, upgrade with a locked stale backup, no duplicate task, real identity files unchanged); local install at the default path over kept data: same folder, config/permissions/device id/token byte-identical, one NASAgentPro-Daemon task, engine 0.4.2/65bb14b in one process, window open without a second engine, relay connected (3 grants), live 2NAS get_capabilities answered 0.4.2 with the same approved digest, native approval window approved by the owner (audit 573→574).
GitHub draft v0.4.2 now holds the 65bb14b assets (still draft, no tag, Latest v0.4.1). Remaining: regenerate the Sandbox kit for 65bb14b and run Clean (no Git) and Upgrade; the Upgrade guest must remove the 0.4.1 "git" value first to model a working 0.4.1 customer, and separately show a manual install over a non-starting 0.4.1. Commercial certificate and the v0.4.2 bridge pin still pending.
Observation, not changed: the engine allows 20 open sessions and old ones from other conversations stay open; closing them is the owner's choice.
## 2026-12-12 (5) — Claude — P0 fixed: engine did not start on PCs without Git

Found by Windows Sandbox (clean guest, no Git): the installer wrote `"gitExecutable": "git"` when `C:\Program Files\Git\cmd\git.exe` was missing, and the engine's config check (absolute git.exe only) refused it, so the engine exited at start (reproduced on the host with the packaged 86372d8 engine: exit 1). Present since 97576d9 (2026-11-24); the published v0.4.1 has the same check and installer default, so v0.4.1 installs on PCs without Git have an engine that does not run and cannot receive automatic updates; they can only be reached by a manual install of the fixed build. The 86372d8 candidate (GitHub draft) is known-bad and must be replaced.
Fix: Git is optional. Engine reads the exact legacy value "git" as "not configured" (never resolved on PATH); every other value keeps the strict rule. Installer writes gitExecutable only for an absolute git.exe under Program Files (ProgramW6432, ProgramFiles, ProgramFilesX86), else leaves it out. Clear message when a Git tool is used without Git. Tests `test/git-optional.test.ts` (absent, legacy, absolute, invalid values refused, message); `verify-release.mjs` now runs the packaged engine on the legacy value.
## 2026-12-12 (4) — Target: NAS Agent Pro v0.4.2 — Windows Final Edition (runbook; macOS excluded; NOT PUBLISHED)

Owner decision: Windows ships on its own as v0.4.2; macOS commercial distribution deferred. No new features. Approved source: `release/0.4.2` (code `86372d8`, CI 48906869806 green; docs up to `e4b5ed1`). `v0.4.2` has no tag and no GitHub Release yet, so the number is free; the internal 86372d8 builds were never distributed.

Blocked only on the owner (checked 2026-12-12): Windows Sandbox disabled (no WindowsSandbox.exe); the only code-signing certificate on the build PC is the internal self-signed EFF3F5D5; no Artifact Signing tooling. Publishing before both gates pass would breach RELEASE_POLICY line 174 and the owner's no-exception rule.

Certificate migration facts: 0.4.1 accepts an update only if the PRIMARY Authenticode signer's thumbprint is EFF3F5D5 (`checkPublisher`). Every 0.4.1 copy refuses an installer signed by a new publisher; dual signing does not help. Paths: (A) bridge — one extra release signed with EFF3F5D5, delivered only through the signed update channel to existing installs, carrying the new publisher pin; it needs its own version number, so the Final Edition would then be the following one; (B) no bridge — 0.4.1 customers reinstall v0.4.2 manually; the commercial installer never carries the internal certificate. Owner decided 2026-12-12: (A) bridge via auto-update. Open point for the owner: the bridge needs its own version between 0.4.1 and the Final Edition, so either the bridge is 0.4.2 (update channel only, never a public download) and the Final Edition is 0.4.3, or the owner names another scheme. Not decided by Claude.
DECIDED by the owner 2026-12-12: v0.4.2 = Bridge Update (signed with EFF3F5D5, delivered only through the signed Stable update channel to existing 0.4.1 installs, never a public download or GitHub Latest; it carries the new publisher pin and keeps EFF3F5D5). v0.4.3 = Windows Final Edition (signed only by the new commercial publisher; GitHub Latest Stable; agent.nascw.net downloads and Stable channel). macOS excluded.
RESUME AFTER RESTART (in this order): (1) Sandbox rehearsal with release\Sandbox-0.4.2-86372d8 (Clean.wsb, then Upgrade.wsb in a fresh sandbox; read Results\Clean.txt and Results\Upgrade.txt). (2) Wait for the commercial certificate. The bridge cannot be built before it: v0.4.2 must already pin the new publisher. (3) One commit: new pin (PINNED_PUBLISHERS thumbprint or PINNED_PUBLISHER_IDENTITIES EKU+root), CHANGELOG, version stays 0.4.2; CI; build bridge with --sign-provider store. (4) Next commit: version 0.4.3 (check-version-sync); CI; build final with --public-ca (sign.ps1 status=Valid). (5) Sandbox chain on the final builds: clean install of 0.4.3 shows Authenticode Valid; 0.4.1 -> 0.4.2 (EFF3F5D5 pin) -> 0.4.3 (new pin) by signed automatic update; uninstall. Publisher check never weakened: 0.4.1 code unchanged, identity pin requires Valid. (6) Owner approval, then merge, tag v0.4.3, GitHub Latest (Windows assets only), channel-stable, website.

Steps, in order:
1. Owner: enable Sandbox as admin (`Enable-WindowsOptionalFeature -Online -FeatureName Containers-DisposableClientVM -All -NoRestart`), restart. Rehearsal: `release\Sandbox-0.4.2-86372d8\Clean.wsb`, then `Upgrade.wsb` in a fresh sandbox (clean install, uninstall, signed auto-update 0.4.1→0.4.2; expected clean-PC status UnknownError).
2. Owner: commercial certificate — Artifact Signing (account, identity validation, certificate profile; give endpoint, account and profile names, then the profile EKU OID from the first signed file) or OV/EV on a token (give the thumbprint).
3. Pin the new publisher (keep EFF3F5D5): thumbprint in `PINNED_PUBLISHERS`, or EKU + "Microsoft Identity Verification Root Certificate Authority 2020" in `PINNED_PUBLISHER_IDENTITIES`. Tests, `node scripts/check-version-sync.mjs`, CI on one commit = the final commit.
4. Final build from that commit: `node scripts/build-installer.mjs --rebuild-release --channel stable --sign-provider artifact --public-ca` (or `--public-ca --cert <thumbprint>`); sign.ps1 must print status=Valid; `node scripts/verify-release.mjs`; `node scripts/release-kit/sign-update.mjs --channel stable`; SHA256SUMS and SBOM.
5. New Sandbox kit for that commit (copy `release\Sandbox-0.4.2-86372d8`, retarget commit and hash). Gate: Clean.txt reports Authenticode Valid on the clean guest; install, uninstall and signed update PASS.
6. Owner approval, then: merge into `develop` and `main`, tag `v0.4.2`, GitHub Release "NAS Agent Pro v0.4.2 — Windows Final Edition" as Latest (installer, .sha256, SHA256SUMS.txt, SBOM; no macOS assets); upload channel-stable files; update `/downloads` and the Stable channel on agent.nascw.net; verify download, install and link on a machine other than the build PC.

## 2026-12-12 (3) — Claude on release/0.4.2 — internal Windows build 86372d8 and new Sandbox kit

Windows build from clean `86372d8`, channel stable, INTERNAL ONLY (self-signed EFF3F5D5…): build/icon/content/package gates PASS; four binaries signed and timestamped; `release\NAS-Agent-Pro-Setup-0.4.2.exe` 210.1 MB, sha256 `78cd4212cadc1664f59ffcd44a931b6421764274e916098e5816da4ff10befd0`. Packaged engine `verify-release.mjs` 22/22 PASS. Local manifest signed (key 040ba426…, `release\channel-stable\`, not uploaded). Not for distribution.

Sandbox kit `release\Sandbox-0.4.2-86372d8\` (replaces Staging-0.4.2 for this build; old kit untouched): published 0.4.1 installer (matches GitHub digest 2467867…), the 86372d8 installer, its manifest, guest/verify scripts retargeted to 86372d8, and a Clean step that logs the installer's Authenticode status as a clean guest sees it. Run after the owner enables Sandbox: open Clean.wsb, then Upgrade.wsb in a fresh sandbox; results in its Results folder.
## 2026-12-12 (2) — Claude on release/0.4.2 — CI green on all platforms; public-CA signing path ready

CI 48904729365 on ea1d8fd: PASS lint/typecheck/tests/security, package Windows x64, package macOS arm64 and x64. On both macOS architectures the bundled engine ran from the signed .app on its own runtime and answered /health with v0.4.2 and the full commit; playwright-core resolved; strict codesign verify passed before and after DMG staging.

Owner policy (2026-12-12): commercial distribution with no security exceptions. The current self-signed certificate (EFF3F5D5…) is for internal tests only. macOS is commercially on hold until Developer ID and notarization exist. No Commercial Stable before every approval gate passes.

Signing prepared for a public CA without changing the architecture: `sign.ps1 -Provider store|artifact` (artifact = Microsoft Artifact Signing via signtool + Azure dlib, timestamp mandatory) and `-RequireTrusted` (status must be Valid); `build-installer.mjs --sign-provider store|artifact --public-ca` (no self-signed publisher.cer embedded, installer hides the Trust option). Updater: new identity pin `PINNED_PUBLISHER_IDENTITIES` (account EKU OID + chain root, Valid only) because Artifact Signing leaves rotate every day (72 h); shipped empty, thumbprint pin unchanged. Artifact mode is NOT VERIFIED against a real account.

Remaining, in order: (1) owner runs the Sandbox enable command as admin and restarts; (2) internal rehearsal: build Windows from the latest commit with the internal certificate, regenerate Clean.wsb/Upgrade.wsb for it, run install/upgrade/uninstall/permissions/update in Sandbox (expect "Unknown publisher" on a clean machine); (3) after the owner gets a public-CA certificate or Artifact Signing account: pin its identity, decide the 0.4.1 migration path, rebuild from the final commit, repeat the Sandbox gate on that build; (4) only then Commercial Stable for Windows.

## 2026-12-12 — Claude on release/0.4.2 — macOS bundle symlink root cause

CI 48902344205 (45f32d2): Windows package and checks PASS; macOS arm64 and x64 FAIL at the new symlink gate. Six `node_modules/.bin` links in `Contents/Resources/daemon` pointed to absolute paths in `release/.build-mac-*`. Cause: npm writes them as relative links and @electron/packager copies `--extra-resource` with fs-extra, which resolves link targets to absolute paths. Fix: `npm ci --no-bin-links` in `scripts/build-macos.mjs` (no runtime use of `.bin`; no install scripts in runtime dependencies). Gate and both `codesign --verify --deep --strict` unchanged. Windows build unchanged.

Stable is BLOCKED by owner-only gates: (1) the repository has no secrets, variables or `production-macos` environment, so Developer ID signing and notarization cannot run (`release.yml` needs APPLE_CERTIFICATE_BASE64, APPLE_CERTIFICATE_PASSWORD, APPLE_ID, APPLE_TEAM_ID, APPLE_APP_PASSWORD); (2) clean-VM install and upgrade (policy line 174) needs Windows Sandbox, which is disabled (Containers-DisposableClientVM and Microsoft-Hyper-V-All = Disabled; hypervisor present). Enabling it needs the owner's UAC and a restart. Nothing merged, tagged, published or deployed.

## 2026-12-12 — Codex on release/0.4.2 — Identity change detection and CI diagnostics

Run 48892362643 FAIL on Windows 2022 with the same shell timeouts. Returned gates to windows-latest, preflight native PowerShell and record failure-only timings without output or credentials. Fixed an additional CLI identity reset regression by checking file identity plus nanosecond modification time and size. Added an equal-time equal-size regression test. PASS actionlint, lint, typecheck, engine 328/328. Updated RELEASE_VALIDATION.md to distinguish 6656059 from later sources. Live verification still blocked because it halts the active queue. This commit is for CI on the test branch only. Check the next run before re-signing.

## 2026-12-12 — Codex on release/0.4.2 — Windows CI and signed staging evidence

6656059 only: signed four timestamped Windows files and portable contents, verified SHA-256, staged version, pinned publisher and Ed25519. Packaged profile PASS 22/22. Previous 0.4.1 updater PASS via local HTTPS update-check, three negative cases via local files, and approved desktop policy persistence in an isolated fixture. No live settings changed. Sandbox kit release/Staging-0.4.2 created locally. XML, script syntax and temporary TLS probe PASS. Guest install/upgrade, live approvals, uninstall and connector NOT VERIFIED. Owner chose to leave Sandbox disabled.

CI 48891182017 FAIL twice: three shell tests, outstanding processes at teardown and timed-out run. Test the Windows Server 2022 gate with native pwsh and failure propagation in both workflows. No timeout, product or test changes. actionlint and affected local tests PASS 10/10. Included in this CI commit. Next check new CI and rebuild from accepted SHA before publication. Test branch only.

## 2026-12-12 — Codex on develop — 0.4.2 local release candidate

Integrated the pending recovery, portal and release changes. Moved runner.temp out of job env in CI and release workflows (actionlint reproduced the invalid context on 4587887 and passes locally). Added local app proposals, removal and tier limits under digest approval. Newly granted apps no longer inherit manage. Isolated Windows PowerShell signature checks from PowerShell 7 modules. No live policy changes.

PASS locked installs and production audits (all three), lint, typecheck, engine 327/327, UI verify 562/562, relay typecheck and E2E 134/134, portal 47/47, version/build-info, content self-test, secret scan and diff check. Initial signature module and UI textbox failures fixed and rerun. Source commit includes this entry. NOT VERIFIED visual RTL, installed approvals and live remote verification (verify-remote calls halt). Next build signed candidate and verify in isolation. Hypervisor present, Hyper-V and Sandbox disabled. No push or deployment.

## 2026-12-11 (2) — Flagship Website Redesign Preview Ready (Antigravity, branch `develop`, NOT deployed to production)

- **Scope:** Full flagship product website rebuild for `https://agent.nascw.net/` inside `relay/src/portal.ts`, `relay/src/portal-styles.ts`, `relay/src/portal-demo.ts`, `relay/src/portal-assets.ts`, and `relay/scripts/sync-portal-assets.mjs`. Zero changes to `relay/src/index.ts`, OAuth 2.1/PKCE, `/mcp`, `/authorize`, `/device/*`, `/admin/*`, `/health`, `/updates`, or private data handling.
- **Canonical App Icon Provenance (VERIFIED):** Sourced directly unmodified from `ui/build/nas-agent-pro.ico` (SHA-256 `618d0c4db6642ada9099e630d991e4501509ec9a3799f67a13c6c19c2b9ce44a`, commit `37c042a`, compiled into `NAS Agent Pro UI.exe`, `NAS Agent Pro.exe`, `Setup.exe`, `Uninstall.exe`; 256px slice visually verified identical to `ui/public/nasai/nasai-app-icon.png` / `H:\Projects\NASai\assets\brand\nasai-app-icon.png`). Served unmodified at `/favicon.ico`, `/favicon.png` (48px), `/icon.png` (256px), `/apple-touch-icon.png` (256px), `/site.webmanifest`, and composited cleanly into `/og-image.png` (1200×630).
- **PASS (verified locally against `wrangler dev --local` preview on `http://127.0.0.1:8788`):**
  - `npm run typecheck`, `npm run lint`, `npm --prefix relay run typecheck`, `node scripts/secret-scan.mjs`: **PASS**.
  - `relay/test/run-e2e.mjs` (all 5 workerd suites: 18 + 50 + 53 + 8 + 3 = 132 assertions): **PASS**.
  - Route regression matrix: **28/28 PASS** (all HTML pages EN/AR, `/updates`, `/health`, `/.well-known/oauth-authorization-server`, all icon/OG/manifest/JS/proof-JPG assets, `POST /device/register` `403`, `POST /device/enroll/challenge` `400`).
  - Responsive matrix (`360`, `390`, `768`, `1024`, `1440`, `1920` × EN/AR): **12/12 PASS** (0px horizontal overflow, 0 console/page errors, 0 broken images).
  - Interactive QA: **6/6 PASS** (Hero sandbox demo client switcher + 4 scenarios + Approval Gate Approve/Deny/Timeout with 0 backend calls, Integration & OS tabs mouse+keyboard Arrow/Home/End, Copy URL button + clipboard, EN↔AR switch + subpage persistence, mobile drawer toggle + Escape close).
  - Accessibility (`a.skip`, landmarks, single `h1`, visible focus ring), `prefers-reduced-motion: reduce`, internal link crawl (13/13): **PASS**.
  - Typography upgrade: Desktop EN `H1 = 69.6px` (vs old `30.4px`), `H2 = 48.8px` (vs `19.52px`); AR `H1 = 58.4px`, `H2 = 42.4px`. Lab vitals on local preview: `LCP = 652ms`, `CLS = 0.0051` (lab only; not field CrUX).
- **NOT VERIFIED / PENDING OWNER APPROVAL:**
  - Production Cloudflare Worker deployment (`wrangler deploy`) and GitHub push are **HELD** pending explicit owner approval of the preview.
  - Real-device mobile Safari/iOS testing, production CDN field Core Web Vitals (CrUX), clean-PC Windows install, physical macOS hardware verification, commercial Windows CA signing, and Apple Notarization remain `NOT VERIFIED`.
- **Next:** Owner inspects before/benchmark/after screenshots (or runs `npx wrangler dev --local --ip 127.0.0.1 --port 8788 --var PUBLIC_ORIGIN:http://127.0.0.1:8788` in `relay/`) and approves pushing + deploying `relay/` to `https://agent.nascw.net/`.

## 2026-12-11 — v0.4.1 Production Release, agent.nascw.net Live Portal & Cross-Platform Distribution (Antigravity, branches `develop` & `main`)

- **Published & Live:**
  - **GitHub Repository (`https://github.com/sufyanaser/NAS-Agent-Pro`):** Default branch set to `main`; both `develop` and `main` pushed and synchronized (consolidated from `release/0.4.0-public-edition` `c4b28e4`; prior uncommitted edits preserved in `stash@{0}`).
  - **Official Production Domain & Portal:** **`https://agent.nascw.net`** live on Cloudflare Workers Custom Domain (Worker version **`e4f440f8-55be-4505-8c70-d2cd81c2ee50`**; legacy `https://nas-agent-relay.sufianaser.workers.dev` kept active via `workers_dev: true` for uninterrupted transition; existing local daemon verified connected with `3 grants`).
  - **Live Verified Endpoints (`200 OK` over HTTPS):** `/`, `/health`, `/activate`, `/connect`, `/devices`, `/permissions`, `/downloads` (live GitHub release links for Windows x64, macOS ARM64, macOS Intel x64, and `SHA256SUMS.txt`), `/privacy`, `/terms`, `/support`, `/updates`, `/updates/channel-stable/update-stable.json` + `.sig`, `/favicon.png`, `/icon.svg`, `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource/mcp`. Legacy `POST /device/register` stays **`403`** (closed); v2 Ed25519 enrollment (`POST /device/enroll/challenge`) is live.
  - **Official Stable Release (`v0.4.1`, Latest):** `https://github.com/sufyanaser/NAS-Agent-Pro/releases/tag/v0.4.1` and rolling `channel-stable`:
    - Windows x64 signed installer (`NAS-Agent-Pro-Setup-0.4.1-win-x64.exe`, 210.1 MB, SHA-256 `2467867538c0062ee9ac096baf52b9a89617cf6b69860a77b8731ff2495c5927`, Authenticode self-signed + DigiCert timestamped, zero embedded credentials, default relay `https://agent.nascw.net`).
    - macOS Apple Silicon DMG (`NAS-Agent-Pro-0.4.1-mac-arm64.dmg`, 213.1 MB, SHA-256 `0def8ae33e80a327005562e03a02d4080a6389fba633c439018922ca7594beef`, ad-hoc signed, built on GitHub Actions `macos-latest`).
    - macOS Intel x64 DMG (`NAS-Agent-Pro-0.4.1-mac-x64.dmg`, 222.9 MB, SHA-256 `e84d99f819a2afaa1b4dd13543eeb3671e322e2ba7c4d36db1329d6b783aaac9`, ad-hoc signed, built on GitHub Actions `macos-latest`).
    - Signed Stable update manifest (`update-stable.json` + `.sig`, Ed25519 key `040ba426e6d7ea37` wrapped via DPAPI at `%LOCALAPPDATA%\NAS CodeWorks\signing\update-signing-key.json`).
  - **Security Remediation Completed:** Deleted compromised `NAS-Agent-Pro-Setup-0.3.0.exe` and `.sha256` from the old `v0.3.0` GitHub Release.
  - **Official Integration Packages:** `integrations/chatgpt/` and `integrations/claude/` prepared with OAuth 2.1 + MCP config, branding assets, and policy URLs.
- **PASS (verified on 2026-12-11):** secret scan (15/15 + full history clean), content gate (14/14), `npm audit --omit=dev --audit-level=high` (0 across root/ui/relay), daemon lint/typecheck/tests (316/316), relay typecheck + 5/5 workerd E2E suites (18/50/53/8/3), UI verify (lint/typecheck/543/543 vitest/build), Windows 0.4.1 build/content/package/signature gates, GitHub Actions `release-macos` (both `arm64` and `x64` green), live `agent.nascw.net` HTTPS verification.
- **Remaining / Owner Actions:**
  1. Back up `%LOCALAPPDATA%\NAS CodeWorks\signing\update-signing-key.json` and the Windows code-signing cert (`scripts/installer-kit/backup-signing-key.ps1`) to offline storage.
  2. Set `ADMIN_TOKEN_SHA256` on `nas-agent-relay` if operator `/admin/devices` endpoints are needed.
  3. Commercial Windows code-signing certificate / Azure Trusted Signing (removes SmartScreen warning on new PCs) and Apple Developer Program credentials (`APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_TEAM_ID`, `APPLE_APP_PASSWORD`) for Developer ID signing & Apple Notarization of macOS DMGs.
  4. Submit ChatGPT (`integrations/chatgpt/SUBMISSION.md`) and Claude (`integrations/claude/SUBMISSION.md`) directory applications using the publisher's OpenAI/Anthropic accounts (custom Remote MCP `https://agent.nascw.net/mcp` works immediately).
  5. Clean-machine Windows & physical macOS end-to-end install/update smoke tests remain `NOT VERIFIED` on separate hardware.

## 2026-12-08 (5, current) — 0.4.0 Public Edition: built, signed and validated locally; NOT Public Ready (Claude Code session, branch `release/0.4.0-public-edition`)

- **State.** Version 0.4.0. Installer `release\NAS-Agent-Pro-Setup-0.4.0.exe` built from `4242930` (210.0 MB, sha256 `2829ddb3a5b0ca851a80c2d2e65e7f604bc1f9fd346f60a4d5e42e7442888fcc`, channel stable, signed); update set in `release\channel-stable`. Local commits only: nothing pushed, published or deployed. The owner's summary is `FINAL_REPORT.md`.
- **Superseded.** The first 0.4.0 build (`902c0a1`, sha256 `9ceaeb03...f616`) shipped internal documents inside the package; it is in `release\_superseded-0.4.0-902c0a1\` and must not be distributed. The 0.3.x installers, each with an enrollment key inside, are in `release\_older-builds-with-shared-key\`.
- **What 0.4.0 is.** No key in the installer; each PC makes its own Ed25519 identity (DPAPI); nothing reaches the relay before the owner links the PC (engine, command line and window); signed enrollment and requests; relay limits, rotation, operator removal and ban; the approval countdown can only deny; signed update manifests with channels and downgrade protection; package by allow-list with content gates; secret scanner and CI gates.
- **Documents.** `FINAL_REPORT.md`, `PUBLIC_RELEASE_AUDIT.md`, `SECURITY_ARCHITECTURE.md`, `DEVICE_IDENTITY.md`, `RELAY_OPERATIONS.md`, `PUBLIC_INSTALLATION_GUIDE.md`, `CHANGELOG.md`, `RELEASE_CHECKLIST.md`, `RELEASE_VALIDATION.md`.
- **PASS.** Secret scan; audit 0; engine 315/315; relay five suites (18, 50, 53, 8, 3); window 543/543; build, content and package gates; signatures; packaged engine in a throwaway profile 22/22; installer file and update set with the packaged verifier 12/12; the real window against a throwaway engine 19/19. Details: `RELEASE_VALIDATION.md`.
- **FAIL (by code reading, not run).** (a) Two Windows users on one PC: one machine-wide task name and one fixed port. (b) The setup wizard's relay step offers a developer command (`node …cli.js remote-status`) to an install that is not linked; the first screen of a new install (the Connect card) is correct. Both need a new build.
- **Upgrade on this PC: PASS** (owner approved, 2026-12-08). 0.4.0 installed over 0.3.3 in 5 s; settings, permissions and the device credential unchanged; task registered and enabled; engine on 0.4.0; live relay link back with 3 grants; a live Claude connector reached the 0.4.0 engine; crash recovery through the task in 1.8 s. `RELEASE_VALIDATION.md` section 8.
- **NOT VERIFIED.** A fresh install; a clean PC; the uninstaller; start at logon; a key-pair install on a deployed relay; two real accounts; a real update; the native "Link this PC" dialog on screen; CI on GitHub. Not done: the review of current ChatGPT and Claude connector documentation (brief section 09).
- **Deliverables.** `release\` in this worktree (ignored by Git), with a copy of the installer, its checksum and `channel-stable\` in `G:\PROJECTS\NAS Agent Pro\release\0.4.0\`.
- **Leaked key closed on the relay (2026-12-08, owner approved).** `ENROLL_KEY_SHA256` was deleted from the live Worker; `POST /device/register` now answers 403, also with the leaked key; registered devices, the owner path and this PC's link (3 grants) still work. Live version after the change: `1d29445f-8f62-403a-af68-534ab5372b47` (before: `8b877f52-2abb-4790-a525-1b0d13955500`). **Do not roll the Worker back to `8b877f52` or any earlier version: a version carries its secrets, so that would make the leaked key valid again.**
- **BLOCKED on the owner.** (1) The `v0.3.0` installer asset, which holds the (now useless) key, is still published; removing or replacing it is the owner's call. (2) Relay deployment: until it happens an installed 0.4.0 cannot enroll on the live relay. (3) Back up the update key at `%LOCALAPPDATA%\NAS CodeWorks\signing\update-signing-key.json` (made in this session; only its public half is in the repository).
- **This PC.** The installed copy is 0.4.0 (stable, signed, commit `4242930`). The engine (2NAS) is running again and the task `NASAgentPro-Daemon` is Ready. The install still proves itself to the relay with its device token from 0.3.x (legacy mode); it was not moved to a key pair.
- **Next.** The owner's decisions above; then `RELEASE_CHECKLIST.md` parts B and C on a second PC; then publishing (part D) only after the owner approves the readiness report.

## 2026-12-08 (4) — 0.4.0 phase 1b: review fixes (Claude Code session, branch `release/0.4.0-public-edition`)

- Fixed after review: the command line no longer sends anything while the link is off; a running daemon picks up a rotated key and reconnects; `remote-reset-identity yes` is the owner's way out of an unusable key; the daemon re-enrolls when the relay forgot the device. Details: `DEVICE_IDENTITY.md`.
- Relay hardened: IPv6 /64 counts as one source, slot reserved before storing, counters in their own object, operator removal bans the key, idle enrollments evicted at capacity, `clock_skew` answer.
- PASS: root typecheck, lint, 302/302; UI lint, typecheck, 525/525; relay typecheck; relay suites 18, 50, 53, 8, 3 in workerd (the daemon's own client reaches a real MCP answer through the tunnel); content gate self-test 14/14.
- Fixed a pre-existing flaky test (`developer-gate`, fixture timing only).
- Residual risk, written down not closed: a distributed enrollment flood can hold the relay-wide hourly cap; DPAPI through PowerShell fails under Constrained Language Mode.
- NOT VERIFIED: full installer build with the new gates. BLOCKED: relay deployment.
- Unchanged for the owner: the leaked key is live until `ENROLL_KEY_SHA256` is deleted; the `v0.3.0` asset is still published; 2NAS is stopped on this PC.

## 2026-12-08 (3) — 0.4.0 phase 1: device key pairs, signed enrollment, no key in the installer (Claude Code session, branch `release/0.4.0-public-edition`)

- Owner's decision: open enrollment bounded by rate limits. Design and limits: `DEVICE_IDENTITY.md`.
- Daemon: every new install makes an Ed25519 key pair on first start (`src/device-identity.ts`), private key wrapped with DPAPI for the current Windows user, device id derived from the public key, never regenerated. The relay is contacted only while the owner's link switch is on (`remote-link on|off`, followed by the running daemon within 2 s). Enrollment and every later call and connection are signed (`src/enroll.ts`, `src/relay-client.ts`). New CLI: `remote-identity`, `remote-link`, `remote-unregister`, `remote-rotate-key`.
- Relay (`relay/src/index.ts`, `relay/src/device-auth.ts`), added beside the existing paths: challenge and signature enrollment, per-address and relay-wide limits, replay protection (timestamp and one-use nonce), key rotation, operator list and removal behind `ADMIN_TOKEN_SHA256`, hourly cleanup. The relay-wide approval lock was removed (per-device lock kept). The owner path and token devices are unchanged.
- Installer and build: no enrollment key is read, compiled in or written to `config.json`; `scripts/make-enroll-key.mjs` removed; the package is built from allow-lists (4 scripts, 4 documents plus `DEVICE_IDENTITY.md`) and a content gate refuses credential files, an enrollment key or build-PC paths.
- PASS: root typecheck, lint, tests 294/294 (17 new, including real DPAPI and "no request leaves the PC while the link is off"); UI lint, typecheck, tests 525/525; relay typecheck; relay in workerd 50/50 (legacy) and 43/43 (key pairs, using the daemon's own signing code); installer kit compiles.
- NOT VERIFIED: a full installer build with the new gates; an installed copy enrolling against a deployed relay; `OPEN_ENROLLMENT=off`; `/admin/*` answering 404 without the secret.
- BLOCKED: relay deployment (owner's separate approval). Until then an installed 0.4.0 copy cannot enroll on the live relay.
- Not built yet: the window's link switch and first-run screen; deny-only approval countdown; signed update channels; CI gates; `cross-spawn` fix; migration of token devices; version bump to 0.4.0.
- Still open for the owner: delete `ENROLL_KEY_SHA256` on the Worker and remove the `v0.3.0` asset (leak A1). 2NAS is still stopped on this PC.

## 2026-12-08 (2) — public release audit for 0.4.0: publish path stopped (Claude Code session, branch `release/0.4.0-public-edition`)

- New branch `release/0.4.0-public-edition` from `fix/approval-window-pending` at `3d731b6`. Only documents changed. Full findings: `PUBLIC_RELEASE_AUDIT.md`.
- FAIL, confirmed leak: the installer attached to the public GitHub release `v0.3.0` embeds the enrollment key dated 2026-11-30 (the repository is public). Owner actions, not done: delete or replace `ENROLL_KEY_SHA256` on the Worker; remove or replace the `v0.3.0` asset.
- Correction to the entry below: "enrollment key embedded" is a defect under the 0.4.0 brief, not a pass. The 0.3.3 installer built today embeds the second key (2026-12-01), found in no other installer and not in the installed config; the relay accepting it is NOT VERIFIED. The share folder was renamed to `release\_DO-NOT-DISTRIBUTE-0.3.3-share\`; do not distribute it.
- Other FAIL items: shared static key by design; bearer token in a plain file (no key pair, no DPAPI); no rate limit on registration, global device cap and global approval lock; auto-updater installs an unsigned rolling build on a SHA-256 alone; approval countdown can approve at zero; package ships owner identifiers in `docs/ROLLBACK-*.md`; CI has no gates; `npm audit` reports 1 critical (`cross-spawn`, transitive) in the root package.
- PASS: no key or credential file in Git history (both keys searched with `-S`, sensitive paths, token patterns: only test fixtures); private signing key not in repo or installer; `develop` is an ancestor of HEAD.
- NOT VERIFIED / BLOCKED: clean PC, second Windows user, two accounts, live relay with new code (deployment needs separate approval). The final release gate cannot reach PASS in this session.
- 2NAS is still stopped on this PC (task `NASAgentPro-Daemon` Disabled).
- Next: owner rotates the leaked key and chooses what gates registration; then device key pair with DPAPI, signed enrollment in the relay (added beside the existing paths), deny-only countdown, package allow-list, signed update channels, CI gates.

## 2026-12-08 (1) — signed 0.3.3 installer rebuilt from `3d731b6` for other PCs; 2NAS stopped (Claude Code session, branch `fix/approval-window-pending`)

- Owner's request: prepare the final build for installation on other PCs, then stop 2NAS. No source change. Worktree `daemon-unification` at `3d731b6`, clean tree. The main checkout (`integrate/stage-d-fixes`, 0.2.0) is 30 commits behind this branch.
- Built with `node scripts/build-installer.mjs --rebuild-release`: `release\NAS-Agent-Pro-Setup-0.3.3.exe` (210.1 MB, sha256 `eabbdd9b842bbd5733742516f0664b430de3c8a03a894033592abf4435caf9d7`), portable zip, build report. Share folder `release\NAS-Agent-Pro-0.3.3-share\` holds the installer, its `.sha256`, the public certificate and an Arabic install note; no config, token, permissions file or loose enrollment key.
- The earlier signed 0.3.3 files (built from `f7a6792`, sha256 `42c1ba66...12e0`) were moved to `release\_previous-0.3.3-f7a6792\`. Two different installers now carry version 0.3.3; the commit in `VERSION.json` tells them apart.
- PASS: root typecheck, lint, tests 277/277; UI lint, typecheck, tests 525/525; build gate and package gate at `3d731b6`; `VERSION.json` `signed: true`; Authenticode `Valid` with DigiCert timestamp on Setup, launcher, window and Uninstall; `.sha256` files match. An enrollment key is embedded (see the correction in the entry above: this is a defect, and the key is not the one earlier installers carry).
- NOT VERIFIED: running this installer (not run on this PC, because it repoints the daemon task); install on another PC; SmartScreen there; ChatGPT link from an installed copy on another PC.
- 2NAS is stopped on this PC at the owner's request: daemon processes ended (port 4405 closed) and the scheduled task `NASAgentPro-Daemon` is Disabled (it has a 5-minute repetition that would restart the daemon). To start again: `Enable-ScheduledTask -TaskName 'NASAgentPro-Daemon'; Start-ScheduledTask -TaskName 'NASAgentPro-Daemon'`. `NASAgentPro-AutoUpdate` was already Disabled.
- Not done: no commit, push, merge, GitHub release or Worker deployment. The main checkout still has an uncommitted favicon change in `relay/src/index.ts` (Worker only, not part of the installer) and an untracked `scripts/start-ui-live.cmd`.
- Next: owner installs on a second PC and checks the ChatGPT screen; decide whether to bump to 0.3.4 so the version alone identifies the build; merge this branch into the main line.

## 2026-12-01 (evening) — daemon unification and version footer (Claude session, branch `fix/daemon-unification`)

- Two daemons were running (development 4395 and installed 4405) because nothing made the daemon a per-user singleton; the window followed its own config, so approvals shown by the daemon the connector reaches never appeared in the installed window. Fix in the worktree: one instance record per user, `/health` identity, window follows the live instance, footer with version/daemon/port and build details, launcher and installer prevent a second daemon, installer rolls back on failure and repoints the daemon's scheduled task to the installed copy.
- PASS: root typecheck, lint, build, tests 242/242 (final run); UI typecheck, lint, tests 454/454, build. PARTIAL: one earlier root test run failed once (`security-hardening`, ECONNRESET, cause not established).
- NOT VERIFIED: compile of the C# kit; installer run, migration, installed footer, live approval in the installed window, reboot recovery.
- Next: commit on this branch, build the installer, owner-approved migration and install, then live verification. The old development daemon is left running until the installed one is verified ready.

## 2026-12-01 (later) — approval window settings and 30-second countdown (Claude session, branch `claude/tool-setup-approval-03ee7f`)

- Settings for the approval window: placement (five positions), display (compact or detailed), notice (focus or quiet), a new "chime" tone, and a countdown that decides the request after 30 seconds (approve or deny, off by default).
- PASS: UI typecheck, lint, vitest 431/431 (new tests for the countdown and the settings parsing), UI build. A request that needed approval was created and approved by the owner, and the script ran.
- NOT VERIFIED: the new layout and the countdown on screen with a live waiting request; placements and the quiet notice on screen; the Settings screen visually.
- Next: create a waiting request with the countdown turned on and check the countdown and the automatic decision on screen; then check each placement.

## 2026-12-01 (later 2) — approval window top right, 30-second countdown bar, client note (Claude session, branch `claude/tool-setup-approval-03ee7f`)

- Top-right default, a bar draining over 30 seconds, and the pending answer tells clients that the owner window decides by itself after 30 seconds.
- PASS: UI typecheck, lint, vitest 431/431; root typecheck and tests 235/235; a request decided within the countdown and the script ran.
- NOT VERIFIED: a screenshot of the new card; the daemon text needs the main checkout build (the daemon runs from there).
- Next: owner confirms the card on screen; then the daemon build from the branch once merged.

## 2026-12-01 — tool activation check and approval hold for ChatGPT and Claude (Claude session, branch `claude/tool-setup-approval-03ee7f`)

- Worktree `tool-setup-approval-03ee7f` at `c9c1f73`; no code changed; `npm ci` run here (node_modules and dist are local, not committed).
- PASS: typecheck; build; `npm test` 235/235; `node --test dist/test/approval-hold.test.js` 1/1 (an approval inside the hold runs the script in the same call); `scripts/verify-chatgpt-readiness.mjs` against the owner config 35/35 (live relay `https://nas-agent-relay.sufianaser.workers.dev`, owner path, 83 tools, OAuth PKCE, redirect allow-list includes claude.ai).
- Daemon task `NASAgentPro-Daemon` is Running; no local HTTP health answer on port 4397 was obtained, but the relay reached the daemon (readiness 35/35).
- NOT VERIFIED: a live Claude connection (no Claude connector is registered by this check; the owner adds it in Claude with the same URL `.../mcp` and approves); the approval notice appearing in a live ChatGPT or Claude conversation (`approval_wait` and the pending answer were tested only in unit tests); the approval window on screen.
- Next (owner): add the connector in Claude with `https://nas-agent-relay.sufianaser.workers.dev/mcp`, ask for a `shell_run` that needs approval, and check that the approval window or monitor shows it and that the conversation resumes after approval.

## 2026-11-30 — connector link inside the installed program (multi-device relay) (Claude chat session)

- Branch `integrate/stage-d-fixes`. Committed locally, NOT pushed, Worker NOT deployed. Owner's goal: install the program, see the ChatGPT link inside it, add it to ChatGPT, approve, and it works.
- Done: multi-tenant `relay/src/index.ts` (device registry, per-device tunnels, approval bound to the device, gated `POST /device/register`), daemon enrollment (`src/enroll.ts`, id and token files, background registration), new ChatGPT screen in the UI with link, status and in-app approval, installer embeds relay URL and enrollment key, rebuilt signed `Setup.exe` (sha256 `ce3ba665...dae61`) and a regenerated share zip (sha256 `f521eec9...74e5`). Details: `docs/CHATGPT-CONNECTOR.md` ("Installed copies on other PCs"), `docs/RELEASE-0.2.0.md`.
- PASS: root typecheck, lint, 235/235; UI typecheck, lint, 425/425; relay typecheck and local workerd e2e 29/29; silent install, launch from the installed copy (daemon up, `remote-device.id` and `.token` created, registration attempted, `401` from the old live Worker, retries), silent uninstall, all cleaned.
- NOT VERIFIED: the real daemon against the new Worker over TLS, registration accepted, a live ChatGPT connection from an installed copy, other PCs, a screenshot of the ChatGPT screen in the installed window.
- Blocked on the owner: deployment. Steps: approve; set `ENROLL_KEY_SHA256` himself (`cd relay`, `npx wrangler secret put ENROLL_KEY_SHA256`, hash from `node scripts/make-enroll-key.mjs`); `npx wrangler deploy`; live check. Rollback Worker versions `c8a167a6-6edf-4bcc-965a-0831ee7240e3` and `7e1697f5-0403-4157-b4d4-ceb4e275cd25`.
- Risks: the enrollment key is extractable from the installer (can register devices, cap 500, cannot reach any PC); an existing install keeps its old `config.json`; Uninstall does not call `/device/unregister`; the daemon does not strip a BOM from `config.json`.

## 2026-11-27 — approval window apart from the monitor, TIK/TIN sound, project/conversation context, activity log (Claude chat session)

- Working tree, not committed; daemon and UI NOT restarted, so nothing here is live yet. Daemon: run/approval events carry project, conversation, work item, reasons; new `src/activity-log.ts` writes `logs\activity\` (`latest.md` is the file to hand to Claude or ChatGPT). UI: new approval window (`ui/electron/approval-window.ts`, `ui/src/approval/`), notification settings card, monitor shows a "waiting" banner and context chips.
- PASS: root typecheck, lint, `activity-log` 7/7; UI typecheck, lint, 416/416, build. PARTIAL: root `npm test` 177/178 (`browser.test.js` failed once while the UI suite was starting; passes alone; file untouched).
- NOT VERIFIED: pop-up on screen and remembered position, the sound heard, a live approval through the daemon, activity files from a live run.
- Next: owner restarts the daemon and the UI, triggers one approval from ChatGPT (after refreshing the connector tools), checks position / sound / `logs\activity\latest.md`; then decide the `classifyScript` tuning (see the log entry for the proposals).

## 2026-11-26 — process names with spaces; DeepSeek Harness at `interact` (Claude chat session)

- Working tree, not committed. Name pattern accepts spaces in `config.ts`, `app-grants.ts`, `interactive.ts`; `orchestrator.ts` still has the old pattern (other session's file). Config: `deepseek harness.exe` permitted, `interact` for remote, launch path set. Daemon PID 29876.
- PASS: typecheck, lint, build, 165/165, live `desktop_apps` (5 processes, tier `interact`). NOT VERIFIED: pictures and input inside its window (no visible window at the time), `desktop_request_app` from ChatGPT.

## 2026-11-26 — `desktop_request_app`: applications requested from a conversation, approved on the PC (Claude chat session)

- Working tree, not committed. `src/app-grants.ts`, tool in `src/interactive.ts`, instruction sentence in `src/mcp-server.ts`, `test/app-grants.test.ts`. Illustrator added by hand at `interact` for remote connections. Daemon PID 56724.
- PASS: typecheck, lint, build, 165/165; `desktop_status` shows `illustrator.exe: interact`.
- NOT VERIFIED: the new tool called from ChatGPT, its approval card in the monitor, the write to the real configuration file.
- Next: owner asks ChatGPT for an application that is not permitted yet and approves it in the monitor.

## 2026-11-26 — live monitor window, by Claude chat session

- Working tree, not committed. New run and approval events (`src/events.ts`, forwarded on `/events`), and a third UI window (`ui/electron/monitor.ts`, `ui/src/monitor/`) that opens with the UI and whenever a run starts or a request waits.
- PASS: root typecheck, lint, build, 163/163; UI typecheck, lint, 385/385, build; on-screen capture of a remote `ping` run while running and after it finished. Daemon PID 61168.
- NOT VERIFIED: the waiting-request card with a real approval, tray entry, second display, light theme, `verify:app`.
- Next: owner tries `shell_run` from ChatGPT with the monitor open (one ordinary script, one needing approval); then start-at-logon and remembered position if wanted; then the remote VS Code capability. The RC1 package in `release\` is a separate copy and has none of today's work.

## 2026-11-26 — shell follow-up (standing approvals, client instructions, 15-minute limit), by Claude chat session

- Working tree, not committed. `shell_grants` standing approvals for ordinary kinds of change (credentials, disks, accounts, elevation, network and hidden commands are still asked every time); `instructions` for relay clients; `desktop-grants` / `desktop-revoke-grants`; `shell.timeoutMs` 900000 in the private config; daemon PID 50412.
- PASS: typecheck, lint, build, 163/163. From the owner's ChatGPT conversation: `shell_run` reachable, approval requested and accepted, run started; that run then timed out at the old 120 s limit.
- NOT VERIFIED: standing approval from ChatGPT, effect of `instructions`, `shell` approvals in the UI, `verify-remote.mjs`.
- Next (owner's request): live monitor window that opens with the agent — needs run and approval events in `src/events.ts` and a compact window in `ui/`. Then the remote VS Code capability. Commit is still to be decided with the Stage F edits.

## 2026-11-26 — approval-gated PowerShell for sessions (`shell_run`), by Claude chat session

- Implemented in the working tree, not committed: `src/shell.ts`, `test/shell.test.ts`, and edits to `config.ts`, `types.ts`, `desktop-guard.ts` (`takeApproval`), `sessions.ts`, `workbench.ts`, `mcp-workbench.ts`, `mcp-server.ts`, `terminal.ts`, `config.example.json`. Private config has `shell.enabled` and `remote.interactive.shell` on; daemon restarted (PID 30312).
- PASS: typecheck, lint, build, `shell.test.js` 3/3, full suite 163/163 on the second run (first run 162/163: one `ECONNRESET` in the bridge WebChat test of `security-hardening`, 8/8 alone), live `get_capabilities` with `interactive.shell: true`.
- NOT VERIFIED: `shell_run` from a real ChatGPT conversation through the relay, the approval of action `shell` in the UI, `verify-remote.mjs` (remote roots are now the drives).
- Next: refresh the ChatGPT connector and run `shell_run` end to end (one ordinary script, one that needs approval); then decide who commits (the tree also holds the Stage F edits); then the remote VS Code capability.

## 2026-11-26 — remote access widened to all drives (config only, by Claude chat session)

- `data\config.json`: remote read/write roots are now C: to H: (same as local); 12 read-only Windows diagnostics and `npm` are session commands for remote connections. Backup: `data\config.pre-full-access-2026-11-26.json`. Daemon restarted (PID 34360). No source, test, relay or Git change.
- PASS (live through the remote connector): config load, capabilities, read outside the old remote root, `whoami /groups` (Medium integrity), refusal of `.git/config`. NOT RUN: typecheck, lint, tests, `verify-remote.mjs` (re-check its remote-root expectations), remote write, real ChatGPT conversation.
- Next: (1) remote VS Code capability (`remote.interactive.vscode`, hub is local-only today); (2) approval-gated shell for PowerShell/node with the owner's per-request approval. See the log entry of this date.

## 2026-11-26 — MCP and editor connection follow-up

- Branch `integrate/stage-d-fixes` at `54c5749`, with the five pre-existing uncommitted Stage F edits preserved. The new change in `src/mcp-hub.ts` prevents replay of a tool call after its downstream MCP session terminates; the failed connection is dropped and a later call can reconnect. `test/mcp-relay-lifecycle.test.ts` verifies one invocation for a terminated call.
- PASS: root typecheck, lint, build and 160/160 tests; relay typecheck; live ChatGPT relay readiness 35/35; remote policy and workflow 26/26; integration registry and configured local hub health 11/11. The NAS Agent Pro MCP connector answered `get_capabilities` from this ChatGPT conversation.
- VS Code: the installed extension's authenticated local SSE endpoint started when VS Code opened the project; a direct authenticated MCP connection listed 27 tools and returned the correct workspace. The separate `NAS VSCode MCP` ChatGPT connector still returned `McpServerError: Session terminated` both before and after local VS Code startup. Its remote connector path is outside this repository; no fix or live reconnect for that connector is verified.
- PowerShell/terminal: existing named-command execution, captured output and cancellation remain verified by the 160-test suite. No unrestricted PowerShell command was enabled. Adobe/browser detection: installed apps and configured Playwright hub were detected in the live registry check; this does not verify actions in every app.
- No private configuration, remote scope, OAuth rules or deployment was changed. No commit or push was made. Next: diagnose the separate VS Code connector service/session, then validate editor actions and the named PowerShell workflow end to end under the owner's configured permissions.

Updated: 2026-11-25 (Asia/Baghdad)
Canonical path: `G:\PROJECTS\NAS Agent Pro` (the earlier `nas-agent`, `nas-agent-lab` and `nas-agent-remote` folders were merged into it: the repository at its root, experiments in `lab\`, remote clients' workspace in `remote\`; the last two are ignored by Git)
Branch: `integrate/stage-d-fixes` (Stage F operational acceptance complete; `develop` remains untouched at `a1b1629`). Rollback checkpoint tags: `rollback/pre-oauth-do-store` (`1488b71`), `rollback/pre-desktop-control` (`a1b1629`).
Remote: no Git remote configured; nothing pushed.
Live relay: `https://nas-agent-relay.sufianaser.workers.dev`, Worker version **`7e1697f5-0403-4157-b4d4-ceb4e275cd25`** (OAuth Durable Object storage + authorization-page `form-action` CSP fix, deployed 2026-11-24 on the owner's instruction; `relay/src/index.ts` changes on `integrate/stage-d-fixes` are **not deployed**). Earlier rollback targets: `448f39d3-e233-4df3-9e7e-5fcef7adb568`, `c8a167a6-6edf-4bcc-965a-0831ee7240e3`.

## Reliability and fault-tolerance upgrade (2026-11-30, branch `feature/reliability-fault-tolerance`)

- Separate branch and worktree off `54c5749`; not merged. See `docs/RELIABILITY.md` for root causes, design, measurements and limits.
- typecheck PASS, lint PASS, build PASS, tests 188/188 PASS; live `desktop-host.ps1` lane check PASS. NOT VERIFIED: relay deployment, live ChatGPT run, STA/MTA change (not made).
- Merge note: the main checkout has uncommitted changes from other sessions; conflicts are likely in `orchestrator.ts`, `daemon.ts`, `mcp-http.ts`.
- Phase 6 (same branch, local only): task continuity (`dispatched`, `recovery`, reconcile, declared `fallback`, opt-in `replayIfAbsent`, discoverable interrupted tasks, idempotent start), live validation, fault injection, soak. typecheck PASS, lint PASS, build PASS, tests 205/205 PASS (two consecutive full runs). Stand-in soak 5 min PASS (488/488, 0 duplicated effects); live soak 8 min PARTIAL (954 independent calls 0 errors; Premiere UIA never recovered, its 2 tasks stayed interrupted). Integration trial branch `trial/reliability-plus-main-wip` and snapshot `snapshot/main-wip-2026-11-30` exist; main checkout untouched. Nothing pushed, merged or deployed. See `docs/RELIABILITY.md`.
- **0.2.0 integrated and deployed locally (2026-11-30, owner approval):** `integrate/stage-d-fixes` at `246fad2` now holds the reliability work, the earlier uncommitted work and the release tooling (tag `rollback/pre-phase6-integration` = previous HEAD; branch `snapshot/main-wip-2026-11-30` = previous HEAD plus its uncommitted work). Gate on this checkout: typecheck PASS, lint PASS, `npm test` 227/227, `npm --prefix ui run verify` 416/416. The daemon (task `NASAgentPro-Daemon`) runs the new build; `desktop_status` through the relay shows the two lanes and a read-only task through the relay returned `effect`/`operationId`. Release: `release\NAS-Agent-Pro-0.2.0-win-x64.zip` (unsigned, see `docs/RELEASE-0.2.0.md`). verify-local 22 PASS plus the expected `bonsai-local` FAIL; verify-chatgpt-readiness 35/35; verify-remote PARTIAL (16 PASS; `shell_run` is exposed because the owner's config sets `remote.interactive.shell`, and the run stopped writing `C:\verify-*.txt`, EPERM). Not deployed: the Cloudflare Worker. Not verified: a live ChatGPT session, a clean-machine install.
- **0.2.0 signed installer (2026-11-30):** `release\NAS-Agent-Pro-Setup-0.2.0.exe` (branded Arabic/English studio-style window, per-user install, signed with the owner's self-signed certificate `CN=Sufyan Nasser Ali`, thumbprint `EFF3F5D5...0DF23`, timestamped). Silent install/uninstall, installed daemon and `/background` PASS in an isolated folder; the installer falls back to `%LOCALAPPDATA%` when Windows refuses new folders in `Documents` (as on this PC). Other PCs show an untrusted-root warning until `NAS-CodeWorks-Signing.cer` is trusted (or the installer's trust option is used); SmartScreen reputation needs a public CA certificate or Azure Trusted Signing. Not verified: mouse click-through, clean-machine install, other PCs. Details: `docs/RELEASE-0.2.0.md`.

## Stage F: Final Operational Acceptance (2026-11-25, branch `integrate/stage-d-fixes`)

- **Closed gaps from Stage E:**
  - **Unified Emergency Stop:** Both `ledger.halted()` (`halt`) and `desktop-stop.json` (`desktop-stop` / `desktop_stop`) block all mutating interactive tools and active observation tools across `local` and `remote` origins and cancel active `run_command`, `TaskOrchestrator`, and `DesktopHost` execution, while preserving safe read-only inspection, cancel/close/stop recovery, and `submit_*` queue semantics (`test/emergency-stop.test.ts`).
  - **`fs_search` ReDoS guard:** Enforced `assertSafeRegex`, 4,000-char line cap, 5,000 ms deadline, and single-pass `globToRegex` (`<= 6` wildcards, `<= 3` `**`), keeping strict `tokens/`, `secrets/`, `.env` filtering intact (`test/fs-search-redos.test.ts`).
  - **Live Windows Desktop (`scripts/desktop-host.ps1` + `notepad.exe`):** **PASS** (unauthorized/denied app refusal, launch, `IsWindowVisible`, `restore`, live `Assert-NotStopped` on `window`/`launch`/`close_app`, clean `closeApp`).
  - **Live Electron UI in isolated RC1 env (port 4405 + `NAS_AGENT_UI_USER_DATA`):** **PASS (13/13)** (connected to RC1 daemon, live CLI `halt` verified over HTTP MCP, preload/IPC/senderOf/RTL/10 routes/navigation guard/zero errors; port 4395 untouched).
  - **Red Team review (Stage F):** **`APPROVE WITH MINOR NOTES`** (0 P0, 0 P1; non-blocking P2/P3 polish applied and verified).
- **Verification evidence:** typecheck **PASS**, lint **PASS** (0/0), build **PASS**, `npm test` **153/153 PASS**, relay typecheck **PASS**, relay E2E **16/16 PASS**, `ui run verify` **379/379 PASS**, `verify-remote` **26/26 PASS**, `verify-chatgpt-readiness` **35/35 PASS**.
- **NOT VERIFIED:** Production Cloudflare Worker `wrangler deploy`, live ChatGPT write/interactive/image calls from chatgpt.com against this build, live `figma.exe`/`photoshop.exe` desktop actions.
- **Next actionable steps (owner):** (1) authorize `wrangler deploy` in `relay/`, (2) authorize merging `integrate/stage-d-fixes` into `develop` (and pushing if remote configured) and restarting daemon on port 4395.

## Stage C/D/E integration & Red Team audit (2026-11-25, branch `integrate/stage-d-fixes` @ `2ddd1d0`)

- **Integrated state:** All 5 Stage C workstreams (`fix/ws1-security` `157989c`, `fix/ws3-mcp-relay` `90d5d6a`, `fix/ws2-desktop` `0374298`, `fix/ws4-qa` `46b4861`, `fix/ws5-ui` `ea18f3e` + RC1 packaging/readiness fixes `09db688`), RC1 state preservation (`4e447b5`), gate fixes (`a4c51dc`), and Stage E Red Team remediation (`2ddd1d0`) are merged onto `integrate/stage-d-fixes`. The Desktop UI (`ui/` + `docs/DESKTOP-UI.md`) and Skills Manager (`skills-daemon`, earlier merged at `ad438a7`) are now integrated alongside the backend on this branch.
- **Red Team review:** Independent audit completed with final verdict **`APPROVE WITH MINOR NOTES`** — **14/14 findings (P0–P3) closed** and covered by regression tests (`test/security-hardening.test.ts`, `test/desktop-hardening.test.ts`, `test/mcp-relay-lifecycle.test.ts`, `ui/src/components/ErrorNotice.tsx`, `ui/src/screens/BridgeMonitoring.tsx`).
- **Verification evidence (`integrate/stage-d-fixes` @ `2ddd1d0`):**
  - `npm run typecheck`: **PASS**
  - `npm run lint`: **PASS** (0 errors, 0 warnings)
  - `npm run build`: **PASS**
  - `npm test`: **PASS** (**147/147** across 22 suites; `bridge-monitor.test.js` 5/5 PASS)
  - `npm --prefix relay run typecheck`: **PASS**
  - `node relay/proposed/e2e-node.mjs`: **PASS** (16/16)
  - `npm --prefix ui run verify`: **PASS** (lint + typecheck + **379/379** vitest across 36 files + assets/web/electron build)
  - `node scripts/verify-remote.mjs data\config.json`: **PASS** (26/26; **79** remote tools, 0 leaks)
  - `node scripts/verify-chatgpt-readiness.mjs data\config.json`: **PASS** (35/35; MCP `2026-07-28` `server/discover`, `tools/list`, `tools/call` PASS)
  - `node scripts/verify-local.mjs data\config.json`: **15 PASS, 1 expected FAIL** (`bonsai-local` offline by design), **1 SKIP** (**94** local tools)
- **NOT VERIFIED on `2ddd1d0`:**
  - Live Cloudflare Worker deployment (`relay/src/index.ts` WebSocket/header-forwarding improvements require owner-authorized `wrangler deploy`).
  - Live PowerShell execution of `scripts/desktop-host.ps1` changes after `2ddd1d0`.
  - Live packaged Electron launch of `ui/electron/main.ts` IPC, `tray` lifecycle, and `NAS_AGENT_UI_USER_DATA` paths.
  - Live ChatGPT write, interactive, and image tool calls against the `2ddd1d0` build (earlier acceptance passed on `feature/universal-desktop-control`).
- **Remaining known limitations:**
  - `halt` stops queued `Ledger` jobs only; active interactive workbench sessions are not halted by `halt` (desktop tools have their separate `desktop-stop`).
  - `src/sessions.ts:204` (`fs_search`) regex matching remains unguarded (backlog outside Stage D/E scope); `assertSafeRegex` in `src/orchestrator.ts` conservatively rejects adjacent repeating quantifiers even on disjoint classes.
  - `relay/` changes are undeployed; `develop` is untouched (`a1b1629`); nothing has been pushed.
- **Next actionable steps (owner):**
  1. Review `integrate/stage-d-fixes` (`2ddd1d0` + this docs sync).
  2. Authorize `wrangler deploy` in `relay/` if you want the relay WebSocket cleanup and MCP `2026-07-28` header-forwarding improvements live.
  3. Run a live ChatGPT check (and optional live `scripts/desktop-host.ps1` / packaged UI launch check) against the updated build.
  4. Authorize merging `integrate/stage-d-fixes` into `develop` (and pushing if a Git remote is added).

## Current work: Universal Desktop Control (2026-11-25)

- **Branch:** `feature/universal-desktop-control`, cut from `develop` at `a1b1629`. Tag `rollback/pre-desktop-control` marks that state.
- **Design and phase plan:** `docs/DESKTOP-CONTROL.md`.
- **Phase 1 (Screen Vision, persistent desktop host):**
  - **Done:** see section 7 of that file.
  - **VERIFIED:** fitting, tiles and budgets; known colours checked live (12/12); every display; recovery of the host; relay workflow 41/41 with a fitted browser screenshot; relay regression 25/25; 57/57 tests.
  - **NOT VERIFIED:** seeing the picture inside the ChatGPT interface, because the Chrome extension refused page actions this session.
  - **FAILED, not caused by phase 1:**
    - `verify-interactive-local` 7/8: `^a` typed a literal "a".
    - `verify-local`: the typed-text read-back (plus the known `bonsai-local`).
    - Both are in the unchanged SendKeys input path, carried into phase 4.
- **Phase 2 (applications and windows, permitted applications only):**
  - **Done:** see section 8.
  - **VERIFIED:** `verify-windows` 16/16 on a real Notepad through the MCP tools (launch, exact placement, maximise and restore, minimise and focus, every display, a picture, polite close, refusals, audit); 61/61 tests; no regression (vision 12/12, relay 25/25, workflow 41/41).
  - The launch, window and close tools need `computerUse.manage`, which is off in the owner's config; turning it on is the owner's decision.
  - Other applications: NOT VERIFIED.
- **Phase 3 (permission model):**
  - **Done:** see section 9: tiers, denied applications blacked out of pictures, emergency stop (`desktop-stop` / `desktop-resume`, owner only), remote approvals with the CLI, audit, and no elevated host.
  - **VERIFIED:** `verify-guard` 16/16 live; 67/67 tests; no regression.
  - Approvals in the companion UI: PENDING.
- **Phases 4–6** were built in parallel agents and merged (sections 10–13).
  - **Phase 4 (UI Automation and input, SendInput):**
    - The Ctrl+A and Arabic input defects are fixed and verified live (`verify-input` 19/19, including Ctrl+A under an Arabic layout and Arabic text read back exactly).
    - `verify-interactive-local` is 8/8 on three of four runs.
  - **Phase 5 (integration registry, hub health):** `verify-integrations` 11/11. Every target application's route is NOT VERIFIED.
  - **Phase 6 (task orchestrator):** `verify-orchestrator` 10/10, covering a two-application plan with Arabic text, remote approvals, the stop, and recovery after a simulated restart.
- **Gates on the merged build:**
  - Typecheck, lint, build: PASS. Tests 93/93.
  - Live: vision 12/12, windows 16/16, guard 16/16, input 19/19, orchestrator 10/10, integrations 11/11, relay 25/25, workflow 41/41, local 22/23 (`bonsai-local` not started).
- **ChatGPT (ordinary conversation):**
  - The connector was used through the relay. It exposed a full-page screenshot timeout, now fixed (JPEG, plus a fallback to the visible part).
  - The repeat run from ChatGPT is NOT VERIFIED: the Chrome extension stopped answering, and the built-in browser is not signed in.
  - ChatGPT needs a connector "Refresh tools" to see `vision_view` and `desktop_status`.
- **Later on 2026-11-25 (sections 14–15):**
  - The legacy per-call driver is replaced by the persistent host (all live checks pass on the final build; tests 101/101).
  - Desktop control is enabled in the owner config on request.
  - Photoshop is VERIFIED on an isolated document.
  - Figma is partly verified: stopped by the guard while another session used the owner's file.
  - The ChatGPT acceptance run and the develop merge wait for browser access.
- **Skills Manager, daemon side (2026-11-25, agent branch `skills-daemon`, not merged):** seven `skills_*` tools on PC connections only, over a strict `skills` config section (absent = off; the tools say how to enable it). Tests 113/113. Live daemon NOT VERIFIED; the owner config has no `skills` section yet. Desktop UI screen on branch `ui-skills`.
- **Acceptance from an ordinary ChatGPT conversation (2026-11-25, DESKTOP-CONTROL section 16):** 7 of 7 after one fix: status, discovery, Arabic input read back exactly, pictures seen, a four-step task with a check and evidence, a long-page browser picture, the approval gate.
- **Cross-chat bridge completed (2026-11-25, docs/BRIDGE.md):**
  - Live read-only monitoring, session discovery and the connector route for ordinary conversations; five new tools (`bridge_sessions`, `bridge_watch`, `bridge_monitor`, `bridge_checkin`, `bridge_report`).
  - VERIFIED on real conversations: a running Claude Code session followed live; a real Claude hand-off with progress before the answer (`verify-bridge-monitor` 12/12); a real ordinary ChatGPT conversation using the connector route end to end.
  - NOT VERIFIED: a real claude.ai conversation on the connector route (the owner adds the relay as a custom connector in Claude); the web channel on the real sites (off; owner's sign-in and decision).
  - PENDING: the monitoring view in the Conversation Bridge screen (after the UI fixes land).
- **Owner decisions pending (earlier list, partly done):**
  - Enable `remote.interactive.computer`, with tiers and approvals, for desktop control from ChatGPT.
  - Enable `computerUse.manage` and `screenCapture` locally.
  - Approve tests on the target applications.
- **Daemon:** restarted on 2026-11-25 onto the final build (scheduled task, no reboot). `remote.interactive.computer` is still off.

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
- **OAuth storage fix, deployed** (`relay/src/oauth-store.ts`, edits in `relay/src/index.ts`; `docs/OAUTH-INVESTIGATION.md` sections 9 and 10): the OAuth library's clients, grants, codes and tokens now live in the Durable Object's SQLite storage instead of KV. Reviewed, run in the real Workers runtime locally, then deployed and verified live. No change to what clients see.
- **Remote exposure** behind `remote.interactive` (all off by default). The live config enables sessions, the three `npm-*` commands, Git, memory, browser and bridge for the remote root only; desktop control stays local. 54 tools are offered through the relay.

## Verification evidence (2026-11-24, final build, run before the merge)

- `npm run typecheck`, `npm run lint`, `npm run build`, `npm --prefix relay run typecheck`: PASS. Tests: **50 of 50 PASS** (48 at the start of this round; added: `search` and `fetch`, and the annotation check).
- **Live end-to-end workflow through the public relay** (`node scripts/verify-workflow.mjs data\config.json`): **55 of 55 PASS**. OAuth; a project built with a bug; test fails; search; edit; patch; verification; bad change rolled back; Git branch and commits; memory and `work_resume`; every refusal (outside the remote roots, stale hash, credential files, parent folder, `.git`, unlisted and unknown commands, `push`, loopback, `localhost`, `file:`, closed session); a hand-off to Claude answered through the bridge and the same Claude conversation resumed; **navigation**: an existing ChatGPT conversation registered by address (normalised, foreign address refused), found by project and by title, recorded messages read, queued extraction, `search` and `fetch`; **context transfer**: a brand-new Claude conversation answered from the last messages of another, with no copy and paste; the interactive browser with an image screenshot; own-grant revocation measured at 0 seconds.
- **ChatGPT readiness against the live relay** (`node scripts/verify-chatgpt-readiness.mjs data\config.json`): **29 of 29 PASS**: discovery documents and exact issuer match, `iss` in the authorization response, both ChatGPT redirect-URI shapes through the full flow (with and without a scope), PKCE and `resource`, refresh, foreign redirect refused, initialize at four protocol versions, 202 for the initialized notification, ping, unknown-method error, 54 tools with valid names and descriptions and no `$ref`, every tool annotated, `search`/`fetch` shape, `GET /mcp` 405.
- Live relay regression (`node scripts/verify-remote.mjs data\config.json`): **25 of 25 PASS**. Live local (`node scripts/verify-local.mjs data\config.json`): **22 PASS, 1 FAIL**: `bonsai-local` is not running (the optional model is started by hand; code, script and registration unchanged). Live desktop (`node scripts/verify-interactive-local.mjs data\config.json`): **8 of 8 PASS**.
- **OAuth fix, runtime test before deployment** (`relay/proposed/e2e-runtime.mjs`, patched Worker in workerd through `wrangler dev --local`): **11 of 11 PASS**; a token survived a full restart of the Worker; the unpatched Worker also passes 11 of 11 (equivalent behaviour).
- **Deployment verification on the live Worker `448f39d3…` (2026-11-24):** the daemon's tunnel reconnected by itself within 5 s. ChatGPT readiness **29 of 29 PASS**; remote regression **25 of 25 PASS**; complete workflow **55 of 55 PASS** (own-grant revocation in 0 s); local hub and path guard **22 PASS, 1 FAIL** (optional `bonsai-local` not running, unchanged); desktop tools **8 of 8 PASS**. Repository: typecheck, lint, build, relay typecheck PASS, **50 of 50 tests**, offline adapter test PASS.
- **What the deployment fixed, measured live:** right after creating 4 grants the count was exactly 4 (the old Worker listed 0 of 2 and 19 of 20); a global revoke removed exactly 4, listed 0 at once and refused all earlier tokens at once (on the old Worker the first revoke left 5 of 21 records). A token issued earlier worked, refreshed and revoked after 1.4 idle minutes, and a second one after **10.5 idle minutes** (access 200, refresh 200, revoked then 401). The KV namespace stayed at 84 keys (all dead `client:` entries) through dozens of new registrations, so OAuth records no longer go to KV.
- **Unchanged by the deployment (before and after snapshots):** the 54 tool names, their annotations and input schemas (hash), connection scope and task kinds, read and write roots, enabled commands (`npm-test`, `npm-typecheck`, `npm-lint`), both OAuth metadata documents; the private config is byte-identical to its backup taken just before.
- **Grants:** all leftover OAuth records were revoked on the owner's instruction (16, then 5 that the first listing did not show); every grant created by the verification runs was revoked afterwards; `remote-status` reports **0 grants** before ChatGPT is connected.
- **Permissions preserved:** read and write roots, `commands`, hub servers, models, engines and computer-use settings in the private config are identical to the backup taken before the interactive features were enabled; only `remote.interactive`, two `remote.allowedKinds`, `gitExecutable` and `bridge` were added then.

## Desktop UI and Mini & Pets (2026-11-25, branch `feature/desktop-ui`)

Stage 1 built and verified: `ui/` (Electron, React, TypeScript, GSAP), separate from the daemon, which was not changed. Design system, shell, navigation, live connection to the daemon's event feed and capabilities, Overview, Activity, Settings, Arabic RTL and English LTR, light, dark and system themes, the original NASai mascot (hash-checked copies, original animation sequences in GSAP). `ui`: **84 of 84 tests**, lint, typecheck and build PASS; `verify-app.mjs` against the live daemon **19 of 19 PASS**; root project 53 of 53 tests PASS. Stage 2 (2026-11-25) adds the Tasks (with cancel after confirmation), MCP servers and Memory screens on the existing local MCP API through eight fixed, validated requests: **115 of 115 tests**, live check **31 of 31 PASS** (a real task was cancelled from the window; notes and hub tools equal the daemon's). Memory shows PC-origin records only; what ChatGPT saved through the relay is not visible there. The **Mini & Pets companion** (floating transparent window with the original character, drag, docking, tray mode, compact commands including halt and resume, spoken status with the installed Windows voices) was built and verified on 2026-11-25: **160 of 160 tests**, live app check 32 of 32, live companion check **33 of 33** against the real daemon and desktop. **Voice input is not built** (needs the owner's speech-engine choice); this PC has no Arabic voice. (Since then every screen has been built: see the consistency pass below.) Light palette is derived and needs the owner's approval; the Arabic text needs a native read. Details: `docs/DESKTOP-UI.md`.

**Setup wizard and agent workspace (2026-11-25 night, branch `ui-wizard-workspace`, not merged):** a first-run and re-runnable setup wizard (daemon, local access, relay and ChatGPT approval, MCP servers, computer use, scheduled task and watchdog) that only reads and gives the owner copyable commands; and the Agent workspace with authorised interactive execution through the daemon's own session, file, command, verification, checkpoint, rollback and Git tools (owner decision). `ui`: lint, typecheck, **214 of 214 tests**, build PASS. **Not verified live** (Electron was not launched); the lead's `verify:app` run is the next step. Skills stays planned.
**Voice (branch `ui-voice`, 2026-11-26, not merged yet):** provider-independent speech output and input (`ui/shared/voice.ts`) with two on-device providers: the renderer's speechSynthesis (Windows voices) and a persistent Windows PowerShell 5.1 helper using System.Speech (`ui/electron/voice-helper.ps1`) for SAPI voices and push-to-talk recognition with a fixed command grammar. A spoken command is only put in the companion's command box; it runs when the owner presses Run. No new dependency, nothing sent or stored, the renderer never gets the microphone. This PC has **English only, both directions; no Arabic voice and no Arabic recognizer**, and the UI says so with the Windows setting to use. `npm run verify` in `ui/`: **205 of 205 tests**, PASS; real helper checked from Node (inventory, refusals, one English sentence). **Listening through the real microphone and the running app's layout are NOT VERIFIED** (the lead's live check).
**Skills Manager screen (2026-11-25, agent branch `ui-skills`, not merged):** the Skills page is built over the daemon's `skills_*` tools (daemon branch `skills-daemon`): list, detail, tool availability, categories, projects, SKILL.md editor with conflict handling, enable/disable, import. `npm run verify` PASS, 190 of 190 tests. Live check in Electron NOT VERIFIED; it needs both branches merged, a `skills` section in the owner config and a daemon restart.

**Desktop UI consistency pass (2026-11-25 early morning, branch `ui-integration`, not merged into `develop`):** all stage branches are merged here and the Red Team findings are fixed so the window reads as one product: one tone map, one confirmation, one empty state, one card header, container-query list/detail layout, the emergency stop always present (also while the daemon is unreachable), waiting desktop approvals visible on every screen and in the companion, one parser per daemon answer, Arabic value alignment, and the companion's changing commands needing `yes`. `ui` `npm run verify` PASS (**341 of 341 tests**); live: capture **0 findings over 108 views**, `verify-app` **32 of 32**, `verify-companion` **36 of 36**. Details and the request and action inventory: `docs/DESKTOP-UI.md`. Not verified: Skills Manager with a real `skills` config section, the emergency stop with the daemon really down (tests only), Arabic voice, screen reader, native Arabic reading. Next: the lead's review, then merge `ui-integration` into `develop`.

**An acceptance round was interrupted and is unfinished** (see `DEVELOPMENT_LOG.md`, 2026-11-25): adaptive screenshot compression and tiling, the OAuth refresh proof, the real reboot test, web-channel navigation on the real sites and repeated watchdog runs are still open. Committed from it: the remote image limit and the scheduled-task watchdog.

## ChatGPT connector: connected and calling tools (2026-11-24, night)

On the owner's instruction the connector was added in ChatGPT on the web (Chrome, signed in): custom MCP server **"NAS Agent Pro MCP"**, URL `https://nas-agent-relay.sufianaser.workers.dev/mcp`, OAuth, review status DEVELOPMENT. (The name "NAS Agent Pro" was taken by an older uploaded plugin of the same owner, left untouched.) The ChatGPT desktop app was not used (access to it was declined three times). Two real defects stood between the relay and ChatGPT; both are fixed.
- **1. Authorization page CSP (Worker change, deployed on the owner's "انشر", Worker version `7e1697f5-0403-4157-b4d4-ceb4e275cd25`).** The page served `form-action 'self'`, and Chromium applies it to the redirect after the POST, so the browser never returned to ChatGPT. The page now allows the validated redirect URI's origin only. Rollback tag `rollback/pre-authorize-form-action` (target version `bf53f76c…`). After the deploy ChatGPT reconnected and shows the account as connected.
- **2. Newer MCP protocol (daemon change, no Worker change).** After connecting, ChatGPT sends `server/discover` with `mcp-protocol-version: 2026-07-28`. The SDK (`@modelcontextprotocol/server` 2.4) requires `Mcp-Method` (and `Mcp-Name` for `tools/call`, `prompts/get`, `resources/read`, `tasks/*`) to mirror the body, and answered -32020 because the relay forwards only the body and the protocol version. "Refresh tools" therefore failed. `src/relay-client.ts` now rebuilds those two headers from the body it received (`standardMcpHeaders`), so they always agree; no tool declares `x-mcp-header`, so no `Mcp-Param-*` headers are needed. A small private log `data/relay-refused.log` (method, protocol header, start of the refusal; never arguments) records any request the daemon refuses.
- **Verified:** ChatGPT "Refresh tools" succeeded and, in a new ChatGPT conversation, `get_capabilities` was called through the connector and returned name `nas-agent`, version 0.3.0, connection `remote`, task kinds verify_file, copy_file, browser_task, agent_task, git_task, bridge_task (read-only, nothing changed). A scripted 2026-07-28 client through the live relay: `server/discover` 200, `tools/list` 54 tools, `tools/call get_capabilities` 200. After the daemon change: readiness **31 of 31 PASS**, remote regression **25 of 25 PASS**, workflow **55 of 55 PASS**, local hub and path guard 22 PASS and 1 FAIL (optional `bonsai-local`, unchanged); repository typecheck, lint, build and **52 of 52 tests** PASS.
- **Interactive session from ChatGPT, verified (2026-11-24):** session, file writes, `fs_edit`, `npm-test` (fail, fix, pass), checkpoints, Git init/branch/commit, deliberate bad change and rollback with SHA-256 match, memory note, and recall of that note from a new chat; all checked by me on disk and in `data/workbench.db`. Details and findings in `DEVELOPMENT_LOG.md`. One refusal occurred and was correct (Git outside a repository root). No confirmation prompts, no refused requests. The browser, Claude hand-off and image tools from ChatGPT remain untested. Demo workspace: `remote\chat-demo` (session left open).
- The readiness script only tested 2025 protocol versions, which is why it could not see defect 2. Not yet added to it (it needs a request shaped like ChatGPT's 2026-07-28 one; `standardMcpHeaders` is the unit that matters).
- **Another tool edited `relay/src/index.ts` and `relay/proposed/e2e-node.mjs` in this repository at the same time** (diagnostic logging in the authorization handler, uncommitted). The deployed Worker was built from the working tree, so it contains that change plus the CSP fix. I committed only my own hunks (the CSP patch applied to the index) and left their edits uncommitted.

## Known limits

- **Real ChatGPT conversation driving the tools: verified for sessions, files, commands, Git, checkpoints and memory** (see above). Not verified: the browser, Claude hand-off and image tools from ChatGPT, how many of the 54 tools this owner's plan allows (Pro plans may be limited to read and fetch), whether image results render, and how often ChatGPT asks for confirmation. The scripts behave like ChatGPT's client; they are not ChatGPT.
- **Remote commands are code execution.** With `npm-test` in `remote.interactive.commands`, a remote client that can write files can run project scripts as the Windows user. Not an OS sandbox. Owner decision, 2026-11-24: kept enabled for the remote workspace. To remove it set `remote.interactive.commands` to `[]` (`docs/INTERACTIVE-TOOLS.md`).
- **Bridge web channel against the real chatgpt.com and claude.ai: NOT VERIFIED.** No signed-in profile exists (the owner signs in with `bridge-login`), selectors are untested against the live sites, and automated use of the consumer UIs may conflict with the platforms' terms (`docs/BRIDGE.md`). `bridge.web.platforms` is empty in the live config. The Claude Code channel is verified live. A channel for the ChatGPT and Claude desktop apps is not built.
- **OAuth.** The earlier 1-in-7 failure is still unexplained; it never recurred (34 probe runs and every run since passed, before and after the deployment), so the deployment cannot be shown to have fixed it. What is shown is exact listing and revocation. Behaviour from another region and from ChatGPT's own backend is untested. `remote-revoke` still invalidates every grant, including a real ChatGPT grant, so `verify-remote.mjs` does not call it by default (use `--global-revoke`); per-grant revocation through the token endpoint works and is what the verification scripts use. Rollback: `npx wrangler rollback c8a167a6-6edf-4bcc-965a-0831ee7240e3 --name nas-agent-relay` (run in `relay`); a connected client would then have to connect once more.
- A file whose name looks like a credential (`tokens.json`, `secrets.md`, `password.ts`) cannot be used through any tool even if harmless.
- The interactive browser cannot reach `localhost` or private addresses and is not closed automatically when idle.
- Session journals keep previous file content under `data\sessions\<id>\blobs` and are not pruned automatically.
- The Python environment in `lab\cua-venv` was created at the old path; its launcher scripts may need recreating. It is unused.
- Restart of Windows: NOT VERIFIED (`scripts\verify-reboot.ps1`). Computer use only permits Notepad. UFO and Cua not run. Local model needs a manual start. Hub: one reconnect per call, no health checks. No Git remote.

## Roadmap

`docs/ROADMAP.md`: Track A status per step, then the open-source audit, the desktop UI and Mini & Pets (documented, not implemented).

## Next step

Owner, in this order: (1) try a real task from ChatGPT with "NAS Agent Pro MCP" (`docs/CHATGPT-CONNECTOR.md`), starting read-only and then a small interactive session, and tell me what it asks for or refuses; (2) if the web channel is wanted, `npm run cli -- bridge-login chatgpt` (and `claude`), enable it in the config and verify against the real sites; (3) reboot check. Development: add a 2026-07-28 request to `verify-chatgpt-readiness.mjs`; a ChatGPT-driven chained task across hub, browser and computer use; idle close for the browser; session journal pruning; per-grant revocation if the owner wants it.

## Release candidate RC1 and handoff (2026-11-25)

- **Package:** `release\NAS-Agent-Pro-RC1\` (not committed; see its `README.md` for install and launch). Contents: compiled daemon, built desktop window, the application icon, the launch scripts, a config template without secrets, and the shortcut `NAS Agent Pro.lnk`.
- **Status: RELEASE CANDIDATE.** Not a final release, because the final red-team review has not been run and the Claude side of the connector is only partly checked.
- **Commits:** daemon `29dad18` (bridge monitoring, connector route, docs) and `f28cad6` (screenshot order); UI `37c042a` on `ui-integration` (Bridge monitoring view, application icon).
- **Icon:** the owner's image rendered at 16, 32, 48 and 256 px with proportions kept, packed as `ui\build\nas-agent-pro.ico`. Used for the main window (taskbar). The tray, in-app and companion icons are unchanged. The `.exe` icon is not applied: there is no packaged executable.
- **Remote record:** the development conversation is registered through the connector as `d3427c19-f65e-4fc4-a92b-dc08c3530e84` (remote origin), so ChatGPT can read it. The earlier local record `d042b00d-...` is local-origin and stays invisible to ChatGPT by design.
- **Open for the final release:** the final red-team review (PENDING); the Claude side of the connector, two-way (PARTIAL); Figma typing and the ChatGPT-side emergency stop and approved launch (NOT VERIFIED); the Skills Manager with a real config (NOT VERIFIED); the emergency stop with the daemon down (NOT VERIFIED); a native Arabic reading (NOT VERIFIED); voice input (NOT VERIFIED).
- **Not done:** nothing pushed; `develop` untouched; the UI branch is not merged into the daemon's feature branch.
- **Next:** run the red-team review on the final UI, complete the Claude-side check, decide whether the remaining NOT VERIFIED items block the final release, then merge into `develop` and push only on the owner's instruction.

## RC1 main window visibility (2026-11-25) — NOT RESOLVED

- Change (UI, `ui-integration` worktree, `electron/main.ts`): the main window is revealed by the first of `ready-to-show`, `did-finish-load` or `did-fail-load`, not by `ready-to-show` alone. Build PASS; `dist-electron/electron/main.js` copied to RC1.
- One launch check via `start-ui.cmd`: only the companion window had a top-level window. The main window did not appear. So the change did not fix the symptom, and the root cause is not confirmed.
- Also observed: port 4405 was not listening when checked, and `ui-settings.json` (shared userData `nas-agent-ui`) has `"tray": true`.
- Next: inspect the renderer load (file:// module script loading, CSP) and the window state with one more check the owner approves. Not pushed.

### Correction (2026-11-25, second check): RC1 main window IS visible

- Read-only window enumeration of the RC1 launch: the main window is visible, 1280x800, on screen, titled "الإعداد · NAS Agent Pro" (setup page, because the RC1 daemon on 4405 is not running). The earlier "not visible" reading came from `Get-Process … MainWindowHandle`, which lists only one window per process, so the companion masked it. The earlier "NOT RESOLVED" entry above is withdrawn.
- The reveal change (commit 3d48960, local only) is kept as a robustness fix; its effect on the original symptom is not separately proven.
- Still open: the RC1 daemon on 4405 is not running (start `start-daemon.cmd` to leave the setup page). Not pushed.

## RC1 startup (2026-11-25, third request)

- `release\NAS-Agent-Pro-RC1\start-ui.cmd` now starts the RC1 daemon (port 4405) in a minimized window if it is not listening, then opens the window. The shortcut's target is unchanged.
- The RC1 daemon is listening on 4405 (direct run, PID 72144). The owner daemon on 4395 (PID 36240) was not touched.
- The main window is visible but shows the first-run Setup wizard. The wizard opens because `ui-settings.json` (shared userData `nas-agent-ui`, also used by the owner's build) has no `setup.completedAt`. It is not yet confirmed that the operational screen appears: finishing the wizard is the owner's step.
- Duplicate instances: the single-instance lock and the second-instance handler focus the existing window. Not tested live (no extra launches).
- Not pushed.

## RC1 packaging and runtime fixes (2026-11-25, fourth request)

- Daemon CLI path: the UI (`electron/daemon-cli.ts`, `daemonCliOf`) now uses `daemon\dist\src\cli.js` in the packaged layout and `dist\src\cli.js` in the checkout. It is used by the owner control spec (halt, resume, desktop stop/resume/approve/deny), the setup probe, and the control command. Before, every one of them pointed at `RC1\dist\src\cli.js`, which does not exist.
- `desktop_status` was missing because the RC1 config had no `computerUse` section. RC1 `data\config.json` now has `computerUse: { enabled: true, allowedApps: ["notepad.exe"], apps: {"notepad.exe": "observe"} }`. Previous config saved as `data\config.before-desktop.json`. The owner config is untouched.
- Readiness: when the daemon answers but reports `not found` for the desktop status, the Computer control screen shows a readiness notice (`computer.notReady`, en and ar) instead of the raw error. The emergency stop card stays.
- Verified: the RC1 local MCP endpoint lists `desktop_status` and the other desktop tools; `desktop-stop` and `desktop-resume` through the CLI work (stop recorded and then cleared). The owner daemon on 4395 (PID 36240) was not touched.
- Not verified: the Computer control screen rendering (not captured); the Setup wizard state. Not pushed.

## RC1 bridge and feature readiness (2026-11-25, fifth request)

- Bridge screens showed `Tool bridge_status not found` because the RC1 config had no `bridge` section, and the daemon registers bridge tools only when `bridge.enabled` is true. RC1 `data\config.json` now has `bridge: { enabled: true, claudeCode: true }` (web channel off, no platforms). Previous config saved as `data\config.before-bridge.json`.
- Readiness is now one shared component (`src/components/ErrorNotice.tsx`): a daemon `not found` error shows a readiness note (`common.notSetUp`, en and ar) on the Bridge and Computer screens, not a raw error. The Computer-only key was removed.
- Verified: bridge tools (13) listed on the RC1 MCP endpoint; the owner daemon on 4395 untouched.
- Not verified: rendering of the Bridge screen; web channel (off by design). Not pushed.

## RC1 runtime configuration (2026-11-25, sixth request)

- Config mirrors the owner's authorized local features, with RC1 paths and ports: `computerUse` (notepad/figma/photoshop, screen capture and manage on, the owner's desktop tiers), `gitExecutable` (`C:\Program Files\Git\cmd\git.exe`), `commands` (the owner's three npm commands), `bridge` (`enabled`, `claudeCode`, read-only; no web platforms), and the `playwright` MCP server (browser tools with the owner's ten allowed tools and environment allowlist). RC1 uses guard proxy 4406; the owner uses 4396. Previous config saved as `data\config.before-complete.json`.
- Deliberately not copied: the relay section (`remote`, which would let ChatGPT reach RC1 through the owner's relay identity), the owner's `dc` MCP server, and engines (opencode is frozen).
- Missing registrations were checked against the UI: `bridge_task`, `browser_task`, `computer_task` and `git_task` are job kinds, not tool names. The tools behind them (`submit_*`) are now registered, including `submit_git_task`, which had been missing because `gitExecutable` was not set.
- Daemon CLI path: `daemonCliOf` covers the owner control spec, the setup probe and the control command.
- Verified on the RC1 endpoint (4405): 94 tools, the browser tools, `submit_git_task`, the hub's playwright server reachable with 10 permitted tools; `desktop-status` answers. The owner daemon (4395, PID 36240) untouched.
- Open: the intermittent startup. Not reproduced in a controlled race test; that test (force-closing the running app and relaunching at once) was denied by the environment and not retried. A launch with no app running starts and shows the Bridge screen.
- Not pushed.

## RC1 final state (2026-11-25) — testing and development stopped

- Intermittent startup issue: NOT REPRODUCED. One controlled close-and-relaunch of the RC1 app (stop main process, relaunch at once) stayed up on the Overview screen. Earlier failures were not reproduced after the configuration was completed; cause not identified.
- RC1 is installed in `release\NAS-Agent-Pro-RC1\` with its own config (`data\config.json`; earlier versions kept as `config.before-*.json`), daemon on 4405, guard proxy on 4406. The application was left running.
- Owner daemon on 4395 untouched.
- Verified in earlier steps: 94 tools on the RC1 endpoint, desktop status answers, emergency stop and resume through the CLI, playwright hub server with 10 permitted tools.
- Not verified: rendering of each screen after the final changes; the relay (ChatGPT) path is intentionally not configured for RC1.
- No further changes or tests. Nothing pushed.

- 2026-11-26: Tasks screen now opens on an execution log of every connection's runs and file changes (local-only tools `activity_*`), with waiting approvals and open sessions. Tests 168/168 and UI 392/392. Visual check of the screen pending; not committed.


## 2026-11-26 (night) — approvals and continuity

- Done: an approval no longer ends a conversation: held `shell_run`, `approval_wait`, continuity rule in the relay-client instructions (169/169, live held approval PASS).
- Remaining: refresh the ChatGPT connector tools and confirm the behaviour there; the same hold for the desktop tools; signed-in Chrome for external links, Opera for news and search, yt-dlp downloads (owner request, design decision open).

- Done (2026-11-26 night): `media_fetch` tool (pictures, media files, videos through yt-dlp, ffprobe, sha256, manifest; 171/171; live direct and YouTube PASS).
- Remaining: confirm `media_fetch` from ChatGPT after a tools refresh; sign-in sources (Vimeo) wait for the browser profile decision.
