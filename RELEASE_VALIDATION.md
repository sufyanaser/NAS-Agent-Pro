# NAS Agent Pro 0.4.0 — Release Validation

Run on 2026-12-08/09 on the build PC (Windows 11 Pro, Node v24.22.3), by a Claude Code session, on branch `release/0.4.0-public-edition`. Nothing was pushed, published or deployed.

Status words: **PASS** (run, with the result shown), **FAIL**, **NOT VERIFIED** (not run, or cannot be run here), **BLOCKED** (needs a publisher action first). A test that was not run is never counted as passed.

## Verdict

**0.4.0 is built, signed and verified as far as one PC allows. It is not Public Ready.** The final gate (section 4) has items that are NOT VERIFIED or BLOCKED: no clean PC, no second Windows user, no two real accounts, and the relay changes are not deployed, so an installed 0.4.0 copy cannot enroll on the live relay yet.

## 1. The artifact

| Item | Value |
|---|---|
| Installer | `release\NAS-Agent-Pro-Setup-0.4.0.exe` |
| Size | 210.1 MB (220,281,312 bytes) |
| SHA-256 | `9ceaeb03d665c1fb147d73ba5388cc346859af37d31d5b89a9264eebfc2bf616` (also in `NAS-Agent-Pro-Setup-0.4.0.exe.sha256`) |
| Built from | commit `902c0a1`, clean tree, channel `stable` |
| Portable folder and zip | `release\NAS-Agent-Pro-0.4.0\`, `release\NAS-Agent-Pro-0.4.0-win-x64.zip` |
| Update set for the Stable channel | `release\channel-stable\`: `update-stable.json`, `update-stable.json.sig`, the installer. Not uploaded |
| Signing | Authenticode, signer `CN=Sufyan Nasser Ali, O=NAS CodeWorks, C=IQ`, thumbprint `EFF3F5D5A663684C329A5355679DE66E12C0DF23`, DigiCert timestamp, on `Setup.exe`, `Uninstall.exe`, `NAS Agent Pro.exe`, `NAS Agent Pro UI.exe`. Status `Valid` on the build PC, where the certificate is trusted. The certificate is self-signed: other PCs show an untrusted publisher until they choose to trust it |
| Update manifest | Signed with update key `772a2216dedcd1ea` (Ed25519) |

`release\` is ignored by Git. The files are in the worktree `G:\PROJECTS\NAS Agent Pro\.claude\worktrees\daemon-unification\release\`.

## 2. Checks that were run

### 2.1 Code gates, at `902c0a1`

| Gate | Result |
|---|---|
| Secret scan, tracked files and all Git history (`scripts/secret-scan.mjs`) | PASS, clean; self-test 15/15 |
| Dependency audit, production dependencies (`npm audit --omit=dev`) | PASS, 0 findings in root, `ui`, `relay` |
| Package content gate self-test | PASS, 14/14 |
| Engine lint, typecheck | PASS |
| Engine tests (`npm test`) | PASS, 314/314 |
| Relay typecheck | PASS |
| Relay tests in local workerd (`node test/run-e2e.mjs`) | PASS, five suites: unit 18, legacy path 50, key pairs 53, capacity 8, closed enrollment 3 |
| Window lint, typecheck | PASS |
| Window tests (vitest) | PASS, 543/543 |
| Window production build | PASS |

### 2.2 Build

| Check | Result |
|---|---|
| Build gate: engine, renderer and Electron main built from the clean HEAD | PASS |
| Content gate on the engine folder: no credential file, enrollment key, private key or build-PC path | PASS |
| Package gate: `app.asar` and the engine match HEAD; no developer data in either | PASS |
| Four binaries signed and timestamped; `VERSION.json` says `signed: true`, `channel: stable`, commit `902c0a1` | PASS |
| `.sha256` files match the installer and the zip | PASS |
| The installer holds neither of the two enrollment keys that exist on this PC, and no `EnrollKey` field at all | PASS (byte search of the 210 MB file, UTF-16 and UTF-8) |
| Build report says `embeddedCredentials: none` | PASS |
| The installer kit compiles without the key constant | PASS |

### 2.3 The packaged engine in a throwaway profile (`node scripts/verify-release.mjs`), 19/19 PASS

The staged release's own `runtime\node.exe` and `cli.js` were run with a PATH holding only Windows' folders, with settings like the installer's, state in a temporary folder and the per-user instance record redirected there. The "relay" was a local port that counts connections. Nothing was installed.

| Check | Result |
|---|---|
| The engine ships compiled, with its runtime, and no source tree | PASS |
| The package holds no settings, identity or key file | PASS |
| Shipped scripts and documents are the allow-listed ones | PASS |
| The engine starts on the bundled runtime with no Node.js on PATH | PASS |
| It reports version 0.4.0 and commit `902c0a1` on `/health` | PASS |
| The first start makes the device identity by itself | PASS |
| The key is wrapped by Windows DPAPI for the user; the id comes from the public key | PASS (real DPAPI) |
| No legacy token or id file is made | PASS |
| With the link off, the engine does not contact the relay | PASS (0 connections in 6 s) |
| `remote-identity` reads local facts | PASS |
| `remote-status` is refused locally while unlinked, with no contact | PASS |
| Developer Mode is off | PASS |
| After `remote-link on`, and only then, the engine contacts the relay | PASS |
| After `remote-link off`, contact stops with no restart | PASS (no new connection in 26 s, longer than the retry) |
| After a restart the identity is the same and the file was not rewritten | PASS |

### 2.4 The update set, checked with the verifier inside the package, 8/8 PASS

| Check | Result |
|---|---|
| The packaged verifier accepts the signed Stable manifest with its pinned key | PASS |
| A 0.3.3 Stable copy would be offered 0.4.0; a 0.4.0 copy is told it is current | PASS |
| A developer copy is not offered the Stable release | PASS |
| One changed byte in the manifest is refused | PASS |
| A manifest without a signature is refused | PASS |
| The real installer carries the pinned publisher signature | PASS |
| An installer with one changed byte is refused (`HashMismatch`) | PASS |

## 3. The brief's validation list (section 14)

| Case | Status | Evidence or reason |
|---|---|---|
| Clean Windows PC | NOT VERIFIED | No clean PC or VM was available |
| Separate Windows user | NOT VERIFIED | Not run. DPAPI is per user by design; not shown on a second account |
| Install with no Node.js | NOT VERIFIED as an install. The packaged engine ran with no Node.js on PATH (2.3) | The installer itself was not run |
| Install with no developer files | NOT VERIFIED as an install. The package was shown to hold none (2.2, 2.3) | The installer itself was not run |
| Successful first start | PASS for the packaged engine (2.3); NOT VERIFIED for the window | The Electron window was not started |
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
| All developer credentials removed | PASS for 0.4.0. **BLOCKED** for the past | The 0.4.0 installer, package and repository hold none. The legacy enrollment key is still valid on the live relay and still published in the `v0.3.0` installer; only the publisher can end that |
| Installation is independent | NOT VERIFIED | Package and engine shown independent (2.2, 2.3); no install on a clean PC |
| Keys are independent | PASS | Per-PC key pair, DPAPI, never shipped; update and signing keys stay on the signing PC |
| Users and devices are isolated | PASS in workerd; NOT VERIFIED on a deployed relay | |
| Security tests pass | PASS for everything listed in section 2 | |
| Independent Windows tests pass | NOT VERIFIED | No second PC or user |
| The update system is secured | PASS for the mechanism; NOT VERIFIED for a real update | No release exists on any channel |
| Digital signature verified | PASS on the build PC | Self-signed: untrusted elsewhere until the user trusts the publisher |
| lint, typecheck, build, tests pass | PASS locally; CI NOT VERIFIED | The workflows have not run on GitHub |

## 5. What blocks "Public Ready", in order

1. Publisher: delete `ENROLL_KEY_SHA256` on the live relay; remove the `v0.3.0` installer asset.
2. Publisher: approve and deploy the relay changes (`RELEASE_CHECKLIST.md`, part B).
3. Install 0.4.0 on a clean PC or VM, and on a second Windows account: checklist C10 to C13.
4. Two PCs with two accounts against the deployed relay: checklist B5, B6.
5. Run CI once on GitHub (needs a push, which needs the publisher's approval).
6. Back up the update key and the code-signing key.

## 6. Known limits of this version

See `SECURITY_ARCHITECTURE.md`, section 8. In short: a self-signed publisher certificate; DPAPI through Windows PowerShell; one relay on one account; no automatic update check; uninstall does not unregister; token devices from earlier versions are not migrated; the new card on the Connect screen and the native confirmation were not looked at on screen.
