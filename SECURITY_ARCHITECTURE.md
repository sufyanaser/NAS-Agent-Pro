# NAS Agent Pro — Security Architecture (0.4.0)

What protects a user of the public edition, where each protection lives in the code, and what is not protected. Status words: **PASS** (tested), **NOT VERIFIED**, **BLOCKED**. Related: `DEVICE_IDENTITY.md` (identity and enrollment in detail), `PUBLIC_RELEASE_AUDIT.md` (what was found before this work), `RELEASE_VALIDATION.md` (test results).

## 1. Parts and trust boundaries

| Part | Runs where | Trusted with |
|---|---|---|
| Engine (daemon), `src/` | The user's PC, as the user, no elevation | The user's files inside the permitted folders; the device key |
| Window (Electron), `ui/` | The user's PC, separate process | Showing state and sending fixed, validated requests; it holds no key |
| Relay (Cloudflare Worker), `relay/` | The publisher's Cloudflare account | Public keys, OAuth grants, routing. No files, no tasks, no private key |
| ChatGPT / Claude connector | The AI provider | Only what a grant the PC's owner approved allows |
| Installer and updater | The user's PC | Replacing program files; never data, settings or the identity |

Boundaries: the engine decides what is permitted, whatever a connector asks. The relay only forwards. The loopback MCP endpoint is never published. The window's renderer has no Node access and can send only the requests listed in `ui/shared/`.

## 2. No embedded secrets — PASS

- The installer carries the relay's address and nothing else about it. `scripts/build-installer.mjs` records `embeddedCredentials: "none"`; CI fails if it does not.
- The package is assembled from allow-lists (4 scripts, 3 user documents; the audit, this document, the identity design, the changelog and the publisher's test records stay in the repository), and `scripts/release-kit/content-gate.mjs` refuses credential-like file names, an enrollment key, a private key block, a device key file, and paths of the build PC, in the engine folder and in the text inside `app.asar`.
- `scripts/secret-scan.mjs` scans tracked files and all Git history in CI.
- Not in any package, repository or CI: the code-signing key (Windows certificate store on the signing PC), the update key (DPAPI-wrapped file on the signing PC), the relay's operator token, Cloudflare credentials.

## 3. Device identity and enrollment — PASS locally, deployment BLOCKED

Summary; details in `DEVICE_IDENTITY.md`.

- Each install makes an Ed25519 key pair at first start. The private key is wrapped with Windows DPAPI for the current user. The device id is derived from the public key.
- The relay is contacted by nothing (engine, command line or window) until the owner links the PC and confirms in a native dialog.
- Enrollment is a signed answer to a one-use challenge. Every later request is signed over the relay's origin, the method, the path, a timestamp, a one-use nonce and the body hash.
- Rotation, self-removal, operator removal with ban, owner-run identity reset.

## 4. Multi-user and multi-device isolation — PASS in workerd, NOT VERIFIED on a deployed relay

The relay has no user accounts. Its tenant is the device.

- A grant is created for the device whose owner typed the approval code into the app on that PC, and is checked on every call. A token approved on device A is routed only to A's tunnel (tests: legacy suite 50, key-pair suite 53).
- Each device has its own Durable Object for its tunnel, its revocation cutoff and its nonces. Rate-limit counters and challenges live in another object, apart from the hub that holds OAuth records.
- One device cannot sign as another, read another's status, rotate another's key or approve with another's identity.
- Limits one tenant cannot use against the rest: wrong approval codes are counted per device; enrollment is limited per network (IPv4 address or IPv6 /64) and overall; a full relay evicts idle enrollments, never a linked device.
- Shared by all tenants, by design: the hub object (OAuth records, pending approvals, the device registry). It is a single point of load.

Residual risk: a distributed flood can hold the relay-wide enrollment cap and delay new users. Who the person behind a device is, is known only to the AI provider whose account was linked.

## 5. Permissions and approvals — PASS (unit and UI tests)

- Default deny. A new install permits files in two folders it created, kinds `verify_file` and `copy_file`, sessions and memory. Shell, browser, desktop control, bridge and Git are off.
- No elevation: `asInvoker` manifest, per-user install, no service.
- Every path is checked against the permitted roots; the state folder, the settings file, credentials and the identity are never readable or writable by a job, a session, a hosted tool or a remote client (`src/path-guard.ts`, `src/policy.ts`).
- Sensitive operations wait for the owner in the approval window. Only the owner's click approves. A request left undecided expires (15 minutes) or, if the owner turned the countdown on, is denied after 30 seconds. Time running out never approves; the setting that allowed it up to 0.3.x is gone, and a saved "approve" choice is switched off on load.
- The approval window is a separate process window; a connector cannot hide it or answer it.
- Developer Mode is off by default, switched on only at the PC with a native folder choice and confirmation, limited to that folder and to a fixed list of reasons, and expires by itself.
- The owner can stop everything at once: the halt switch, the desktop emergency stop, **Unlink this PC**, revoking grants, `remote-unregister`.
- Audit: every job, approval, Developer Mode run and stop is recorded in the ledger and in `logs\activity\`. The logs are local files; they are not tamper-proof against the Windows user who owns them.

## 6. Updates — PASS (unit tests), a real update NOT VERIFIED

`src/updater.ts`. An update is accepted only when:

1. its manifest has an Ed25519 signature by a pinned update key (`src/update-keys.ts`) over the manifest's exact bytes;
2. it names this product and the channel this copy was built for (`stable`, `beta`, `developer`; fixed in `VERSION.json` at build time; a copy that names none is `developer`);
3. its version is higher than the installed one;
4. the downloaded installer has the size and SHA-256 the signed manifest states;
5. the installer's Authenticode signer is a pinned publisher certificate and Windows does not report the file as altered.

A SHA-256 published beside a file is not trusted by itself. An unsigned manifest is ignored. A developer build is never offered to a Stable copy. Checking and applying are owner-run commands; nothing updates by itself. A failed install is rolled back by the installer and counted; the same release is tried twice at most.

The update key exists only on the signing PC (`%LOCALAPPDATA%\NAS CodeWorks\signing\update-signing-key.json`, DPAPI-wrapped). CI builds are unsigned and belong to the developer channel.

## 7. Supply chain and build — PASS locally, CI NOT VERIFIED

- Locked dependencies (`npm ci`); `npm audit --omit=dev` reports 0 in the three packages.
- The build refuses a dirty tree, stale outputs, and a package whose contents do not match HEAD.
- `.github/workflows/ci.yml`: secret scan, dependency audit, content gate, lint, typecheck, tests (engine, relay in workerd, window), production build, unsigned installer, artifact verification. It has not run on GitHub yet.
- Brand files are copied with pinned hashes.

## 8. What is not protected

| Gap | Effect | Status |
|---|---|---|
| A program already running as the same Windows user | Can ask Windows to unwrap the device key, read the settings, and act as the user | Inherent without a hardware-bound key; not addressed |
| Self-signed publisher certificate | SmartScreen warns; the publisher is recognised by pinned thumbprint, not by a public authority | A public code-signing certificate is a purchase |
| DPAPI through Windows PowerShell | Fails under Constrained Language Mode or a policy that blocks PowerShell; the link then stays off | NOT VERIFIED on such a PC |
| The relay is one service on one account | If it is down or closed, linked PCs lose remote access (local use is unaffected) | Operating decision |
| Legacy enrollment key | Public (shipped in earlier installers) | Open until the operator deletes `ENROLL_KEY_SHA256` |
| Token devices from 0.2.x–0.3.x | Still use a bearer token; not moved to key pairs | Not built |
| No automatic update check | A user who never runs `update-check` stays on an old version | Not built |
| Two Windows users on one PC | The scheduled task has one fixed name (`NASAgentPro-Daemon`) and the engine one fixed port (4405), both machine-wide. A second user is expected to fail to register the task or to bind the port while the first user's engine runs. By code reading; not run | FAIL (expected). One user per PC until the task name and the port are made per user |
| Uninstall does not unregister | A removed PC stays registered until it is evicted or removed by the operator; run `remote-unregister` first | Not built |
