# Contributing to NAS Agent Pro

The canonical repository lives at `G:\PROJECTS\NAS Agent Pro`. Follow [`AGENTS.md`](AGENTS.md) for engineering/security boundaries and [`RELEASE_POLICY.md`](RELEASE_POLICY.md) for all versioning and release rules.

## Workflow

1. Start from an up-to-date, clean working tree (`git status --short --branch`). Review `PROJECT_STATUS.md` and recent entries in `DEVELOPMENT_LOG.md`.
2. Make focused, minimal changes inside authorized scope. Do not weaken security boundaries (path guard, deny-by-default remote policy, no unrestricted shell, no embedded credentials).
3. Add or update automated tests covering every fix or new behavior.
4. Keep documentation, `DEVELOPMENT_LOG.md`, and `PROJECT_STATUS.md` updated with actual PASS/FAIL/NOT VERIFIED evidence.

## Mandatory Versioning & Release Governance

[`RELEASE_POLICY.md`](RELEASE_POLICY.md) is the **single source of truth** for versioning and releases. Key rules:

- **Every approved functional change or fix shipped to users requires a new SemVer version** (`PATCH`, `MINOR`, `MAJOR`, or pre-release `-alpha.N` / `-beta.N` / `-rc.N`).
- **Never reuse a published version number** or overwrite assets on an existing published GitHub Release.
- **Root `package.json` is the single source of version truth.** Keep `ui/package.json`, `integrations/chatgpt/mcp-connector.json`, `integrations/claude/claude-connector.json`, `CHANGELOG.md`, and build metadata synchronized.
- Follow [`RELEASE_CHECKLIST.md`](RELEASE_CHECKLIST.md) for every release and never push, tag, publish releases, upload signed channel manifests, or deploy `relay/` without explicit owner authorization.

## Required Pre-Submission Checks

Run the applicable gates and confirm every check passes before proposing a merge or release:

```powershell
node scripts/check-version-sync.mjs
node scripts/secret-scan.mjs
npm run lint
npm run typecheck
npm test
npm --prefix ui run verify
npm --prefix relay run typecheck
```

For staged release builds and CI tags, also verify:

```powershell
node scripts/check-version-sync.mjs --require-build-info --stage release\NAS-Agent-Pro-<version>
node scripts/check-version-sync.mjs --tag v<version>
```

## Secrets & Reporting

- Never commit, log, or print secrets (`data/*.token`, `data/config.json`, signing keys, Wrangler/GitHub tokens, or `ADMIN_TOKEN_SHA256`).
- Follow the PowerShell reporting standard in [`RELEASE_POLICY.md`](RELEASE_POLICY.md#9-powershell-reporting-standard) (`$env:TEMP`, `git status`, `=== End Report ===`, `Set-Clipboard`, zero secrets).
