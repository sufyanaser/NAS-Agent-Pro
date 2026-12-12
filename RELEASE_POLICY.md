# NAS Agent Pro — Versioning & Release Policy

This document is the **single source of truth** for versioning, build traceability, release packaging, digital signing, update channels, and distribution governance for **NAS Agent Pro** (`G:\PROJECTS\NAS Agent Pro`). It is binding on all contributors, maintainers, release operators, and AI coding agents.

---

## 1. Core Versioning Rule

Every approved bug fix, security patch, feature, or functional change shipped to users **MUST** produce a new, monotonically higher, traceable version and release package after passing all required quality gates.

A fix is not considered released until its version bump, changelog entry, quality gates, packaged artifacts, checksums, signatures (where required by channel), and provenance metadata are produced and verified.

---

## 2. Strict Prohibitions (Non-Negotiable)

The following actions are strictly forbidden:

1. **No version reuse:** Never reuse an already-published version number (e.g. `0.4.1`) for rebuilt or modified binaries, installers, or DMGs.
2. **No silent asset replacement:** Never overwrite, swap, or mutate assets on an existing published GitHub Release under the same tag (`vX.Y.Z`).
3. **No untraceable builds:** Every packaged binary and release archive must trace to a clean Git commit via `dist/build-info.json`, `ui/dist*/build-stamp.json`, and staged `VERSION.json`.
4. **No version drift:** Never ship mismatched versions across the daemon (`package.json`), desktop UI (`ui/package.json`), installer/DMG filenames, integration manifests (`integrations/`), `CHANGELOG.md`, build metadata, or Git release tag.
5. **No untested or unsigned `stable` builds:** Never publish a `stable` release from a dirty tree, with failed/skipped gates, or without both Authenticode binary signing and Ed25519 manifest signing.
6. **No credential leakage:** Never embed enrollment keys, device tokens, DPAPI keys, signing certificates, or build-machine private paths inside packages (`scripts/secret-scan.mjs` and `scripts/release-kit/content-gate.mjs` must pass).
7. **No unauthorized publishing:** Never push tags, publish GitHub Releases, update rolling `channel-*` manifests, or deploy Cloudflare Worker (`relay/`) changes without explicit owner/publisher approval.

---

## 3. Semantic Versioning & Pre-Release Policy

NAS Agent Pro follows **Semantic Versioning 2.0.0** (`MAJOR.MINOR.PATCH`):

| Bump Type | Example | When to Use |
|---|---|---|
| **PATCH** | `0.4.1` -> `0.4.2` | Bug fixes, security patches, reliability/UX fixes, dependency patches with full backward compatibility |
| **MINOR** | `0.4.2` -> `0.5.0` | New backward-compatible features, MCP tools, platform capabilities, or portal/updater enhancements |
| **MAJOR** | `0.5.0` -> `1.0.0` | Breaking architectural, protocol, configuration, or compatibility changes, or formal GA milestone |

### Pre-Release Tags

Pre-release builds use structured SemVer pre-release suffixes before promotion to a final release:

- **Alpha:** `0.4.2-alpha.1` — Early internal or developer-channel validation.
- **Beta:** `0.4.2-beta.1` — Opt-in beta-channel testing prior to release candidate freeze.
- **Release Candidate:** `0.4.2-rc.1` — Feature-frozen candidate undergoing final Stable qualification.

### Monotonicity & Rollback Rule

Installed copies enforce strictly increasing versions and refuse downgrades. If a published `stable` release contains a defect, **never delete or back-date the version**—publish a strictly higher version (e.g. `0.4.2` -> `0.4.3`) containing the fix.

---

## 4. Single Source of Version Truth

Root `package.json` (`"version"`) is the **canonical version source** for the entire repository.

The automated validator [`scripts/check-version-sync.mjs`](scripts/check-version-sync.mjs) enforces parity across every versioned artifact and exits non-zero on any mismatch:

| # | Target | Rule |
|---|---|---|
| 1 | `package.json` | Canonical valid SemVer (`X.Y.Z` or `X.Y.Z-(alpha\|beta\|rc).N`) |
| 2 | `ui/package.json` | Must equal root `package.json` `version` |
| 3 | `integrations/chatgpt/mcp-connector.json` | Must equal root version (when file exists) |
| 4 | `integrations/claude/claude-connector.json` | Must equal root version (when file exists) |
| 5 | `integrations/chatgpt/plugin.json` | `version` field must equal root version (when file and field exist) |
| 6 | `CHANGELOG.md` | Top version heading (e.g. `## 0.4.1 ...` or `## [0.4.1]`) must equal root version |
| 7 | `dist/build-info.json` | Must equal root version when built (mandatory with `--require-build-info`) |
| 8 | `release/<stage>/VERSION.json` | Must equal root version and match `HEAD` commit (when `--stage <dir>` is passed) |
| 9 | Git tag `vX.Y.Z` | Must equal `v<rootVersion>` (when `--tag <vX.Y.Z>` is passed in CI/release) |

### Validation Commands

```powershell
# Local pre-commit / pre-PR check
node scripts/check-version-sync.mjs

# After build (requires dist/build-info.json)
node scripts/check-version-sync.mjs --require-build-info

# Staged release verification
node scripts/check-version-sync.mjs --require-build-info --stage release\NAS-Agent-Pro-<version>

# CI / Git tag release gate
node scripts/check-version-sync.mjs --tag v<version>
```

---

## 5. Automated Release Pipeline

Every release follows this exact, ordered sequence from code change to controlled distribution:

```text
Fix
 -> Regression Tests
 -> Integration
 -> Version Bump
 -> Changelog
 -> Quality Gates
 -> Production Build
 -> Package Verification
 -> Digital Signing
 -> Git Tag
 -> GitHub Release
 -> Signed Update Manifest
 -> Website Update
 -> Controlled Distribution
```

### Stage Definitions & Repository Gates

1. **Fix:** Implement the approved fix/feature in the authorized workspace without weakening security boundaries.
2. **Regression Tests:** Add or update automated unit, integration, UI, or relay E2E tests covering the fix.
3. **Integration:** Merge verified work into the integration branch (`develop`) with a clean Git tree.
4. **Version Bump:** Increment root `package.json` per SemVer and synchronize `ui/package.json` and `integrations/*` manifests.
5. **Changelog:** Add the new version section at the top of `CHANGELOG.md` documenting user-visible changes, security fixes, and compatibility notes.
6. **Quality Gates:** All mandatory gates must pass with zero failures:
   - `node scripts/check-version-sync.mjs`
   - `node scripts/secret-scan.mjs --self-test` and `node scripts/secret-scan.mjs`
   - `node scripts/release-kit/content-gate.mjs --self-test`
   - `npm audit --omit=dev` (zero high/critical advisories across root, `ui/`, and `relay/`)
   - `npm run lint`, `npm run typecheck`, `npm test`
   - `npm --prefix ui run verify`
   - `npm --prefix relay run typecheck`, `npm --prefix relay run test:portal`, and `node test/run-e2e.mjs` (in `relay/`)
   - Green CI workflow (`.github/workflows/ci.yml`)
7. **Production Build:** Build clean-tree artifacts:
   - Windows (on the publisher's signing PC): `node scripts/build-installer.mjs --rebuild-release --channel <channel>` (enforces build gate, icon SHA-256 gate, content gate, and `app.asar` package gate).
   - macOS (via `.github/workflows/release.yml` or `scripts/build-macos.mjs` on macOS): ARM64 & Intel x64 DMGs.
8. **Package Verification:**
   - Run `node scripts/check-version-sync.mjs --require-build-info --stage release\NAS-Agent-Pro-<version>`.
   - Run `node scripts/verify-release.mjs` against the staged release.
   - Complete clean-PC / VM installation, linking, upgrade, tamper-rejection, and uninstall validation and record actual PASS/FAIL results in `RELEASE_VALIDATION.md` (see `RELEASE_CHECKLIST.md`).
9. **Digital Signing:**
   - Windows `beta` / `stable`: Authenticode-sign the four packaged binaries and installer using the pinned publisher certificate.
   - macOS `beta` / `stable`: require Developer ID signing, accepted notarization, a valid stapled ticket, and signature verification. Configure the protected `production-macos` CI environment before running the release workflow; unsigned/ad-hoc packages are developer artifacts only.
10. **Git Tag (owner-authorized):** Create annotated/release tag `v<version>` on the verified commit after `node scripts/check-version-sync.mjs --tag v<version>` passes.
11. **GitHub Release (owner-authorized):** Publish GitHub Release `v<version>` with verified installers, DMGs, and `.sha256` files (`.github/workflows/release.yml` attaches signed/notarized macOS DMGs only to an unpublished draft; published assets are immutable).
12. **Signed Update Manifest (owner-authorized):** Run `node scripts/release-kit/sign-update.mjs --channel <channel>` on the signing PC using the DPAPI-wrapped Ed25519 key pinned in `src/update-keys.ts`, and upload `update-<channel>.json`, `update-<channel>.json.sig`, and the installer to the rolling `channel-<channel>` release.
13. **Website Update (owner-authorized):** Verify `https://agent.nascw.net/downloads` and `https://agent.nascw.net/updates` reflect the newly published release and signed manifest; deploy `relay/` changes only with separate explicit approval.
14. **Controlled Distribution:** Verify `update-check` from an installed previous release on the target channel resolves the new version cleanly before announcing general availability.

---

## 6. Required Release Contents

Every public release (`v<version>`) and channel bundle must include:

- **Windows artifacts:**
  - `NAS-Agent-Pro-Setup-<version>.exe` (or `NAS-Agent-Pro-Setup-<version>-win-x64.exe`) + `.sha256`
  - Build report (`*.build.json`) confirming `channel`, `embeddedCredentials: none`, and signature state
- **macOS artifacts (when built for release):**
  - `NAS-Agent-Pro-<version>-mac-arm64.dmg` + `.sha256`
  - `NAS-Agent-Pro-<version>-mac-x64.dmg` + `.sha256`
- **In-package provenance (inside staged/installed bundle):**
  - `VERSION.json` (`version`, `channel`, `commit`, `signed`, `builtAt`)
  - `app/resources/daemon/dist/build-info.json` (matching `version` and `commit`)
  - `SHA256SUMS.txt`
- **Channel update bundle (`release/channel-<channel>/`):**
  - `update-<channel>.json`
  - `update-<channel>.json.sig` (verified against `UPDATE_KEYS` in `src/update-keys.ts`)
  - Matching signed installer artifact
- **Repository governance records:**
  - Updated `CHANGELOG.md`
  - Completed `RELEASE_VALIDATION.md` (with no unresolved `FAIL` or unexplained `NOT VERIFIED` in gate sections)

---

## 7. Update Channels

Channels are **fixed at build time**. An installed copy only accepts signed manifests matching its own channel and carrying a strictly higher SemVer version.

| Channel | Audience | Signing Requirement | Gate Requirement |
|---|---|---|---|
| `stable` | Production end users | Required: Authenticode (pinned thumbprint) + Ed25519 manifest signature | Clean commit, all automated gates PASS, clean-VM install & upgrade verified, owner approval |
| `beta` | Opt-in testers (`-beta.N`, `-rc.N`, or pre-stable) | Required: Authenticode + Ed25519 manifest signature | Clean commit, all automated gates PASS, owner approval |
| `developer` | Internal engineering & CI (`develop` branch) | Optional (unsigned builds allowed, clearly labelled `channel: developer`) | Automated CI gates PASS; never promoted to `stable` without a fresh Stable build & sign pass |

---

## 8. Authorization Boundary

- **Permitted autonomously (inside authorized workspaces):** Code fixes, tests, version-sync checks, local builds, local verification scripts, preparing `CHANGELOG.md`, `RELEASE_VALIDATION.md`, and staging release artifacts locally.
- **Requires explicit owner/publisher authorization every time:**
  - `git push` to any remote branch or tag
  - Creating/publishing GitHub Releases or modifying rolling `channel-*` releases
  - Deploying Cloudflare Workers (`relay/`) or changing production DNS/OAuth/redirect configuration
  - Signing production `stable` releases on the signing PC or rotating signing/update keys

---

## 9. PowerShell Reporting Standard

When producing release readiness, verification, or engineering handoff reports on Windows PowerShell:

1. **Write reports to `$env:TEMP`:** Store generated text/markdown reports under `$env:TEMP` (for example, `$env:TEMP\nas-release-report-<version>.txt`). Do not leave temporary report files untracked in the repository root.
2. **Include mandatory context:**
   - Timestamp, branch, `HEAD` commit SHA, and `git status --short --branch`
   - Output of `node scripts/check-version-sync.mjs`
   - Exact PASS / FAIL / NOT VERIFIED / BLOCKED status for every executed gate
   - Changed files and remaining blockers (if any)
3. **Standard end marker:** Every report MUST conclude with the exact line:
   ```text
   === End Report ===
   ```
4. **Clipboard handoff:** When handing a report to the owner, copy the finalized report content to the Windows clipboard using `Set-Clipboard` (e.g. `Get-Content -Raw $reportPath | Set-Clipboard`).
5. **Zero secrets:** Never print, log, write to `$env:TEMP`, or copy to clipboard any secret material (`data/*.token`, `data/config.json`, DPAPI keys, signing passwords/PFX files, Cloudflare/Wrangler tokens, GitHub tokens, or `ADMIN_TOKEN_SHA256`).

---

## Related Governance Files

- [`RELEASE_CHECKLIST.md`](RELEASE_CHECKLIST.md) — Step-by-step operational release checklist (`A` through `E`)
- [`AGENTS.md`](AGENTS.md) — Shared engineering rules and security boundaries for AI agents
- [`CLAUDE.md`](CLAUDE.md) — Claude project entry point
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — Contributor workflow and pre-submission requirements
- [`scripts/check-version-sync.mjs`](scripts/check-version-sync.mjs) — Automated Single Source of Version Truth gate
