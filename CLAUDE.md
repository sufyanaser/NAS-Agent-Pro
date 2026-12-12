# Claude project entry point

The canonical project is `G:\PROJECTS\NAS Agent Pro`. Read and follow `AGENTS.md` before changing anything. At the start of each task, read `PROJECT_STATUS.md` and the latest entries of `DEVELOPMENT_LOG.md`, then inspect Git status and the code. After each development or modification task, update both shared files with actual changes and check results. Keep Codex and Claude aligned through these tracked files; do not rely on chat history alone.

## Versioning & release governance

Follow [`RELEASE_POLICY.md`](RELEASE_POLICY.md) (single source of truth) and [`RELEASE_CHECKLIST.md`](RELEASE_CHECKLIST.md) for every version bump, release build, and distribution step:

- Root `package.json` is the canonical version source; verify parity across `ui/package.json`, `integrations/`, `CHANGELOG.md`, build metadata, and tags with `node scripts/check-version-sync.mjs`.
- Never reuse a published version number, replace published release assets in place, or ship untraceable/mismatched builds.
- Never push, tag, publish GitHub releases, update `channel-*` manifests, or deploy `relay/` without explicit owner approval.
