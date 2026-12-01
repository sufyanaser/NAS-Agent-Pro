# NAS Agent Pro 0.3.3 — Rollback Plan

Written 2026-12-01 before upgrading the installed 0.3.2 to 0.3.3 (Permissions & Access). Branch `fix/daemon-unification`. Read together with `ROLLBACK-0.3.2.md` (relay alias, Worker versions).

## 1. State before the 0.3.3 upgrade

| Item | Value |
|---|---|
| Installed daemon | 0.3.2, commit `5b5ff3124f5cc6122aec64273e067e34e0fe9864`, instance `090a71ac-87e8-4d52-bd3e-e6121603a0a4`, port 4405, device id `be653c22d856d2a1afedf396fe382671` |
| Dev daemon | PID 61128, ports 4395/4396, still serves the owner path and the 2NAS session |
| Live Worker | `64f5d74c-dbbe-402e-92d6-b159fa4cd979`; roll-back target `5e5ab4f8-2a1b-4f7c-a70e-2f848cdf62af` (never `7e1697f5…`) |
| 0.3.2 installer kept | `release\NAS-Agent-Pro-Setup-0.3.2.exe`, SHA-256 `a0be27dc6d9becccb65a1544122619f04b7e8a23690a1a2c0d0f630826f18577` |
| 0.3.1 installer kept | `release\NAS-Agent-Pro-Setup-0.3.1.exe`, SHA-256 `b0e16cc6302ffb81d86c46b5f28446f57ef0246ac6dbfc86be88f3ad9bd73517` |

## 2. What 0.3.3 changes

The permission overlay (`permissions.json`, approved by the owner), the CLI `permissions` command, `/health.permissions`, and the Permissions & Access page. No relay change. `config.json` is not edited by it.

## 3. Rules

1. The dev daemon is stopped only after the installed daemon answered real calls through the owner path with `x-nas-route: alias`.
2. Never stop both daemons.
3. No push, merge or GitHub release before field verification passes.
4. Approved permissions apply after a daemon restart.

## 4. Procedures

R-P (permissions misbehave): in the app use Revoke on the Permissions & Access page, or run `permissions revoke` with the installed `cli.js` and its `config.json`, then restart the daemon. The daemon returns to `config.json`. History stays in `permissions.history/`.

R-A (connectors misbehave after the alias):

```
npm run cli -- remote-alias clear --config "G:\PROJECTS\NAS Agent Pro\data\config.json"
```

R-C (0.3.3 fails after the upgrade): the installer restores `app`/`runtime` and the scheduled task on failure. If it installed but misbehaves, run R-A, then reinstall `NAS-Agent-Pro-Setup-0.3.2.exe`. Data, `permissions.json` and its history are not touched by the installer; 0.3.2 ignores `permissions.json`, so it runs on `config.json` alone.

R-B (the Worker must go back): `npx wrangler rollback 5e5ab4f8-2a1b-4f7c-a70e-2f848cdf62af` from `relay\`.

R-D (dev daemon stopped and installed one fails): start the recorded dev command or `schtasks /Run /TN NASAgentPro-Daemon`, then R-A.
