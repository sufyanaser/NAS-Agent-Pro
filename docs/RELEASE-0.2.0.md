# NAS Agent Pro 0.2.0: release, deployment and rollback

Built 2026-11-30 from `integrate/stage-d-fixes` at `246fad2` (clean tree). Local only: nothing pushed, no Cloudflare Worker deployed. Signed with the owner's self-signed certificate (see "Installer and signing").

## Artifacts (`release\`, ignored by Git)

| File | Notes |
|---|---|
| `NAS-Agent-Pro-Setup-0.2.0.exe` | 210.2 MB, branded installer, signed; checksum in `NAS-Agent-Pro-Setup-0.2.0.exe.sha256`, build report in `NAS-Agent-Pro-Setup-0.2.0.build.json` |
| `NAS-CodeWorks-Signing.cer` | Public certificate only (no private key); import it on another PC to trust the publisher |
| `NAS-Agent-Pro-0.2.0-win-x64.zip` | 209.9 MB portable build with the signed launcher and window; checksum in `NAS-Agent-Pro-0.2.0-win-x64.zip.sha256` |
| `NAS-Agent-Pro-0.2.0\` | The unpacked folder: `NAS Agent Pro.exe` (launcher), `app\NAS Agent Pro UI.exe` (window), `app\resources\daemon` (daemon + production dependencies), `runtime\node.exe`, `data\config.example.json`, `VERSION.json`, `SHA256SUMS.txt` |

Rebuild: `node scripts/build-release.mjs [--force]` on Windows (needs `ui\node_modules`, the NASai assets for the UI build, and network for `@electron/packager` and the Electron binary). The packager is fetched with `npx` and pinned in the script; no project dependency was added. A clean-machine install (no Node installed) was not tested; the installer was run on this PC into an isolated folder (see below).

## Installer and signing

Build: `node scripts/build-installer.mjs [--rebuild-release] [--no-sign] [--no-timestamp] [--cert <thumbprint>]` (about 50 s once `release\NAS-Agent-Pro-0.2.0\` exists). Sources: `scripts/installer-kit/` (`Ui.cs` theme, `Common.cs` install logic, `Setup.cs`, `Uninstall.cs`, `app.manifest`, `sign.ps1`). Compiled with the C# 5 compiler that ships with Windows; no new dependency. The payload (the whole release folder), `Uninstall.exe`, the logo and the public certificate are embedded in `Setup.exe`.

**Certificate.** `CN=Sufyan Nasser Ali, O=NAS CodeWorks, C=IQ`, code signing, valid 2026-11-30 to 2031-11-30, thumbprint `EFF3F5D5A663684C329A5355679DE66E12C0DF23`, stored in `Cert:\CurrentUser\My` on this PC. The private key was never exported and no password or key file is read by the build; `sign.ps1` signs through the store. Back-up of the key (a PFX with the owner's own password) is the owner's step, and without it a reinstall of Windows loses the ability to sign.

**What is signed** (SHA-256, timestamped by DigiCert, `TimeStamperCertificate` present): `NAS Agent Pro.exe` (launcher), `app\NAS Agent Pro UI.exe`, `Uninstall.exe`, `Setup.exe`. `runtime\node.exe` keeps the OpenJS signature. The other Electron files are unsigned.

**Trust on other PCs.** The certificate is self-signed, so Windows reports the signature as valid but the root as not trusted (on this PC: `A certificate chain processed, but terminated in a root certificate which is not trusted`). The publisher name is shown, but SmartScreen/UAC will still warn on a PC that does not trust it. Two ways to trust it there: import `NAS-CodeWorks-Signing.cer` into Trusted Root Certification Authorities and Trusted Publishers, or tick "Trust the NAS CodeWorks publisher" in the installer (it adds the public certificate for the current user only; Windows asks for confirmation, and Uninstall removes it again). SmartScreen reputation for strangers needs a certificate from a public CA (OV/EV) or Azure Trusted Signing; that is a purchase and an identity check, not done here.

**Installer behaviour.** Borderless dark studio window, Arabic first with an English toggle, per-user install to `%LOCALAPPDATA%\Programs\NAS Agent Pro` (no administrator rights, `asInvoker` manifest), Start Menu entries, optional Desktop shortcut, optional start at sign-in (`HKCU\...\Run`, launcher `/background` = daemon only), optional publisher trust, `HKCU` uninstall entry (Settings > Apps), default `data\config.json` created only when missing (state under `%LOCALAPPDATA%\NAS Agent Pro\state`, read/write roots `Documents\NAS Agent Pro\Input|Output` or, when Windows refuses folders in Documents, `%LOCALAPPDATA%\NAS Agent Pro\Input|Output`; `mcpHttpPort` 4405, no shell; a conservative `remote` section with the relay URL and enrollment key is added when the installer was built with `release\enroll.key`, see `docs/CHATGPT-CONNECTOR.md`). Upgrade replaces only `app\` and `runtime\`; `data\` and `logs\` are never touched. If the chosen folder is not empty and not ours, a `NAS Agent Pro` subfolder is used. Silent flags: `/S /D=<dir> /nolaunch /noshortcuts /autostart /trust /lang=en`. Uninstall (`Uninstall.exe`, or `/S [/purge]`) stops the daemon and window, removes shortcuts, registry and files, keeps `data\` and `logs\` unless purged. Log: `%TEMP%\NASAgentPro-setup.log`.

**Checks on this PC (2026-11-30), actual results.**

| Check | Result |
|---|---|
| Signatures: all four binaries show signer `CN=Sufyan Nasser Ali`, timestamp DigiCert; status `UnknownError` = untrusted self-signed root, as expected | PASS |
| Silent install into an isolated temp folder: exit 0, 2466 files, 538.8 MB, `config.json` generated, `HKCU` uninstall entry written (DisplayVersion 0.2.0, Publisher NAS CodeWorks) | PASS |
| Installed launcher: daemon from the installed copy listening on 4405 (HTTP answers), window process running, the owner's daemon on 4395 untouched | PASS |
| `/background`: daemon starts, no window, launcher exits | PASS |
| Silent uninstall: processes stopped, registry and Run entry removed, only `data` and `logs` left, temp copy of the uninstaller removed | PASS |
| Installer windows (Arabic and English; options, progress, done, error; uninstall) rendered to images and inspected | PASS (visual) |
| Folders cannot be created inside `Documents` on this PC (even from PowerShell; cause not investigated, probably a Windows protection); the installer now falls back to `%LOCALAPPDATA%` instead of failing (found by the first test run) | PASS after fix |
| Mouse click-through of the installer window, `Browse`, `/trust` and `/autostart` on a real run, Windows Settings > Apps entry, high-DPI/second display | NOT VERIFIED |
| Install on a PC without this machine's tools (clean machine), other PCs, SmartScreen behaviour | NOT VERIFIED |

**Connector link inside the program (2026-11-30, rebuilt installer).** `Setup.exe` is now 210.2 MB, sha256 `ce3ba66514e1093cbc7f831308ef04eb18f9ca4d00459195a8b3cbce625dae61`, signed by the same certificate. Built with `node scripts/build-installer.mjs --rebuild-release` after `node scripts/make-enroll-key.mjs`. The installed copy registers itself with the relay and shows the connector link on its ChatGPT screen; the Worker side is not deployed yet (`docs/CHATGPT-CONNECTOR.md`, "Installed copies on other PCs").

| Check (this PC, 2026-11-30) | Result |
|---|---|
| Silent install of the new `Setup.exe` into a temp folder: exit 0, generated `config.json` contains `remote` (relay URL, enrollment key not printed, conservative scopes) | PASS |
| Installed launcher with a patched test config (isolated state folder, port 4499): daemon listens, `remote-device.id` (32) and `remote-device.token` (64) created, registration attempted, the live Worker answers `401` (expected, old code) and the daemon keeps retrying | PASS |
| Silent uninstall afterwards: registry entry removed, temp folders removed, no process left | PASS |
| The ChatGPT screen shown first in the installed window | NOT VERIFIED visually (renderer test `connect.test.tsx` PASS; no screenshot of the installed window) |
| Registration accepted, tunnel up, real ChatGPT connection from an installed copy | NOT VERIFIED (Worker not deployed) |
| Install on another PC | NOT VERIFIED |

Test note: rewriting `config.json` with Windows PowerShell 5.1 `Set-Content -Encoding UTF8` adds a BOM and the daemon rejects the file ("is not valid JSON"). Write it without BOM. The daemon does not strip a BOM itself (hardening candidate, not done).

**Sharing package.** `release\NAS-Agent-Pro-0.2.0-Share.zip` (219,159,358 bytes, sha256 `f521eec9688ca03266ef1209dd9615404f1d1cac6f75d8631ccf6d7cb94a74e5`; regenerated 2026-11-30 with the connector-aware installer and README; checksum in the `.sha256` beside it) holds `NAS-Agent-Pro-Setup-0.2.0.exe`, `NAS-CodeWorks-Signing.cer`, `README.txt` (Arabic, with the hash check, the SmartScreen steps and the certificate thumbprint) and `SHA256SUMS.txt`. Send the checksum by a different channel than the zip. Windows Sandbox is not available on this PC, so a clean-machine run was not possible here.

**Key backup.** `scripts\installer-kit\backup-signing-key.ps1` exports the signing key to `NAS-CodeWorks-Signing-KEY-BACKUP.pfx` on the Desktop. It asks the owner for the password (12+ characters, typed twice at the prompt), writes nothing if they differ, and verifies the file after writing. Keep the PFX offline; never send or commit it.

## Deployment on this PC

The daemon runs from this checkout's `dist\` through the scheduled task `NASAgentPro-Daemon` (logon trigger plus 5-minute watchdog). Deployed 2026-11-30 06:23: `npm run build`, stop the old daemon process (the task does not end it), `Start-ScheduledTask NASAgentPro-Daemon`. The open desktop window (`electron .` in `ui\`) keeps running the old UI until it is restarted.

## Rollback

Everything before this work is in Git:

| What | Where |
|---|---|
| Previous HEAD | tag `rollback/pre-phase6-integration` (`54c5749`) |
| Previous HEAD plus the uncommitted work that was in this checkout, byte-identical | branch `snapshot/main-wip-2026-11-30` (`a9d06b9`), already built in `.claude\worktrees\snapshot-main-wip` |

Roll the daemon back (tree is clean, nothing is lost):

```powershell
cd "G:\PROJECTS\NAS Agent Pro"
git switch --detach a9d06b9
npm run build
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'dist\\src\\cli.js" daemon' } | ForEach-Object { Stop-Process -Id $_.ProcessId }
Start-ScheduledTask -TaskName NASAgentPro-Daemon
```

Return to this version: `git switch integrate/stage-d-fixes`, `npm run build`, restart the daemon the same way. Task data in the state folder is additive (new nullable columns), so an older daemon still opens it.
