# NAS Agent Pro 0.3.2 — Rollback Plan

Written 2026-12-01 before the 0.3.2 upgrade and the connector cutover. Branch `fix/daemon-unification`. Supersedes the open items of `ROLLBACK-0.3.1.md`.

## 1. State before (read from this PC and the relay today)

| Item | Value |
|---|---|
| Installed daemon | PID 56392, port 4405, 0.3.1 (commit `f0409b3`), instance `b0b3db45-c330-41d3-870a-6cc8c729d52d`, `%LOCALAPPDATA%\Programs\NAS Agent Pro\runtime\node.exe`, registered on the relay with its own device id |
| Dev daemon | PID 61128, ports 4395/4396, `G:\PROJECTS\NAS Agent Pro\dist\src\cli.js daemon --config G:\PROJECTS\NAS Agent Pro\data\config.json`; serves the owner path (every ChatGPT/Claude connector and the 2NAS session) |
| Live Worker `nas-agent-relay` before this release | `5e5ab4f8-2a1b-4f7c-a70e-2f848cdf62af` (code of 2026-11-24 plus the `ENROLL_KEY_SHA256` secret change `a12842c8-1f4b-403f-a3e7-7d3c02c85d76`) |
| Live Worker after deploying the owner alias | `64f5d74c-dbbe-402e-92d6-b159fa4cd979` |
| Auto-update | Scheduled Task `NASAgentPro-AutoUpdate`, Disabled during the migration |
| 0.3.1 artifacts kept | `release\NAS-Agent-Pro-Setup-0.3.1.exe` (SHA-256 `b0e16cc6302ffb81d86c46b5f28446f57ef0246ac6dbfc86be88f3ad9bd73517`) |

## 2. How the cutover works, and why no connector is re-linked

The owner's connectors hold OAuth grants bound to the owner path. The relay now has an owner alias: `POST /device/alias` (owner token only) makes grants the owner already holds be served by a registered device. Nothing is re-authorized; the same tokens keep working. Device grants are never rerouted. The owner's own revoke still kills aliased grants. If the target device is offline, the owner PC answers and the reply header `x-nas-route: owner-fallback` says so.

Routes seen in the `x-nas-route` reply header: `owner` (no alias), `alias` (served by the installed device), `owner-fallback` (target offline), `device` (a device's own grant).

## 3. Rules

1. The dev daemon is stopped only after the installed 0.3.2 daemon has answered real calls through the owner path with `x-nas-route: alias` (and its `/health` instance id shows 0.3.2).
2. Never stop both daemons.
3. No push, merge or GitHub release before the field verification passes.
4. `NASAgentPro-AutoUpdate` is re-enabled only after its script and source were reviewed.

## 4. Procedures

R-A (connectors misbehave after the alias, no redeploy needed):

```
npm run cli -- remote-alias clear --config "G:\PROJECTS\NAS Agent Pro\data\config.json"
```

Owner grants return to the owner path at once (the dev daemon). Check with `remote-alias status`.

R-B (the Worker itself must go back): `npx wrangler rollback 5e5ab4f8-2a1b-4f7c-a70e-2f848cdf62af` from `relay\`. Do not roll back to `7e1697f5-0403-4157-b4d4-ceb4e275cd25`: it predates the enrollment secret and installed copies could not register.

R-C (installed 0.3.2 fails after the upgrade): the installer moves `app`/`runtime` to `.rollback` before extracting and restores them and the scheduled task on any failure. If 0.3.2 installed but misbehaves, run R-A first, then reinstall `NAS-Agent-Pro-Setup-0.3.1.exe`; data under the InstallDir is never touched by the installer.

R-D (dev daemon was already stopped and the installed one fails): start the recorded dev command or `schtasks /Run /TN NASAgentPro-Daemon`, then R-A.

R-E (data): no restore is expected. If a metadata difference is found in `data`, stop and ask the owner.
