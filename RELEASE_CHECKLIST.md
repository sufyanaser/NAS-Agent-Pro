# NAS Agent Pro — Release Checklist

For a Stable release. Governing policy: [`RELEASE_POLICY.md`](RELEASE_POLICY.md) (Single Source of Truth for SemVer, version immutability, channels, automated release pipeline, PowerShell reporting, and authorization boundaries). Every step is done by the publisher on the signing PC unless it says otherwise. Nothing is pushed, published or deployed without the publisher's own decision. Mark each line PASS, FAIL, NOT VERIFIED or BLOCKED in `RELEASE_VALIDATION.md`; a release with a FAIL or an unexplained NOT VERIFIED in the gate section is not published.

## A. Once, before the first public release

| # | Step | Why |
|---|---|---|
| A1 | `cd relay` then `npx wrangler secret delete ENROLL_KEY_SHA256`. **Done on 2026-12-08** (live version `1d29445f`). Never roll the Worker back to a version from before that: versions carry their secrets | The legacy enrollment key is public (it shipped in the `v0.3.0` installer) |
| A2 | Remove or replace the installer asset of the `v0.3.0` GitHub release | It carries that key, and it may not install (bsdtar payload) |
| A3 | Set the operator secret: `npx wrangler secret put ADMIN_TOKEN_SHA256` with the SHA-256 of a long random token kept in a password manager | Enables `/admin/devices`; the token must never enter a repository or an installer |
| A4 | Back up `%LOCALAPPDATA%\NAS CodeWorks\signing\update-signing-key.json` and the code-signing certificate (`scripts/installer-kit/backup-signing-key.ps1`) to offline storage. The update key file opens only under this Windows account, so also keep a way to sign in to it, or plan a key replacement | Without the update key no update can be signed for copies that pin it |
| A5 | Decide whether the brand files may be public: the `brand-assets` release is downloadable by anyone because the repository is public | It is labelled "private" |
| A6 | Review the relay limits in `relay/wrangler.jsonc` (`MAX_DEVICES`, `ENROLL_PER_IP_HOUR`, `ENROLL_PER_IP_DAY`, `ENROLL_GLOBAL_HOUR`, `IDLE_EVICT_MINUTES`) and the Cloudflare plan's limits and cost | Open enrollment runs on the publisher's account |

## B. Relay deployment (separate approval each time)

| # | Step |
|---|---|
| B1 | `npm run build` in the repository root, then `node test/run-e2e.mjs` in `relay\`: all five suites pass |
| B2 | Note the live Worker version for rollback (`npx wrangler deployments list`) |
| B3 | `npx wrangler deploy` from `relay\` |
| B4 | The publisher's own connectors still work (owner path) |
| B5 | A 0.4.0 copy on a second PC or a second Windows account: link, enroll, add a connector, approve, one call succeeds |
| B6 | A second copy with a second account: its token never reaches the first PC |
| B7 | `GET /admin/devices` with the operator token lists both; remove one; it stops working |
| B8 | Rollback rehearsal: `npx wrangler rollback <version from B2>` is known to work |

## C. Every release

| # | Step |
|---|---|
| C1 | Work is merged into `develop`; the release branch is cut from it; the tree is clean |
| C2 | Version bumped per `RELEASE_POLICY.md` (never reuse a published version) in `package.json` (canonical), `ui/package.json`, integration manifests (`integrations/chatgpt/mcp-connector.json`, `integrations/claude/claude-connector.json`), and `CHANGELOG.md`; `node scripts/check-version-sync.mjs` passes |
| C3 | `npm ci`, `npm --prefix ui ci`, `npm --prefix relay ci` |
| C4 | `node scripts/secret-scan.mjs` is clean; `npm audit --omit=dev` reports no high or critical finding in the three packages |
| C5 | `npm run lint`, `npm run typecheck`, `npm test`; `npm --prefix ui run verify`; `npm --prefix relay run typecheck`; `node test/run-e2e.mjs` in `relay\` |
| C6 | CI is green for the commit (`ci.yml`) |
| C7 | `node scripts/build-installer.mjs --rebuild-release --channel stable` on the signing PC. The build gate, content gate and package gate must pass |
| C8 | The build report shows `channel: stable`, `embeddedCredentials: none`, four binaries SIGNED; `VERSION.json` shows `signed: true` and the commit of C1; `node scripts/check-version-sync.mjs --require-build-info --stage release\NAS-Agent-Pro-<version>` passes |
| C9 | `node scripts/release-kit/sign-update.mjs --channel stable` writes `release\channel-stable\` and verifies it |
| C10 | Install on a clean Windows PC or VM with no Node and no developer files: first start, identity made, link, connector, approval, one call, restart, identity unchanged |
| C11 | Upgrade from the previous Stable on that PC with `update-check` and `update-apply`: settings, data and identity kept; `VERSION.json` shows the new version |
| C12 | A manifest with a changed byte, an unsigned manifest and an installer with a changed byte are each refused on that PC |
| C13 | Uninstall: program and task removed; data kept; `remote-unregister` run first removes the device from the relay |
| C14 | `RELEASE_VALIDATION.md` filled with the actual results of C3 to C13 |

## D. Publishing (only after the publisher approves the readiness report)

| # | Step |
|---|---|
| D1 | Push the release branch; open a pull request into `develop`; no force push |
| D2 | Tag `v<version>` on the merged commit after `node scripts/check-version-sync.mjs --tag v<version>` passes (never reuse a published tag) |
| D3 | GitHub release `v<version>`: the installer and its `.sha256` |
| D4 | Rolling release `channel-stable`: `update-stable.json`, `update-stable.json.sig` and the installer, exactly as written by C9 |
| D5 | From an installed previous Stable: `update-check` reports the new version |

## E. If something goes wrong after publishing

| Situation | Action |
|---|---|
| A bad Stable release | Publish a higher version that fixes it. Copies refuse a lower version, so removing the release does not move anyone back |
| The update key is lost | Copies that pin only that key cannot be updated by the updater. Publish a new installer for manual install that pins a new key |
| The update key is exposed | Same as lost, at once; say so publicly, because a holder of the key can sign a manifest (the installer inside must still carry the pinned publisher signature) |
| The code-signing certificate is exposed | Issue a new one, pin its thumbprint in `src/update-keys.ts`, release, and remove the old thumbprint in the release after |
| The relay is abused | `OPEN_ENROLLMENT=off` stops new devices; `/admin/devices/remove` removes and bans one |
