# NAS Agent Pro — Device Identity and Enrollment (protocol `nas-agent.v2`)

Applies from version 0.4.0. Code: `src/device-identity.ts`, `src/enroll.ts`, `src/relay-client.ts`, `relay/src/device-auth.ts`, `relay/src/index.ts`.

Status on 2026-12-08: implemented and tested locally (unit tests and the relay inside workerd). **Not deployed.** The live relay still runs the earlier code, so an installed 0.4.0 copy cannot enroll until the owner approves a deployment.

## 1. What changed

| | Up to 0.3.x | From 0.4.0 |
|---|---|---|
| What the installer carries | One enrollment key, the same in every copy | The relay's address only. No key, token or credential |
| What a device proves itself with | A 32-byte token in a plain file | Its own Ed25519 private key, wrapped by Windows DPAPI |
| What the relay stores | SHA-256 of the token | The public key |
| Registration | Anyone holding the shared key | Any install, by proving it holds its key; bounded by rate limits |
| When the relay first hears of a PC | At the first start | After the owner turns the remote link on |
| Replay of a captured request | Possible (the token is sent each time) | Refused (timestamp and one-use nonce) |
| Changing the credential | Not possible | Rotation, signed by the old key and proven by the new one |
| Removal by the operator | Not possible | `POST /admin/devices/remove` |

## 2. The identity on the PC

Created by the daemon on its first start, with no network use and no question to the user.

- **Key pair:** Ed25519, from Node's `crypto.generateKeyPairSync`.
- **Device id:** the first 32 hex characters of SHA-256 of the first public key. An id cannot be claimed without the key it came from. The id stays the same when the key is rotated.
- **File:** `device-identity.json` in the state folder (`%LOCALAPPDATA%\NAS Agent Pro\state` for an installed copy). It holds the device id, the public key, the wrapped private key, the protection name and the creation time.
- **Protection:** the private key (PKCS#8) is wrapped with DPAPI, scope `CurrentUser`, with a fixed entropy string. The file is useless on another PC or under another Windows account. The daemon calls DPAPI through Windows PowerShell with a fixed script; the key travels on standard input and output, never as an argument or a temporary file.
- **Never regenerated.** If the file exists and cannot be read, opened or matched to its public key, the daemon reports the error and leaves the remote link off. It does not make a new identity, because that would orphan the registration and every connector linked to it.
- **Upgrades:** the installer never touches the state folder, so the identity survives an upgrade. Uninstall keeps it unless the user asks to remove data.
- **Reach:** the state folder is outside every root a job, session, tool or remote client can read (`src/path-guard.ts`).

What DPAPI does and does not give: it stops the key file from being used after it is copied off the PC or read by another Windows user. It does not stop a program already running as the same Windows user from asking Windows to unwrap it. A hardware-bound key (TPM through CNG) would close that gap and is not implemented.

## 3. The owner's consent

`remote-link.json` in the state folder holds `{ "enabled": true | false }`. It is off until the owner turns it on at the PC:

```
cli.js remote-link on|off|status --config <config.json>
```

The running daemon rereads the switch every two seconds. On: it enrolls (if the relay does not know the key yet) and opens its tunnel. Off: it closes the tunnel, with no restart. No tool, script or connection can write the file. A missing or unreadable file means off.

The window's control for this switch is part of the first-run screen and is not built yet; until then the command above is the way.

## 4. Enrollment

```
device                                            relay
  POST /device/enroll/challenge { publicKey } -->   rate limit per source address
  <-- { nonce, expiresInSeconds: 120, origin }      stores nonce -> publicKey, one use
  POST /device/enroll { publicKey, nonce,
        signature } ------------------------->      removes the nonce (whatever happens next),
                                                    checks it was issued for this key,
                                                    verifies the signature, derives the id,
                                                    applies the limits, stores the public key
  <-- 201 { registered, deviceId, connectorUrl }
```

Signed text: `nas-agent.v2 enroll\n<relay origin>\n<nonce>\n<publicKey>`. The origin binds the answer to one relay.

Properties, each covered by `relay/test/e2e-keypair.mjs`:

- A challenge can be answered once. A wrong answer uses it up.
- A challenge issued for one key cannot enroll another.
- A signature made for another relay is refused.
- Enrolling the same key again answers 200 and counts against no limit.
- The device refuses a relay that enrolls its key under an id other than the derived one.

Limits (defaults; each is a Worker variable):

| Limit | Default | Variable |
|---|---|---|
| Challenges per source address | 30 in 10 minutes | — |
| New devices per source address | 5 per hour, 20 per day | `ENROLL_PER_IP_HOUR`, `ENROLL_PER_IP_DAY` |
| New devices, whole relay | 300 per hour | `ENROLL_GLOBAL_HOUR` |
| Devices, whole relay | 5000 | `MAX_DEVICES` |
| Enrollment switch | open | `OPEN_ENROLLMENT=off` closes it; enrolled devices keep working |

The source address is used only as a truncated hash, and the counters expire.

## 5. Every later request

Signed text: `nas-agent.v2 request\n<origin>\n<METHOD>\n<path>\n<deviceId>\n<timestamp ms>\n<nonce>\n<sha256 of body>`.

- HTTPS calls carry `x-nas-device`, `x-nas-timestamp`, `x-nas-nonce`, `x-nas-signature`.
- The WebSocket cannot carry headers, so the same values travel as subprotocol entries: `nas-agent.v2`, `d.<id>`, `t.<ts>`, `n.<nonce>`, `s.<signature>`. Each connection attempt is signed afresh.
- The relay accepts a timestamp within 120 seconds of its clock and remembers each nonce for longer than that, in the device's own Durable Object. The nonce is recorded only after the signature verified, so an attacker cannot burn nonces.
- A bearer token is never accepted for a device that enrolled with a key.

Refused, each with a test: a replayed request, a stale timestamp, a signature for another path, a body changed after signing, device A signing as device B, an unenrolled key, a replayed WebSocket request.

## 6. Rotation and removal

- **Rotation** — `cli.js remote-rotate-key`. A new key is made and kept beside the current one. `POST /device/rotate` is signed by the current key and carries a proof signed by the new key (`nas-agent.v2 rotate\n<origin>\n<deviceId>\n<newPublicKey>`). The relay replaces the key and closes the device's tunnel. The PC replaces its key only after the relay answered. If the reply is lost, the next run asks the relay which key it knows and settles it. Grants made before the rotation keep working.
- **Leaving** — `cli.js remote-unregister`: the relay removes the device, its grants and its tokens; the link switch goes off; the local key is kept.
- **Operator** — `GET /admin/devices` lists ids, credential type and dates (no key material). `POST /admin/devices/remove { deviceId }` removes a device, its grants and its tunnel. Both need the operator token whose SHA-256 is the Worker secret `ADMIN_TOKEN_SHA256`; without that secret the endpoints answer 404. The token is in no installer and no repository. Failed attempts are throttled per source address.

## 7. Who owns a device

The relay has no user accounts. Its tenant is the device, and a key pair alone proves possession of a key, not who the person is.

Ownership is established at the moment a ChatGPT or Claude account is linked: the browser shows an eight-character code, and the code must be approved inside the app on the PC (a signed `POST /device/approve`). The grant is then bound to that device, and every call made with it is routed only to that device's tunnel. A person who cannot operate the PC cannot link an account to it.

Wrong codes are limited to five per device in ten minutes. The earlier relay-wide counter was removed: it let a handful of devices lock approvals for everyone, and with enrollment rate limited it adds nothing against a 40-bit code that lives ten minutes.

## 8. Installs made by earlier versions

| Install | Behaviour in 0.4.0 |
|---|---|
| The owner's own configuration (device token, no id file) | Unchanged |
| An installed 0.2.x–0.3.x copy (id file, token, `remote.enrollKey` in its config) | Keeps its token and keeps working while the relay accepts tokens. It is not moved to a key pair automatically |
| A new install | Key pair, link switch off |

`remote.enrollKey` is still read from an old configuration so that it loads, but no installer writes it and a key device never sends it. The legacy `POST /device/register` path stays in the relay and is closed as soon as the operator removes `ENROLL_KEY_SHA256`. It should be removed, because the key shipped in earlier installers is public (`PUBLIC_RELEASE_AUDIT.md`, A1).

## 9. Not done, not verified

| Item | Status |
|---|---|
| Deployment of the relay changes | BLOCKED (needs the owner's separate approval) |
| A real installed copy enrolling against a deployed relay | NOT VERIFIED |
| Two PCs with two accounts on a deployed relay | NOT VERIFIED (the protocol is covered in workerd) |
| The window's link switch and first-run screen | Not built |
| Moving legacy token devices to key pairs | Not built |
| Hardware-bound keys (TPM) | Not built |
| `OPEN_ENROLLMENT=off` and the 404 of `/admin/*` without the secret | NOT VERIFIED (code reading only) |
