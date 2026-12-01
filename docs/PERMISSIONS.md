# Permissions & Access

Since 0.3.3 the permission surface of NAS Agent Pro is managed from the app (Permissions & Access page) or from the CLI. Nobody edits `config.json` for permissions, and upgrades keep the approved permissions.

## What a policy covers

Only the permission surface: `readRoots`, `writeRoots`, `shell`, `commands`, `computerUse`, `bridge`, `remote.readRoots`, `remote.writeRoots`, `remote.allowedKinds`, `remote.interactive`, and the per-folder acknowledgements for broad folders.

Never covered, and never writable through this mechanism: secrets, the enrollment key, `relayUrl`, `stateDir`, `protectedPaths`, `mcpServers`, the approval settings. Those stay in `config.json`, which this feature never edits.

## Flow

1. A change is staged as a proposal (`permissions.proposed.json`). A proposal changes nothing that runs.
2. The owner reviews the diff and approves it. The approval is bound to the proposal's digest (SHA-256): a proposal that changed after review cannot be approved.
3. Approval writes `permissions.json` and a copy under `permissions.history/`. `loadConfig` merges the approved policy over `config.json` in memory.
4. The daemon applies it at its next start. The page says "restart pending" while the daemon's digest differs from the approved one. `/health` reports `permissions {source, digest, approvedAt, error}`.

Failure is closed: if the approved file is damaged or was edited by hand, the daemon uses `config.json` alone and reports `permissions.error`.

## In the app

- Add a folder: a native folder dialog opens in the main process. The page can never type or send a path to add.
- Broad folders (a drive root, a top-level folder, a folder holding agent state) need a separate native confirmation for that folder. A folder inside the agent's own state is always refused.
- Import an earlier policy: a native file dialog picks a `.json`. The import is staged as a proposal, never applied.
- Approve and Revoke are native confirmations that list the difference and the digest. Only the main window can start them.
- Developer Mode is a different switch (the footer): time-limited, for development scripts inside an authorized folder. It does not change permissions, and permissions do not turn it on.

## CLI

```
node dist/src/cli.js --config <config.json> permissions status
node dist/src/cli.js --config <config.json> permissions import <policy.json>
node dist/src/cli.js --config <config.json> permissions tool <sessions|memory|git|browser|computer|bridge|shell> on|off
node dist/src/cli.js --config <config.json> permissions root read|write add|remove <folder>
node dist/src/cli.js --config <config.json> permissions ack-broad <folder>
node dist/src/cli.js --config <config.json> permissions approve <digest>
node dist/src/cli.js --config <config.json> permissions discard
node dist/src/cli.js --config <config.json> permissions revoke
```

A session script run through the agent cannot call these commands or name the permission files (blocked by the shell classifier). Approval needs the owner at the CLI or in the app.

## Upgrades

The installer replaces `app` and `runtime` only. `config.json`, `permissions.json` and `permissions.history/` live in the data folder and are not touched, so an upgrade keeps the approved policy. If the new version cannot read the policy it fails closed to `config.json` and says so in `/health` and on the page.

## Revoke

Revoke in the app, or `permissions revoke`: removes `permissions.json`, returns to `config.json`, keeps the history. Restart the daemon to apply.
