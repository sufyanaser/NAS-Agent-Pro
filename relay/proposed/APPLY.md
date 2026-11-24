# Applying the Durable Object OAuth store (proposal, not deployed)

Nothing here is part of the live Worker. `relay/tsconfig.json` includes only `src/**`, so these files are neither type-checked nor bundled.

Files:
- `oauth-store.ts` - `OAuthStore` (runs in the existing `DeviceTunnel` Durable Object over its SQLite storage) and `DurableKv` (handed to the library as `env.OAUTH_KV`).
- `index.patch` - the four edits to `relay/src/index.ts` (import, `durableKv` helper, constructor and `/kv` route in `DeviceTunnel`, wrapped default export). Checked with `git apply --check`; type-checked after applying to a scratch copy.
- `e2e-node.mjs` - offline test of the adapter under the real `@cloudflare/workers-oauth-provider`.
- `e2e-runtime.mjs` - test of the patched Worker inside workerd through `wrangler dev --local`: `node relay/proposed/e2e-runtime.mjs <origin> <device-token> [runs]` (11 checks; `--save`/`--check <file>` test persistence across a restart). Results are in `docs/OAUTH-INVESTIGATION.md` section 9.

No change to `wrangler.jsonc` is needed: the `v1` migration already declares `DeviceTunnel` as a SQLite class, and the KV binding can stay (it is simply no longer used by the library; remove it later).

## Apply (owner decision, then deploy by the owner)

```
cd relay
copy proposed\oauth-store.ts src\oauth-store.ts
git apply proposed\index.patch
npm run typecheck
node proposed\e2e-node.mjs            # 16 checks, offline
npx wrangler dev --local              # optional smoke test before deploying
```

Then the owner runs `npx wrangler deploy` and `node scripts/verify-remote.mjs data\config.json` / `node scripts/probe-oauth.mjs 20`.

## Cut-over effect

OAuth records move from KV to the Durable Object. Existing grants and registered clients in KV stop being visible: every connected client (ChatGPT, once added) must connect again once. At the time of writing nothing real is connected, so this is the cheapest moment to switch. Rollback is `git apply -R proposed\index.patch` plus a redeploy; records written to the Durable Object meanwhile are not visible to the old code.

## What it does not change

- A client that repeats `/token` with an authorization code that already succeeded still gets `invalid_grant` and loses the grant (the library's replay protection). That is by design, not a storage effect.
- The `revokedBefore` cutoff in the Durable Object stays as it is.
