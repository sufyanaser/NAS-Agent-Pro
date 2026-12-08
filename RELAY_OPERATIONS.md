# NAS Agent Pro — Relay Operations

What running the relay for public users means: what it is, what the operator is responsible for, what it costs to run, and its limits. Written from the code in `relay/` on 2026-12-08. **Prices are not quoted here**: they change, and they must be read from Cloudflare's own pricing pages by the operator before opening the relay to the public.

Nothing in this document was deployed. The live relay still runs the earlier code.

## 1. What the relay is

One Cloudflare Worker (`relay/src/index.ts`, name `nas-agent-relay`) with one Durable Object class, `DeviceTunnel`, used under three kinds of names:

| Object name | Holds |
|---|---|
| `owner` (the hub) | OAuth records (clients, grants, codes, tokens) in the object's SQLite storage, pending approvals, the device registry, bans, the owner alias, and the owner PC's tunnel |
| one per device id | That device's WebSocket tunnel, its revocation cutoff, its used nonces |
| `limits` | Rate-limit counters and enrollment challenges |

It also has a KV namespace binding (`OAUTH_KV`) kept only as a rollback path; the OAuth library's storage calls are redirected to the hub object.

It forwards MCP requests from an authorized connector to the one PC the grant belongs to, over that PC's outbound WebSocket. It stores no files and runs no tasks.

## 2. What the operator is responsible for

| Area | Responsibility |
|---|---|
| Availability | A linked PC is reachable only while the Worker is. Local use of the program does not depend on it |
| Secrets | `DEVICE_TOKEN_SHA256` (the owner PC), `ADMIN_TOKEN_SHA256` (operator endpoints). Set with `wrangler secret put`; never in a repository, an installer or a chat. `ENROLL_KEY_SHA256` is legacy and should be deleted |
| Abuse | Watch enrollment volume; `OPEN_ENROLLMENT=off` closes new enrollments at once; `POST /admin/devices/remove` removes and bans a device |
| Deployment | `wrangler deploy` from `relay\`, after the tests in `relay/test` pass. Note the previous version for rollback (`wrangler deployments list`, `wrangler rollback`) |
| Data held about users | Per device: a public key, an id derived from it, creation and rotation times, whether it ever linked a connector. Per grant: the OAuth client's name, the redirect host, the approval time. Rate limiting keeps a truncated hash of the source network for the length of a window (pseudonymous). No file content is stored; requests and answers pass through memory |
| Logs | `observability.enabled` is on in `wrangler.jsonc`: Cloudflare keeps Worker logs according to the account's plan. The code logs one line for a rejected authorization request (reason and client id format, no personal data). Decide and state a retention period |
| Legal | If the relay is offered to the public, the operator is the party running a service that processes connection data. A privacy notice and terms are the operator's to write; none exist in this repository |
| Redirect allow-list | `ALLOWED_REDIRECT_HOSTS` decides which AI providers can link (currently `chatgpt.com`, `claude.ai`, and loopback for tests). Remove the loopback entries for a public relay unless they are needed |

## 3. What drives the cost

Read the current prices and free allowances for each of these on Cloudflare's pricing pages (Workers, Durable Objects, Workers KV, Logs). The code uses:

| Meter | What in this relay uses it |
|---|---|
| Worker requests | Every connector call to `/mcp`, every device call, every `/health` poll. A linked PC's window asks `/health` every 30 seconds while it is open |
| Durable Object requests | Each Worker request makes one or more calls into objects: the hub (OAuth, registry) and the device's object. An MCP call is at least: OAuth token check in the hub, registry check, the device's `/rpc` |
| Durable Object duration | The tunnel uses the WebSocket Hibernation API (`ctx.acceptWebSocket`), so an idle tunnel is not billed as running. An object is active while it handles a request or a message; an MCP call keeps the device's object busy until the PC answers (up to 25 seconds) |
| WebSocket messages | The engine sends a `ping` every 25 seconds per linked PC, and each MCP call is one message each way |
| Durable Object storage | SQLite rows in the hub (OAuth), key-value entries for devices, nonces (kept about five minutes), counters and challenges (swept hourly by an alarm) |
| KV | Not used in normal operation |

A rough way to size it before opening: (linked PCs) × (messages and requests per PC per day from the rows above) + (connector calls per day × 3 object calls). The keep-alive ping is the steady part: 3,456 messages per linked PC per day.

## 4. Limits in the code

| Limit | Value | Where |
|---|---|---|
| Devices on the relay | 5000 | `MAX_DEVICES` |
| New devices per network | 5 per hour, 20 per day | `ENROLL_PER_IP_HOUR`, `ENROLL_PER_IP_DAY` |
| New devices, whole relay | 300 per hour | `ENROLL_GLOBAL_HOUR` |
| Enrollment challenges per network | 30 in 10 minutes | code |
| Idle enrollment kept when the relay is full | 1 day | `IDLE_EVICT_MINUTES` |
| Wrong approval codes | 5 per device in 10 minutes | code |
| Failed operator logins per network | 10 in 10 minutes | code |
| MCP request body | 256,000 characters | code |
| Time for a PC to answer one call | 25 seconds, then 504 | code |
| Clock difference accepted on a signed request | 120 seconds | `relay/src/device-auth.ts` |
| Approval code lifetime | 10 minutes | code |

Platform limits (requests per day on the free plan, CPU time per request, storage per object, WebSocket message size) come from Cloudflare and are not set here. Check them against the sizing above.

## 5. Structural limits to know before going public

- **One hub object** holds every tenant's OAuth records and the registry. Durable Objects process one event at a time, so the hub is a throughput ceiling and a single point of failure. Sharding the OAuth store per device would remove it; it is not built.
- **The registry lists with a prefix scan** when it evicts or when the operator lists devices. Fine at thousands of devices; not designed for much more.
- **No per-account view.** The relay knows devices, not people. It cannot answer "which PCs belong to this person".
- **A distributed enrollment flood** can hold the relay-wide hourly cap and delay real users. Cloudflare's own rate-limiting rules or a challenge in front of `/device/enroll` are the operator's tools for that.
- **Self-hosting.** The relay address is a build constant (`NAS_RELAY_URL` in `scripts/build-installer.mjs`) and a setting (`remote.relayUrl`). Someone who wants their own relay can deploy `relay/` to their own account and build or configure with that address; there is no guide for it yet.

## 6. Before opening the relay to the public

1. Delete `ENROLL_KEY_SHA256`; set `ADMIN_TOKEN_SHA256`.
2. Read the pricing and platform limits; choose a plan; set a spending alert on the Cloudflare account.
3. Run `node test/run-e2e.mjs` in `relay\`; deploy; run the checks in `RELEASE_CHECKLIST.md`, part B.
4. Decide log retention and write a privacy notice.
5. Decide who answers abuse reports and how a user asks for a device to be removed.
