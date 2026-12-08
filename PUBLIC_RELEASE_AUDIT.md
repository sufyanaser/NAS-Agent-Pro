# NAS Agent Pro — Public Release Audit (target v0.4.0)

Audit date: 2026-12-08. Auditor: Claude Code session. Branch `release/0.4.0-public-edition`, created from `fix/approval-window-pending` at `3d731b6` (version 0.3.3).

Status words: **PASS** (checked and correct), **FAIL** (checked and wrong), **NOT VERIFIED** (not checked or cannot be checked here), **BLOCKED** (needs an owner action or decision first).

No secret value appears in this file. Keys are named by their file date.

## 0. Verdict

**The project is not Public Ready. The publish path is stopped.**

Blocking findings:

1. **A1 — confirmed leak.** The enrollment key is embedded in the installer attached to the public GitHub release `v0.3.0`.
2. **A2** — every installer design so far embeds one shared enrollment key and writes it in plain text to `data\config.json`.
3. **A6** — the auto-updater installs an unsigned rolling build and trusts a SHA-256 published beside it.
4. **A8** — the approval window can be set to approve a waiting request by itself when its countdown ends.
5. **A9** — the shipped package carries the owner's device id, instance id and development paths.

The final release gate (section 17 of the brief) cannot reach PASS in this session: clean-PC, second-Windows-user, two-account and live-relay tests need environments that are not available here. See section 9.

## 1. Repository state

| Item | Finding | Status |
|---|---|---|
| Repository visibility | `sufyanaser/NAS-Agent-Pro` is **public** | — |
| Default branch on GitHub | `claude/tool-setup-approval-03ee7f` at `034ccff` (2026-12-01); it is the only remote branch | — |
| Newest local work | `fix/approval-window-pending` at `3d731b6` (0.3.3), **21 commits ahead of GitHub**, not pushed | — |
| `develop` | `a1b1629` (2026-11-25), an ancestor of HEAD, 101 commits behind it. It can be fast-forwarded; nothing on it is missing from HEAD | PASS |
| Unmerged work | No local branch holds commits that HEAD lacks | PASS |
| Local-only branches | 35 local branches have no upstream; 21 worktrees | — |
| Main checkout | `integrate/stage-d-fixes` (0.2.0), 30 commits behind HEAD; uncommitted favicon change in `relay/src/index.ts` and an untracked `scripts/start-ui-live.cmd` (another session's work, left untouched) | — |
| Tags | `v0.2.1`, `v0.3.0`, plus rollback tags | — |

### Published releases

| Release | Assets | Finding |
|---|---|---|
| `v0.3.0` (Latest) | `NAS-Agent-Pro-Setup-0.3.0.exe` 567.8 MB, `.sha256` | Embeds the enrollment key (A1). Its checksum differs from the local 0.3.0 build (210 MB). The size matches the bsdtar payload defect recorded in `DEVELOPMENT_LOG.md` (2026-12-01), so this asset may not install: NOT VERIFIED |
| `latest-build` (pre-release) | Unsigned CI installer 220.2 MB, commit `034ccff`, version 0.3.0 | No known enrollment key inside. Unsigned by design |
| `brand-assets` (pre-release) | `nasai-brand.zip`, `NAS-CodeWorks-Signing.cer` | Labelled "private, for CI" but downloadable by anyone, because the repository is public (A10) |
| `v0.2.1` | none | — |

## 2. Secrets

### A1 — Enrollment key in a public release — FAIL (confirmed leak)

- Evidence: the last 8 MB of the published `v0.3.0` installer were fetched and compared with the two enrollment key files on this PC. The key dated 2026-11-30 is present as a .NET string literal.
- The same key is inside the local installers 0.3.0, 0.3.1, 0.3.2 and the first 0.3.3 build, and in `remote.enrollKey` of the installed copy's `config.json` on the build PC. It is therefore most likely the key whose hash the live Worker holds in `ENROLL_KEY_SHA256`. NOT VERIFIED against the Worker (its secrets cannot be read).
- What the key allows (from `relay/src/index.ts`): `POST /device/register` for any device id, up to the global cap of 500 devices. A registered device can also submit wrong approval codes.
- What it does not allow: reaching any PC, reading any grant, or using the owner's path. Those need a device token or an OAuth grant bound to a device.
- Practical impact: an outsider can fill the device registry so that nobody else can register, and with 12 registered devices can keep approvals locked for every tenant (A5).
- Remediation, **owner actions** (not performed in this session):
  1. Disable or rotate enrollment on the live Worker: `npx wrangler secret delete ENROLL_KEY_SHA256` from `relay\` (registration then answers 403), or `secret put` with the hash of a new key.
  2. Remove or replace the `v0.3.0` installer asset on GitHub.
  3. Retire both local `enroll.key` files once 0.4.0 no longer uses a shared key.
- The relay has no way to list registered devices, so devices registered with the leaked key cannot be reviewed today (A5).

### A2 — Shared key by design — FAIL

`scripts/build-installer.mjs` compiles `release\enroll.key` into `Setup.exe` (`Build.EnrollKey`), and `scripts/installer-kit/Common.cs` writes it into `data\config.json` on each new install. The key is static: no expiry, no single use, no rotation path. `src/enroll.ts` sends it on every registration attempt.

### A3 — The 0.3.3 installer built on 2026-12-08 — do not distribute

It embeds the second key (dated 2026-12-01), which appears in no other installer and not in the installed configuration. Whether the live relay accepts it is NOT VERIFIED. The share folder was renamed to `release\_DO-NOT-DISTRIBUTE-0.3.3-share\` and must not be shared.

### Other secret checks

| Check | Result | Status |
|---|---|---|
| Both enrollment keys searched in all Git history (`git log --all -S`) | 0 commits | PASS |
| Paths ever committed under `data/`, `release/`, or named `*.token`, `*.pfx`, `*.p12`, `*.pem`, `*.key`, `.env*`, `.dev.vars` | none | PASS |
| Token patterns in all history (GitHub, `sk-`, AWS, Slack, Google, private-key headers) | 6 lines, all synthetic fixtures in `test/` for the redaction tests | PASS |
| Long literal credentials assigned in tracked source (tests excluded) | none | PASS |
| Private signing key | Stays in `Cert:\CurrentUser\My` on the build PC. The shipped `.cer` has no private key | PASS |
| CI secrets | The workflow uses only the built-in `github.token` | PASS |
| Full-history scan with a dedicated scanner (gitleaks or equal) | not run | NOT VERIFIED |

## 3. Device identity (brief section 04)

| Requirement | Current state | Status |
|---|---|---|
| Unique device id | 16 random bytes, written once to `remote-device.id` | PASS |
| Device key pair | None. The credential is a 32-byte bearer token | FAIL |
| Private key protected by CNG or DPAPI | The token is a plain text file in the state folder; `mode 0o600` has no effect on Windows | FAIL |
| Identity survives restart and upgrade | Files are created with `wx` and never replaced; the installer keeps `data\` | PASS (code reading) |
| Identity created without an enrollment key | `ensureEnrollment` returns nothing unless `remote.enrollKey` is set | FAIL |
| Registration only after the user agrees | Registration starts by itself when the key is present | FAIL |

## 4. Enrollment and authentication (section 05)

| Requirement | Current state | Status |
|---|---|---|
| No shared key in the installer | Shared static key (A2) | FAIL |
| Per-device credential | Yes: the relay stores the SHA-256 of each device's token | PASS |
| Short-lived, single-use enrollment tokens | None | FAIL |
| Rotation of the device credential | None; a different token for a known id answers 409 | FAIL |
| Revocation | `/device/revoke` (grants) and `/device/unregister`, both callable only by the device itself. No operator-side revocation | FAIL (device side only) |
| Replay protection | The bearer token is sent on every connection; a captured token stays valid | FAIL |
| Rate limiting on registration | None on `/device/register` | FAIL |
| Ownership proof | The pairing code: the browser shows an 8-character code, and it is approved inside the app on the PC, which binds the grant to that device | PASS (design) |

## 5. Multi-user and multi-device isolation (section 06)

The relay's tenant is the **device**. There are no user accounts.

| Property | Finding | Status |
|---|---|---|
| Routing | Each device has its own Durable Object; a request is forwarded only to the device named in the OAuth grant | PASS (code reading) |
| Grant ownership | A grant is created for the device that approved the code and checked on every call (`ApiHandler`) | PASS (code reading) |
| Revocation cutoff | Stored in the device's own object | PASS (code reading) |
| A5a — approval lock | Wrong codes are counted per device (5) and globally (60 in 10 minutes). 12 devices can keep approvals locked for everyone | FAIL |
| A5b — registry cap | `MAX_DEVICES = 500` for the whole relay, no per-source limit | FAIL |
| A5c — shared hub | OAuth records, pending approvals and the registry for all tenants live in one object named `owner` | Risk: single point of load and failure |
| A5d — operator tooling | No endpoint lists devices or removes one from the operator side | FAIL |
| A5e — presence | `GET /health?d=<id>` says whether a device is connected, without authentication. Ids are 128-bit random, so they cannot be enumerated | Low |
| Owner alias | A special path for the owner's own grants; not reachable with a device token | PASS (code reading) |
| Multi-tenant e2e (`relay/test/e2e-multitenant.mjs`) | Not run in this session | NOT VERIFIED |

Operating facts: the relay runs on the owner's Cloudflare account, and its origin is hard-coded (`DEFAULT_ORIGIN` in `relay/src/index.ts`, default in `build-installer.mjs`). Every public user would depend on that account for availability and cost. No change was deployed.

## 6. Runtime (section 07)

| Item | Finding | Status |
|---|---|---|
| One daemon per user | Instance record, launcher and installer checks added in 0.3.1 | PASS (code reading) |
| Health endpoint | `/health` with identity and version | PASS (code reading) |
| Start with Windows | Scheduled task `NASAgentPro-Daemon`: at logon and every 5 minutes through the launcher | PASS on the build PC |
| Recovery after a crash | The 5-minute trigger restarts the daemon | NOT VERIFIED in this session |
| Controlled shutdown | No stop command; the daemon is ended as a process. Interrupted jobs return to the queue | FAIL (missing) |
| Bundled runtime | `runtime\node.exe` ships in the package; no Node install is needed by design | Clean PC: NOT VERIFIED |
| Paths | Program under `%LOCALAPPDATA%\Programs\NAS Agent Pro`, state under `%LOCALAPPDATA%\NAS Agent Pro`. No developer path in `src/`, `ui/electron`, `ui/src` or the installer kit | PASS |
| Developer Mode | Off unless the owner switches it on at the PC; expires by itself | PASS (code reading) |
| Version agreement | The build gate requires daemon, window and package to carry the same commit | PASS (run 2026-12-08) |
| Runtime integrity check at start | None; `SHA256SUMS.txt` is shipped but never checked | FAIL |

## 7. Permissions and approvals (section 10)

| Item | Finding | Status |
|---|---|---|
| Default deny | Installer defaults: no shell, no browser, no desktop control, two folders only | PASS (code reading) |
| Expiry of a waiting request | 15 minutes in the daemon, then `expired` | PASS |
| A8 — countdown | `ui/src/approval/ApprovalPopup.tsx`: when the countdown is on, its action can be `approve`, and the window approves at zero. Off by default | FAIL |
| No elevation | `asInvoker` manifest, per-user install | PASS |
| Revoke from the app | Permissions page has Revoke | PASS (code reading) |
| Stop remote access from the app | Halt switch and grant revocation exist; there is no single "disconnect and unregister" control | FAIL (missing) |

## 8. Installer, update and CI (sections 11–13)

| Item | Finding | Status |
|---|---|---|
| A9 — package contents | `build-release.mjs` copies all of `docs/` and most of `scripts/`. The package therefore holds `docs/ROLLBACK-*.md` (owner's device id, instance id, Worker versions, development paths), `scripts/auto-update.ps1`, `install-auto-update-task.ps1`, `installer-kit/`, `build-installer.mjs`, `make-enroll-key.mjs` | FAIL |
| Rollback on failed install | Present | PASS (code reading) |
| Upgrade keeps data | `data\` and `logs\` untouched | PASS on the build PC (earlier sessions) |
| Uninstall | Removes program and task; keeps data unless `/purge`. Does not unregister the device on the relay | FAIL (missing) |
| Repair | No separate repair path; reinstall is the same code path | FAIL (missing) |
| A6 — updater | `scripts/auto-update.ps1` needs the GitHub CLI, reads the rolling `latest-build`, checks only the SHA-256 published with it, installs an unsigned build silently, compares commits for inequality (no downgrade protection), has no channels | FAIL |
| Updater on other PCs | The installer does not register the update task; the script only ships in the package | — |
| Signing | Self-signed certificate. Valid on the build PC only; other PCs see an untrusted publisher | Limit |
| A7 — CI | One workflow, triggered on one branch, that only builds and publishes. No lint, typecheck, tests, secret scan or dependency audit | FAIL |
| Dependencies | `npm audit --omit=dev`: root 1 critical (`cross-spawn` 7.0.0–7.1.0, transitive, fix available); `ui` 0; `relay` 0 | FAIL |
| `scripts/release-kit/README.release.md` | Says "Not code-signed" although the installer signs | FAIL (minor) |

## 9. What cannot be verified in this session

| Test from section 14 of the brief | Status |
|---|---|
| Clean Windows PC, no Node, no developer files | NOT VERIFIED |
| Separate Windows user | NOT VERIFIED |
| Two devices with two independent accounts; no cross-access | NOT VERIFIED (local relay tests can cover the protocol, not real accounts) |
| Anything against the live relay with new code | BLOCKED until the owner approves a deployment |
| SmartScreen and trust on another PC | NOT VERIFIED |

## 10. Checks run on 2026-12-08 at `3d731b6`

| Check | Result |
|---|---|
| Root typecheck, lint | PASS |
| Root tests | PASS, 277/277 |
| UI lint, typecheck | PASS |
| UI tests | PASS, 525/525 |
| Build gate and package gate | PASS |
| Authenticode on the four binaries | Valid, DigiCert timestamp |
| Running the installer | NOT VERIFIED |

## 11. Work order that follows from this audit

1. Owner: disable or rotate the leaked key (A1). Nothing else depends on it, and it should not wait.
2. Device key pair protected by DPAPI; device id derived from the public key; identity created without any shipped key (A2, section 3).
3. Enrollment by challenge and signature, rate limits, per-source caps, rotation and operator revocation in the relay, added beside the existing paths so the owner path and current devices keep working until a deployment is approved (sections 4, 5).
4. Approval countdown may only deny (A8).
5. Package contents by allow-list (A9).
6. Update channels with signed metadata, signature check and downgrade protection (A6).
7. CI gates (A7) and the `cross-spawn` fix.
8. First-run screen, documents, 0.4.0 installer, validation.

One decision belongs to the owner and shapes step 3: what gates registration once the shared key is gone (open registration with limits on the owner's Cloudflare account, invitations issued by the owner, or a relay each user hosts).

## 12. Status of each finding after the 0.4.0 work (2026-12-08, later the same day)

Sections 0 to 11 above are the state found on 2026-12-08 and are kept as written. This table says what happened to each finding on the branch `release/0.4.0-public-edition`. Test results are in `RELEASE_VALIDATION.md`.

| Finding | Now |
|---|---|
| A1 leaked enrollment key | **Closed on the relay** (2026-12-08): the owner approved deleting `ENROLL_KEY_SHA256` from the live Worker, and registration with the leaked key now answers 403. Before that, the relay was seen accepting a registration with it, so the leak was real. Still open: the `v0.3.0` asset is published, and devices registered with the key before the deletion cannot be listed on the live relay (no operator endpoint is deployed) |
| A2 shared key by design | Fixed: no key is read, embedded or written; `make-enroll-key.mjs` removed |
| A3 the 0.3.3 installer of 2026-12-08 | Superseded; its share folder is marked do-not-distribute |
| Section 3 device identity | Fixed: Ed25519 key pair, DPAPI, id from the public key, consent before any contact |
| Section 4 enrollment | Fixed locally: challenge and signature, rotation, replay protection, rate limits, operator removal and ban. Deployment BLOCKED |
| A5a approval lock | Fixed: per device only |
| A5b registry cap | Mitigated: per-network and overall limits, eviction of idle enrollments. A distributed flood remains a residual risk |
| A5c shared hub | Reduced: counters and challenges moved to their own object; OAuth records and the registry still share the hub |
| A5d operator tooling | Fixed: list, remove, ban, unban behind an operator secret |
| A5e presence oracle | Unchanged (ids are not enumerable) |
| A6 updater | Fixed: signed manifests, channels, downgrade protection, publisher check, owner-run. A real update NOT VERIFIED |
| A7 CI | Written; not run on GitHub yet |
| A8 approve on timeout | Fixed: the countdown can only deny |
| A9 package contents | Fixed: allow-lists and a content gate on the engine folder and `app.asar` |
| A10 public brand assets | **Open**: a decision for the publisher |
| Dependencies | Fixed: `npm audit --omit=dev` reports 0 |
| Runtime integrity check at start | Not built |
| Controlled shutdown command | Not built |
| Uninstall does not unregister | Not built; `remote-unregister` exists for the owner to run first |
| Found during the work | The window asked the relay's `/health` every 30 seconds before consent: fixed. A flaky developer-gate test fixture: fixed |
