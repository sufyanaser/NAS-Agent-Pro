// The public halves of what an installed copy trusts for updates. Both lists hold public values only.
//
// UPDATE_KEYS: Ed25519 keys that may sign an update manifest. The private half is made and kept on the owner's signing PC by
// scripts/release-kit/sign-update.mjs (wrapped by Windows DPAPI, outside the repository) and is in no installer, no CI and no commit.
// To replace a key: add the new public key here, ship a release signed by the old key that carries the new list, then drop the old one.
//
// PINNED_PUBLISHERS: SHA-1 thumbprints of the code-signing certificates an installer may be signed with (the certificate is
// self-signed, so it is recognised by thumbprint and not by a chain to a public authority).

export interface UpdateKey {
  /** First 16 hex characters of the SHA-256 of the raw public key. A manifest names the key that signed it by this id. */
  id: string;
  /** Raw 32-byte Ed25519 public key, base64url. */
  publicKey: string;
}

export const UPDATE_KEYS: readonly UpdateKey[] = [
  // Made on the owner's signing PC on 2026-12-11 (scripts/release-kit/sign-update.mjs --init-key).
  { id: '040ba426e6d7ea37', publicKey: 'o3vF5pKq3JX1KbD_tZuCLv_qgQJfrby79F6ReNa7Lb8' },
  // Previous key from 2026-12-08 (retained for compatibility with local 0.4.0 builds).
  { id: '772a2216dedcd1ea', publicKey: '-QpTpzIGT4wGmjbXGOZGyUc4Rd93L88yWfXmQDrLfMw' },
];

export const PINNED_PUBLISHERS: readonly string[] = [
  'EFF3F5D5A663684C329A5355679DE66E12C0DF23', // CN=Sufyan Nasser Ali, O=NAS CodeWorks, C=IQ (valid to 2031-11-30)
];
