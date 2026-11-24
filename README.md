# NAS Agent Pro — Phase 01

Local Windows oriented Node.js/TypeScript foundation. The daemon stores jobs in SQLite and executes only `verify_file` and `copy_file`. It has no shell, elevated privilege, network listener, AI adapter, browser control, or desktop control.

## Setup

Requires Node.js 24 or newer.

1. Run `npm ci`, `npm run build`, `npm run lint`, and `npm test`.
2. Copy `config.example.json` to a private location. Replace its absolute paths with existing directories you authorize. Keep `stateDir` outside all write roots.
3. Run `npm run daemon -- --config C:\path\to\config.json` in a persistent terminal or a Windows service wrapper under your normal user account.
4. In another terminal, run `npm run cli -- submit '{"kind":"verify_file","source":"C:\\authorized\\file.txt"}' --config C:\path\to\config.json`.
5. Use `status <id>`, `list`, `events [id]`, `cancel <id>`, `halt`, and `resume` with the same `--config` argument.

`copy_file` also requires an absolute `destination` in a write root, a pre-existing destination directory, and a destination file that does not already exist. Both jobs may set `expectedSha256`. The daemon checks copied bytes against the source hash before publishing the destination. Jobs left `running` after an interruption return to the queue on restart. A persistent halt switch prevents new claims and aborts the active job. Job details, status, attempts, verification results, and audit events live in `stateDir/ledger.db`.

Access to the config and state directory is controlled by the local Windows user account. Keep them private. Phase 01 does not expose a remote API.
