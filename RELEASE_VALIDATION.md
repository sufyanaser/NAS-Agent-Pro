# NAS Agent Pro v0.4.7 — Release Validation | 2026-12-17

- Branch: `develop`.
- Code gates: PASS (`npm run typecheck`, `npm run lint`, `npm test` 353/353, `npm --prefix ui run verify` 575/575 + build, `check-version-sync.mjs --require-build-info`).
- Live Windows 11 acceptance (11/11): PASS — `Correct Executable Detection` (`Adobe Creative Cloud` -> `creative cloud.exe`, `Adobe Photoshop` -> `photoshop.exe`, `Brave` -> `brave.exe`, `Google Chrome` -> `chrome.exe`, `Visual Studio Code` -> `code.exe`), `No Secondary Approval Required`, `None -> View`, `None -> Interact`, `View -> Interact`, `Interact -> View`, `Interact -> None`, `Live Permission Reload`, `MCP Capabilities Synchronization`, `Immediate Access Revocation`, and `Persistence After Restart`.

# NAS Agent Pro v0.4.6 — Release Validation | 2026-12-17

- Branch: `develop` (fast-forwarded from v0.4.5 `509b628`).
- Code gates: PASS (`npm run typecheck`, `npm run lint`, `npm test` 351/351, `npm --prefix ui run verify` 575/575 + build, `npm --prefix relay run typecheck`, `relay/test/run-e2e.mjs` 5/5 suites 134/134, `secret-scan.mjs` clean, `content-gate.mjs --self-test` 14/14, `npm audit --omit=dev` 0 across root/ui/relay, `check-version-sync.mjs --require-build-info`).
- Live Windows 11 acceptance (12/12): PASS — remote `get_capabilities` (`interactive.computer=true`, `computerUse=["brave.exe","notepad.exe"]`, `desktopTiers`, `interactive.features=["browser","computer"]`, `taskKinds` includes `browser_task`), Notepad discovery/tree/capture/interact, built-in Playwright MCP `browser_open`/`browser_snapshot`/`browser_close`, `submit_browser_task` execution, read-only Meta Business Suite inspection in approved Brave browser, observe-only tier refusal, unapproved `chrome.exe` exclusion, Emergency Stop + resume, app revocation + `desktopRestartRequired=true`, and daemon restart policy persistence.

# NAS Agent Pro 0.4.4 candidate | 2026-12-14

C1 develop integration pending commit. C2 PASS. C3 fresh install pending. C4 PASS audits and scan. C5 PASS locally. C6-C13 NOT VERIFIED on this candidate. C14 in progress. Do not reuse earlier release evidence for this build.

# NAS Agent Pro 0.4.2 — 2026-12-12 release branch

- C1 release/0.4.2 cut from local develop 6656059. Only the test branch was pushed.
- C2–C5 PASS on 6656059. C6 FAIL on 6656059 and 554d7c3 (Windows shell tests, plus a same-timestamp identity replacement on 554d7c3).
- C7–C9 PASS locally for **6656059 only**. Four Authenticode signatures with timestamps, stable channel, no embedded credentials, staged commit and all three checksums verified. Setup SHA-256 dd913072c61c7996532067da6c25281d1989c86d2f3a6e4ba5d721403dbb5c78. Ed25519 manifest in isolated candidate folder, previous local channel restored. Rebuild and re-sign any other SHA.
- C10–C13 BLOCKED in guest. Windows Sandbox disabled by host settings, left unchanged by owner request. Local evidence only: 22 packaged engine checks, previous updater offer via HTTPS, fixture approval continuity, rejection of three tampered inputs. No installed upgrade, uninstall, native approval or live relay result. Sandbox kit for 6656059 only.
- C14 partial. No production actions. Publication blocked.

# NAS Agent Pro 0.4.2 — 2026-12-12 candidate on develop

C1 PARTIAL develop only. C2–C5 PASS locally (engine 327, UI 562, relay 134, portal 47). C6 BLOCKED pending authorized push after staging. C7–C9 NOT VERIFIED at source commit. C10–C13 BLOCKED pending a clean Windows guest. C14 recorded to date. Live control test deferred because it halts the queue. No publication.

# NAS Agent Pro 0.4.0 — Release Validation

Run on 2026-12-08 on the build PC (Windows 11 Pro, Node v24.22.3), by a Claude Code session, on branch `release/0.4.0-public-edition`. Nothing was pushed, published or deployed.

Status words: **PASS** (run, with the result shown), **FAIL**, **NOT VERIFIED** (not run, or cannot be run here), **BLOCKED** (needs a publisher action first). A test that was not run is never counted as passed.

## Verdict

**0.4.0 is built, signed and verified as far as one PC allows. It is not Public Ready.** The final gate (section 4) has items that are NOT VERIFIED, BLOCKED or an expected FAIL: no clean PC, no second Windows user, no two real accounts, and the relay changes are not deployed, so an installed 0.4.0 copy cannot enroll on the live relay yet.

## 1. The artifact

| Item | Value |
|---|---|
| Installer | `release\NAS-Agent-Pro-Setup-0.4.0.exe` |
| Size | 210.0 MB (220,249,568 bytes) |
| SHA-256 | `2829ddb3a5b0ca851a80c2d2e65e7f604bc1f9fd346f60a4d5e42e7442888fcc` (also in `NAS-Agent-Pro-Setup-0.4.0.exe.sha256`) |
| Built from | commit `4242930`, clean tree, channel `stable` |
| Portable folder and zip | `release\NAS-Agent-Pro-0.4.0\`, `release\NAS-Agent-Pro-0.4.0-win-x64.zip` |
| Update set for the Stable channel | `release\channel-stable\`: `update-stable.json`, `update-stable.json.sig`, the installer. Not uploaded |
| Signing | Authenticode, signer `CN=Sufyan Nasser Ali, O=NAS CodeWorks, C=IQ`, thumbprint `EFF3F5D5A663684C329A5355679DE66E12C0DF23`, DigiCert timestamp, on `Setup.exe`, `Uninstall.exe`, `NAS Agent Pro.exe`, `NAS Agent Pro UI.exe`. Status `Valid` on the build PC, where the certificate is trusted. The certificate is self-signed: other PCs show an untrusted publisher until they choose to trust it |
| Update manifest | Signed with update key `772a2216dedcd1ea` (Ed25519) |

`release\` is ignored by Git. The files are in the worktree `G:\PROJECTS\NAS Agent Pro\.claude\worktrees\daemon-unification\release\`.

Superseded, do not distribute: `release\_superseded-0.4.0-902c0a1\` (the first 0.4.0 build, sha256 `9ceaeb03...f616`; its package carried the publisher's internal documents) and everything in `release\_older-builds-with-shared-key\` (0.3.x installers, each with an enrollment key inside).

## 2. Checks that were run

### 2.1 Code gates, at `4242930`

| Gate | Result |
|---|---|
| Secret scan, tracked files and all Git history (`scripts/secret-scan.mjs`) | PASS, clean; self-test 15/15 |
| Dependency audit, production dependencies (`npm audit --omit=dev`) | PASS, 0 findings in root, `ui`, `relay` (run at `902c0a1`; lockfiles unchanged since) |
| Package content gate self-test | PASS, 14/14 |
| Engine lint, typecheck | PASS |
| Engine tests (`npm test`) | PASS, 315/315 |
| Relay typecheck | PASS |
| Relay tests in local workerd (`node test/run-e2e.mjs`) | PASS, five suites: unit 18, legacy path 50, key pairs 53, capacity 8, closed enrollment 3 (run at `902c0a1`; `relay/` unchanged since) |
| Window lint, typecheck | PASS |
| Window tests (vitest) | PASS, 543/543 |
| Window production build | PASS |

### 2.2 Build

| Check | Result |
|---|---|
| Build gate: engine, renderer and Electron main built from the clean HEAD | PASS |
| Content gate on the engine folder: no credential file, enrollment key, private key or build-PC path | PASS |
| Package gate: `app.asar` and the engine match HEAD; no developer data in either | PASS |
| Four binaries signed and timestamped; `VERSION.json` says `signed: true`, `channel: stable`, commit `4242930`, clean tree | PASS |
| `.sha256` file matches the installer | PASS |
| The installer holds neither of the two enrollment keys that exist on this PC, and no `EnrollKey` field at all | PASS (byte search of the whole file, UTF-16 and UTF-8) |
| Build report says `embeddedCredentials: none` | PASS |

### 2.3 The packaged engine in a throwaway profile (`node scripts/verify-release.mjs`), 22/22 PASS

The staged release's own `runtime\node.exe` and `cli.js` were run with a PATH holding only Windows' folders, with settings like the installer's, state in a temporary folder and the per-user instance record redirected there. The "relay" was a local port that counts connections. Nothing was installed.

| Check | Result |
|---|---|
| The engine ships compiled, with its runtime, and no source tree | PASS |
| The package holds no settings, identity or key file | PASS |
| Shipped scripts and documents are exactly the allow-listed ones (4 scripts; `INTERACTIVE-TOOLS.md`, `PERMISSIONS.md`, `PUBLIC_INSTALLATION_GUIDE.md`) | PASS |
| No shipped document mentions the publisher's secrets, deployments or open statuses | PASS |
| The engine starts on the bundled runtime with no Node.js on PATH | PASS |
| It reports version 0.4.0 and the build's commit on `/health` | PASS |
| The first start makes the device identity by itself | PASS |
| The key is wrapped by Windows DPAPI for the user; the id comes from the public key | PASS (real DPAPI) |
| No legacy token or id file is made | PASS |
| With the link off, the engine does not contact the relay | PASS (0 connections in 6 s) |
| `remote-identity` reads local facts | PASS |
| `remote-status` is refused locally while unlinked | PASS |
| Developer Mode is off | PASS |
| None of the commands run while unlinked contacted the relay | PASS |
| After `remote-link on`, and only then, the engine contacts the relay | PASS |
| After `remote-link off`, contact stops with no restart | PASS (no new connection in 26 s, longer than the retry) |
| `update-check` finds the package's own `VERSION.json` and reaches for the channel address | PASS (it stops at the network, as expected with no release published) |
| After a restart the identity is the same and the file was not rewritten | PASS |

### 2.4 The installer file and the update set, 12/12 PASS

Checked with the verifier that ships inside the package.

| Check | Result |
|---|---|
| The packaged verifier accepts the signed Stable manifest with its pinned key; the manifest's checksum is the installer's | PASS |
| A 0.3.3 Stable copy would be offered 0.4.0; a 0.4.0 copy is told it is current | PASS |
| A developer copy is not offered the Stable release | PASS |
| One changed byte in the manifest is refused | PASS |
| A manifest without a signature is refused | PASS |
| The installer in the update set carries the pinned publisher signature | PASS |
| An installer with one changed byte is refused (`HashMismatch`) | PASS |
| (plus the five file checks listed in 2.2) | PASS |

### 2.5 The real window (`node ui/scripts/verify-connect.mjs`), 19/19 PASS

The Electron app (development build of the same sources) was run against a throwaway engine. Screenshots: `ui\.verify\20` to `25`.

| Check | Result |
|---|---|
| The "This PC" card shows the engine running, the identity the engine made (first 8 characters only), the key protection and the link off | PASS |
| While unlinked there is no connector link and no approval form | PASS |
| The window does not contact the relay while unlinked | PASS |
| "Link this PC" is reachable by keyboard and shows a visible focus | PASS |
| No horizontal scrolling at 1280 px and at the minimum size (1040 px) | PASS |
| Arabic: right-to-left, Arabic strings, the identity stays left-to-right | PASS |
| Linked: the card says so; the connector link and the approval step appear; an unreachable relay is reported in words | PASS |
| A real click on "Unlink this PC" switches the link off through the engine | PASS |
| "Open Permissions" opens the Permissions screen | PASS |
| No console or page errors | PASS |
| The native "Link this PC" confirmation | NOT VERIFIED on screen: a script cannot answer a native dialog. Its logic is covered by `ui/test/main/remote-link.test.ts` |

## 3. The brief's validation list (section 14)

| Case | Status | Evidence or reason |
|---|---|---|
| Clean Windows PC | NOT VERIFIED | No clean PC or VM was available |
| Separate Windows user | **FAIL (expected), not run** | By code reading: the scheduled task has one machine-wide name and the engine one fixed port (4405). A second user on the same PC is expected to fail to register the task, or to bind the port while the first user's engine runs. On separate PCs this does not apply |
| Install with no Node.js | NOT VERIFIED as an install. The packaged engine ran with no Node.js on PATH (2.3) | The installer itself was not run |
| Install with no developer files | NOT VERIFIED as an install. The package was shown to hold none (2.2, 2.3) | The installer itself was not run |
| Successful first start | PASS for the packaged engine (2.3) and for the window against a throwaway engine (2.5); NOT VERIFIED for an installed copy | |
| Independent identity and keys made locally | PASS | 2.3 and unit tests (two installs never share an id or a key) |
| Identity survives a restart | PASS | 2.3 |
| Identity survives an update | NOT VERIFIED | No update was installed. The installer does not touch the state folder (code reading) |
| Two devices with two accounts | NOT VERIFIED on a deployed relay. PASS for the protocol in workerd with two and more devices | Relay not deployed |
| No access across users | PASS in workerd: a grant approved on A reaches only A; A cannot sign as B, read B, or rotate B's key | Not on a deployed relay |
| Invalid credentials refused | PASS in workerd: wrong signature, unenrolled key, bearer token for a key device, stale time, changed body, other path | |
| Enrollment tokens cannot be reused | PASS in workerd: a challenge is good for one answer, whatever the outcome; a signed request cannot be replayed | |
| Unregister a device | PASS in workerd: by the device and by the operator | |
| Register again | PASS in workerd: after unregister; after an eviction; after an operator unban. A banned key is refused | |
| Unauthorized operations refused | PASS: engine tests (path guard, policy, approvals, emergency stop), relay tests (operator endpoints without the token, alias, another device) | |
| Unsigned updates refused | PASS: unit tests and 2.4 | No update was installed |
| Recovery after the engine crashes | NOT VERIFIED | The scheduled task (5-minute trigger) was not exercised; on the build PC the task is disabled at the owner's request |
| Uninstall | NOT VERIFIED | The 0.4.0 installer and uninstaller were not run |
| Fresh install, upgrade install, repair | NOT VERIFIED | Same reason |
| Windows startup | NOT VERIFIED | Same reason |

Why the installer was not run: on this PC it replaces the installed 0.3.3 copy and re-enables the engine's scheduled task. The owner asked for the engine (2NAS) to be stopped, so running it is the owner's decision.

## 4. Final release gate (section 17)

| Requirement | Status | Note |
|---|---|---|
| All developer credentials removed | PASS for 0.4.0. The leaked key is closed on the relay (section 9). **BLOCKED**: the `v0.3.0` asset | The 0.4.0 installer, package and repository hold none. The legacy enrollment key no longer works on the live relay. It is still inside the published `v0.3.0` installer; removing that asset is the publisher's call |
| Installation is independent | NOT VERIFIED | Package and engine shown independent (2.2, 2.3); no install on a clean PC |
| Keys are independent | PASS | Per-PC key pair, DPAPI, never shipped; update and signing keys stay on the signing PC |
| Users and devices are isolated | PASS in workerd; NOT VERIFIED on a deployed relay | |
| Security tests pass | PASS for everything listed in section 2 | |
| Independent Windows tests pass | NOT VERIFIED; one expected FAIL | No second PC. Two users on one PC are expected to fail (section 3) |
| The update system is secured | PASS for the mechanism; NOT VERIFIED for a real update | No release exists on any channel |
| Digital signature verified | PASS on the build PC | Self-signed: untrusted elsewhere until the user trusts the publisher |
| lint, typecheck, build, tests pass | PASS locally; CI NOT VERIFIED | The workflows have not run on GitHub |

## 5. What blocks "Public Ready", in order

1. Publisher: delete `ENROLL_KEY_SHA256` on the live relay; remove the `v0.3.0` installer asset.
2. Publisher: approve and deploy the relay changes (`RELEASE_CHECKLIST.md`, part B; `RELAY_OPERATIONS.md`).
3. Install 0.4.0 on a clean PC or VM: checklist C10 to C13.
4. Two PCs with two accounts against the deployed relay: checklist B5, B6.
5. Run CI once on GitHub (needs a push, which needs the publisher's approval).
6. Back up the update key and the code-signing key.
7. Decide whether two Windows users on one PC must be supported; if so, make the task name and the port per user.

## 6. Known limits of this version

See `SECURITY_ARCHITECTURE.md`, section 8. In short: a self-signed publisher certificate; DPAPI through Windows PowerShell; one relay on one account; one Windows user per PC; no automatic update check; uninstall does not unregister; token devices from earlier versions are not migrated.

## 7. Added after the last review (same day)

### 7.1 The first screen of a new install (`node ui/scripts/verify-connect.mjs --first-run`), 5/5 PASS

A fresh window profile against a throwaway engine. Screenshots `ui\.verify\26` and `27`.

| Check | Result |
|---|---|
| With the identity made, the first run opens the Connect screen with the "This PC" card | PASS |
| That screen shows no developer command | PASS |
| The window does not contact the relay on its first run | PASS |
| The setup wizard's first step on a healthy install shows no developer command and contacts no relay | PASS |

### 7.2 The setup wizard's relay step: FAIL (by code reading)

`ui/src/setup/steps.ts`: for an install that is not linked, the wizard's step "Relay and ChatGPT" reports "needs attention" and offers the fix `node "<path>\cli.js" remote-status --config "<path>"`. A new user has no `node` on PATH, and the right action is **Link this PC** on the Connect screen. The same file offers `npm run build` when the command line is missing. The wizard is not the first screen once the identity exists, and it is reachable from Settings. Not fixed in this build (it needs a new build): the step should read the link state and point to the Connect screen.

### 7.3 Relay authorization page

The page a user sees in the browser printed a developer command (`npm run cli -- remote-approve …`, "inside the project folder"). Removed in `relay/src/index.ts`; the five relay suites pass again (18, 50, 53, 8, 3). Not deployed. The page is in Arabic only: a limit for users who do not read Arabic.

### 7.4 The real window, rerun on the current build

`node ui/scripts/verify-connect.mjs`: 19/19 PASS again after the last text change; screenshots 20 to 25 show the current build.

### 7.5 Wording to correct in the next build (shipped in this one)

`PUBLIC_INSTALLATION_GUIDE.md` says the installer's "Trust the NAS CodeWorks publisher" option removes the SmartScreen warning for later versions. That was not verified.

### 7.6 Not done

Brief section 09 asks for a review of the current official ChatGPT and Claude connector documentation before settling the authentication mechanism. No documentation was consulted in this session; the existing OAuth flow of the relay was kept as it was.

## 8. Upgrade install on the build PC (run with the owner's approval, 2026-12-08)

The signed 0.4.0 installer (sha256 `2829ddb3...8fcc`, `Valid` signature) was run silently over the installed 0.3.3 copy: `Setup.exe /S "/D=%LOCALAPPDATA%\Programs\NAS Agent Pro"`. The engine was stopped and its task disabled before the run. This PC is not a clean PC: it has the developer's tools, and its install carries a device token from 0.3.x.

| Check | Result |
|---|---|
| The installer finished and logged `install done` | PASS, 5 seconds |
| `VERSION.json` now says 0.4.0, channel `stable`, commit `4242930`, `signed: true` | PASS |
| The settings file is byte-for-byte the same (SHA-256 before and after) | PASS |
| The state folder's identity and permission files are the same (SHA-256 of `remote-device.id`, `remote-device.token`, `permissions.json`) | PASS |
| No new key-pair identity was made for an install that already has a device token | PASS (no `device-identity.json`; `remote-identity` reports `legacy`) |
| The scheduled task was registered again and enabled: launcher `/background`, at logon and every 5 minutes, least privilege | PASS |
| Uninstall entry in Windows: 0.4.0, NAS CodeWorks | PASS |
| Installed launcher, window and uninstaller carry the publisher's valid signature | PASS |
| Installed package: three user documents, four scripts | PASS |
| No rollback folder left behind | PASS |
| The engine started from the installed copy and answers `/health` with 0.4.0 and commit `4242930`; Developer Mode off | PASS |
| The window started | PASS (process running; not looked at) |
| `remote-status`: connected to the live relay, 3 grants kept | PASS |
| A live Claude connector reached the upgraded engine through the live relay (`get_capabilities` answered `version 0.4.0`, `connection remote`) | PASS |
| `update-check` on the installed copy found its own `VERSION.json` and asked the Stable channel on GitHub | PASS (`No release is published on the stable channel`, as expected) |
| Simulated crash: the engine process was ended; `Start-ScheduledTask` brought it back | PASS, 1.8 seconds, new process, no console window |
| Starting the task again while the engine runs leaves one engine | PASS |
| After the recovery the relay link is back | PASS |

What this changes in sections 3 and 4:

| Case | Was | Now |
|---|---|---|
| Upgrade install | NOT VERIFIED | PASS on the build PC (0.3.3 to 0.4.0) |
| Settings, permissions and the existing credential kept by an upgrade | NOT VERIFIED | PASS |
| Recovery after the engine crashes | NOT VERIFIED | PASS through the task when started by hand; the 5-minute trigger firing by itself was not waited for |
| Remote link of an install made by an earlier version | PASS in workerd only | PASS against the live relay |

Still NOT VERIFIED: a fresh install (a PC with no earlier copy), a clean PC without developer tools, the uninstaller, start at Windows logon, a key-pair install against a deployed relay, a real update from a published release.

Also learned: the engine logged `relay: device registered` at the upgrade. The live relay therefore still accepts the enrollment key that this install's settings hold, which is the key found in the published `v0.3.0` installer. The leaked key is confirmed to be the live one.

## 9. The leaked enrollment key closed on the live relay (owner approved, 2026-12-08)

`npx wrangler secret delete ENROLL_KEY_SHA256 --name nas-agent-relay`. No code was deployed; a secret change makes a new Worker version by itself.

| Check | Before | After |
|---|---|---|
| Secrets on the Worker (names) | `DEVICE_TOKEN_SHA256`, `ENROLL_KEY_SHA256` | `DEVICE_TOKEN_SHA256` |
| Live version | `8b877f52-2abb-4790-a525-1b0d13955500` | `1d29445f-8f62-403a-af68-534ab5372b47` (source: Secret Change) |
| `POST /device/register` with an empty body | 401 | 403 `enrollment is not enabled on this relay` |
| `POST /device/register` with the leaked key and a throwaway device id | accepted earlier the same day (the engine logged `device registered`) | 403; nothing registered |
| `GET /health` | 200 | 200 |
| This PC's link (`remote-status`) | connected, 3 grants | connected, 3 grants |
| A live Claude connector through the relay | answers, engine 0.4.0 | answers, engine 0.4.0 |

All PASS.

Consequences to know:

- **Rollback.** A Worker version carries its secrets. Rolling back to `8b877f52` or anything earlier (the versions named in `docs/ROLLBACK-*.md` and `docs/OAUTH-INVESTIGATION.md`) would make the leaked key valid again. If a rollback is ever needed, delete the secret again right after it.
- **Old installs.** A copy installed by 0.2.x to 0.3.x that was already registered keeps working. One that was never registered can no longer register. The installed copy on this PC still has the key in its settings and will log a 403 for its registration attempt every 60 seconds; that is noise, not a fault.
- **Not known.** Whether anyone registered devices with the key while it was public. The live relay has no operator endpoint to list devices; the one written for 0.4.0 is not deployed.
- **Still published.** The `v0.3.0` installer asset holds the key. The key is useless on the relay now; removing the asset is the publisher's decision.

Correction to "Old installs" above: the installed copy on this PC registered successfully at its last start, two minutes before the deletion, and its registration loop ended there. It logs nothing now. The 403 every 60 seconds starts at its next engine start (the engine log showed no 403 at the time of writing).

## 2026-12-12 — Gap inventory for the Windows Final Edition brief (sections 2–7)

Legend: WORKS (verified how), FIXED (this session, commit), BROKEN (reproduced, not fixed), MISSING (not in the product), OWNER (needs the owner or an external account). Code survey = read, not run.

| Area | Item | Status | Evidence |
|---|---|---|---|
| Desktop Control | Engine exposes desktop tools and the orchestrator when apps are approved | WORKS | Throwaway profile on the 0.4.2 build: 19 desktop tools, orchestrator true, after approval + restart and after a second restart |
| Desktop Control | Owner's PC shows it unavailable | OWNER | Approved policy has `desktopApps: []`; no app was ever granted. Granting apps is the owner's choice |
| Desktop Control | Capabilities listed newly approved apps before they ran | FIXED fb41fe5 | `computerUse` now reflects what runs; `desktopRestartRequired` reported; test in workbench.test.ts |
| Desktop Control | Reload after a new desktop policy | WORKS (restart) / MISSING (live reload) | Engine marks restart required and disables the orchestrator; window shows `permissions.restart`; no in-app restart button, no live reload |
| Desktop Control | `tools.computer` in permissions status means the REMOTE switch only | BROKEN (wording) | Shows true with no apps on the owner's PC and false while local control works in the repro |
| Desktop Control | Emergency stop, app limits, local approvals kept | WORKS (tests) | emergency-stop, desktop-guard, app-grants tests; not run on a desktop in this session |
| Permissions | Pick folders, read/write, local and remote roots | WORKS (code survey) | Permissions.tsx local/remote read/write; pickFolder in ui/electron/permissions.ts |
| Permissions | Apps and tiers: propose, edit, remove under digest approval | WORKS (code survey + tests) | app-grants.test.ts; Codex 0.4.2 entry |
| Permissions | Approved settings survive update | WORKS | Local reinstall over kept data: permissions.json byte-identical, same digest live through 2NAS |
| Smart approvals | Standing approval per kind of change (shell), credentials/elevation always asked | WORKS | shell_grants + classifier; live: deletion ran on a 2026-12-02 grant, credential script raised the native window |
| Smart approvals | Manage rules from the window, time limit, revoke one rule | MISSING | Engine has listGrants and revokeGrants (all only); no expiry; no window screen for rules |
| Smart approvals | Approval and execution history | WORKS (data) / MISSING (screen) | interactive_audit table; window monitor shows runs; no dedicated history view |
| Pipeline | CI on every push with lint, typecheck, tests, security, packaging | WORKS | ci.yml; runs 48906869806, 48914009605 |
| Pipeline | Developer-channel unsigned build from develop | WORKS (code survey) | build-installer.yml, manual, after ci.yml gates |
| Pipeline | Signed Stable build, manifest and release in CI | OWNER | By design the code-signing and update keys stay on the owner's PC (update-keys.ts, build-installer.yml header). CI signing needs the commercial account (Artifact Signing works from CI) and an owner decision on where the update key lives |
| Auto update | Discover, verify manifest signature, size, SHA-256, pinned publisher, refuse altered/unsigned/other channel | WORKS (tests + earlier fixture runs) | updater tests; verify.mjs cases |
| Auto update | Real 0.4.1 → 0.4.2 update on a clean machine | NOT VERIFIED | Sandbox Upgrade not yet run on a build with the Git fix |
| Auto update | 0.4.1 installs without Git | OWNER | Their engine does not start, so they cannot auto-update; manual install only |
| Installer | Fresh, upgrade, reinstall over kept data, unrelated folder, no nesting, no duplicate task, long paths | FIXED + WORKS | Git optional 27ad936; kept-data folder cc814b4; backup folder 65bb14b; long paths f802451; scripts/verify-installer-folders.ps1 24/24 |
| Release | Commercial trusted signing | OWNER | Only the internal self-signed certificate exists; clean-guest status UnknownError |
| Connectivity | Claude connector live | WORKS | 2NAS get_capabilities answered 0.4.2 |
| Connectivity | ChatGPT connector | OWNER | Needs a call from the owner's ChatGPT |
