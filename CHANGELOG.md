# Changelog

## 0.4.7 - Immediate Desktop Application Permission Activation

- Enable one-click immediate desktop application permissions (`Observe`, `Interact`, `Revoke`) from the trusted local App Manager UI with no intermediate proposal, no secondary approval step, and direct `Observe` ↔ `Interact` transitions (`applyAppPermissionDirect`, `permissions app-apply`, `permissions-app-apply`).
- Add zero-restart live desktop policy synchronization (`Workbenches.syncDesktopPolicy`, live `updateConfig` across `DesktopGuard`, `WindowManager`, `InputControl`, `hostDriver`, `ComputerFacade`, `VisionFacade`) so approved apps take effect immediately across Desktop Host, `get_capabilities`, `desktop_status`, and active 2NAS sessions.
- Fix Windows installed-application discovery (`src/app-probe.ts`) to exclude suffixed uninstallers, updaters, crash processors, and helpers (resolving Adobe Creative Cloud to `creative cloud.exe` instead of `creative cloud uninstaller.exe`).
- Display three clear final states in App Manager (`Not allowed` grey, `Observe` blue, `Interact` green) and keep all security boundaries intact (local-owner-only direct apply, Emergency Stop, audit history, credential protection).

## 0.4.6 - Browser & Desktop Control Fix

- Synchronize `browser_task` in `remote.allowedKinds` when enabling or disabling the Browser tool in Permissions, and honor `remote.interactive.browser` for `browser_task` on existing approved policies without breaking their digest.
- Wire the bundled `@playwright/mcp` server through the daemon's public-only loopback `GuardProxy` when no custom Playwright MCP server is configured, so interactive `browser_*` tools and `interactive.features: ["browser"]` work out of the box on installed copies.
- Hot-sync `remote.browser`, `remote.memory`, `remote.vision`, and `remote.sessions` during live `syncPermissions()` reloads.
- Align `Permissions` and `AppManager` status indicators with live engine runtime state (`desktop.running`) so Remote Desktop never reports green Enabled while the desktop host is inactive or awaiting restart.

## 0.4.5 - Shell approval policy (candidate)

- Add owner-selected shell approval modes: ask, smart and project, without widening existing access boundaries.
- Validate explicit approval IDs and display changes to the shell approval mode in the policy review.
- Scope: shell operations only; other tool permission behavior is unchanged.

## 0.4.4 - Permissions and MCP discovery (unreleased)

- Report running desktop tools, effective application tiers and pending restarts per connection.
- Allow a first application proposal when no local desktop policy exists. Explicitly disabled policies stay disabled.
- Confirm broad folders before staging changes and isolate paths in right-to-left warnings.
- Explain Windows write failures and session capacity. Verify relay connectivity for the enrolled device.

## 0.4.3 - Approval Rules UI (unreleased)

- Show active and expired standing approval counts, refresh rules, and report unavailable or malformed engine responses without treating them as an empty list.
- Add English and Arabic labels and regression tests. Existing authorization boundaries and approval requirements are unchanged.


## 0.4.2 — Recovery & Runtime Reliability (unreleased)

- Propose desktop application access and removal locally, review changes before approval, and keep new grants within the approved tier.
- Recover pending approval notifications when the UI reconnects to the local engine; restore the monitor's explicit open-approval-window action, while preserving automatic popup preferences.
- Clamp reopened approval windows to available displays and respect the configured focus preference.
- Report emergency-stop state separately from desktop-control availability, including when the desktop host is unavailable. This does not enable desktop control or expand permissions.
- Prevent stale permission-status responses in the setup wizard; update regression tests for the new scoped permission contracts.
- Introduce version-consistency checks into CI and release verification. Preserve the existing release policy and interrupted portal/permissions work for integration review.
- Keep pending approval requests visible even behind recent approval history; reject concurrent attempts to overwrite an earlier decision.
- Harden distribution gates: fail-fast CI checks, dependency audit in release CI, immutable published versioned assets, and mandatory Developer ID signing/notarization for stable/beta macOS builds.
- Coalesce last-read activity timestamps in the workbench, preserve visible ordering before flush and persist on orderly shutdown without changing SQLite durability or the authorization/audit paths.
- Make the continuity test fixture's JSON publication atomic and assert terminal success before inspecting the single recorded effect.
- Distinguish the remote desktop switch from locally configured app scope; invalidate stale desktop facades on policy change until a local restart; prevent base-config app grants from bypassing an active approved policy; fail closed on a present emergency-stop marker.
- **The engine starts on PCs without Git.** Installers wrote `"gitExecutable": "git"` when Git was not in Program Files and the engine refused it at start. Git is optional: Git tools are off with a clear message; only an absolute `git.exe` under Program Files is used, never a PATH lookup; the legacy value is read as "not configured".
- **Reinstall keeps your settings.** After an uninstall that kept data, a reinstall goes back into the same folder (claimed only when it holds this product's own settings) instead of nesting a new copy with defaults.
- **Upgrades no longer leave or trip over backup copies:** a fresh, short backup folder per run, removed even past the 260-character path limit.
- **Approval rules in Permissions & Access:** list the standing approval rules, withdraw one, or give it a time limit (1 hour to 30 days); an expired rule asks again and a new approval renews it. Credentials, elevation, disks, accounts and network changes are always asked.
- **Approval and run history** in Permissions & Access, newest first.
- **Restart the engine from the window** after approving a policy that applies at the next start; only the engine process is stopped, through your own start task.
- **Local desktop control is shown as it runs** (allowed apps, running, waiting for restart), apart from the remote switch, now labelled "Remote desktop control"; capabilities no longer list apps before they run.
- Opening the app again while it sits in the tray brings the window forward without an "already running" message.
- Windows signing is ready for a public CA or Microsoft Artifact Signing; updates can recognise such a publisher by its account identity. Release command `scripts/release-kit/release-windows.mjs` enforces the release gates.
- Release remains gated on installed-device validation, desktop-control persistence, plugin branding, and signed update verification.

## 0.4.1 — Production & Official Distribution (2026-12-11)

- **Official production domain:** `https://agent.nascw.net` bound via Cloudflare Workers Custom Domain (`relay/wrangler.jsonc`), keeping the legacy `workers.dev` endpoint operational during transition.
- **Official Activation & Account Portal (`relay/src/portal.ts`):** Bilingual (AR/EN) landing page (`/`), activation hub (`/activate`), ChatGPT & Claude connection guide (`/connect`), device status (`/devices`), permissions overview (`/permissions`), live GitHub-backed downloads (`/downloads`), privacy (`/privacy`), terms (`/terms`), support (`/support`), and official NASai icons (`/favicon.ico`, `/favicon.png`, `/icon.png`, `/icon.svg`).
- **Centralized Signed Update Service (`https://agent.nascw.net/updates`):** Proxies signed manifests byte-for-byte from GitHub Releases channels (`stable`, `beta`, `developer`) and redirects installers; added update policies (`automatic`, `notify`, `manual`, `paused`), history tracking, cross-platform artifact support (`win-x64`, `mac-arm64`, `mac-x64`), and Settings → Updates & Support UI.
- **Cross-platform Windows & macOS support:** Added macOS Keychain wrapping protector (`src/device-identity.ts`), macOS instance path (`src/instance.ts`), native macOS DMG packager (`scripts/build-macos.mjs`), and GitHub Actions cross-platform build matrix (`.github/workflows/ci.yml`, `.github/workflows/release.yml`).
- **Setup Wizard & Guide fixes:** Removed developer commands from the wizard's relay step for installed copies (`ui/src/setup/steps.ts`) and corrected SmartScreen wording in `PUBLIC_INSTALLATION_GUIDE.md`.
- **Official integration packages:** Added ChatGPT & Claude integration manifests and submission packages (`integrations/chatgpt/`, `integrations/claude/`).
- **Update signing key:** Rotated/added fresh DPAPI-wrapped Ed25519 update key (`040ba426e6d7ea37`) in `src/update-keys.ts` (retaining `772a2216dedcd1ea` for compatibility).

## 0.4.0 — Public Edition (built locally on 2026-12-08)

The first version meant for PCs other than the publisher's. Nothing in it depends on the publisher's PC, accounts or keys.

### Security

- **No key in the installer.** Versions up to 0.3.3 carried one enrollment key shared by every copy, and the installer attached to the public `v0.3.0` release exposed it. 0.4.0 reads, embeds and writes no key at all.
- **Each PC has its own identity.** An Ed25519 key pair is made at first start; the private half is protected by Windows DPAPI for the current user and never leaves the PC. It is never regenerated by itself.
- **Nothing reaches the relay before the owner agrees.** The engine, the command line and the window stay silent until **Link this PC** is confirmed in a native dialog.
- **Signed enrollment and signed requests.** Enrollment answers a one-use challenge; every request carries a timestamp and a one-use nonce and is bound to the relay, the path and the body. Captured requests cannot be replayed.
- **Key rotation, removal and reset.** `remote-rotate-key`, `remote-unregister`, `remote-reset-identity yes`.
- **Relay limits.** New devices are limited per network and overall; a full relay evicts idle enrollments and never a linked device; wrong approval codes are counted per device, so one tenant can no longer lock approvals for the rest. The operator can list, remove and ban devices.
- **Approval by timeout is gone.** The countdown can only deny. A saved "approve" choice from an earlier version is switched off.
- **Signed updates.** An update needs a manifest signed by the pinned update key, for the copy's own channel, with a higher version, and an installer that matches the signed checksum and carries the pinned publisher signature. The old updater installed an unsigned rolling build on a checksum alone; it no longer ships.
- **Package contents by allow-list**, with a gate that refuses credential files, keys and paths of the build PC. Earlier packages carried the publisher's rollback notes, including a device id.
- `cross-spawn` updated (transitive dependency with a critical advisory).

### Added

- Connect screen: **This PC** card with engine, identity, key protection and link state.
- Commands: `remote-identity`, `remote-link`, `remote-unregister`, `remote-rotate-key`, `remote-reset-identity`, `update-check`, `update-apply`.
- Update channels (`stable`, `beta`, `developer`), fixed at build time.
- `scripts/secret-scan.mjs`, `scripts/release-kit/content-gate.mjs`, `scripts/release-kit/sign-update.mjs`.
- CI gates: secret scan, dependency audit, lint, typecheck, tests, production build, installer, artifact verification.
- Documents: `PUBLIC_RELEASE_AUDIT.md`, `SECURITY_ARCHITECTURE.md`, `DEVICE_IDENTITY.md`, `RELEASE_VALIDATION.md`, `PUBLIC_INSTALLATION_GUIDE.md`, `RELEASE_CHECKLIST.md`.

### Changed

- The window asks the relay about its tunnel only while the PC is linked, and only about its own device.
- `build-installer.yml` is the developer channel only: manual, `develop` only, after the gates, unsigned.
- The installer's default settings always include the relay address and never a key.

### Removed

- `scripts/make-enroll-key.mjs` and the embedded enrollment key.
- From the package: `auto-update.ps1`, `install-auto-update-task.ps1`, the installer's sources, build scripts, and every document about the publisher's own deployments.

### Compatibility

- The publisher's own configuration and copies installed by 0.2.x–0.3.x keep their device token and keep working while the relay accepts it. They are not moved to key pairs automatically.
- Upgrading keeps `data\`, `logs\`, settings and the identity.

### Needs the publisher before release

- Delete `ENROLL_KEY_SHA256` on the live relay and remove the `v0.3.0` installer asset.
- Deploy the relay changes. Until then a 0.4.0 copy cannot enroll on the live relay.
- Back up the update key and the code-signing key.

## 0.3.3 and earlier

See `DEVELOPMENT_LOG.md` and the Git history. `v0.3.0` is the last version published on GitHub.
