// Makes the enrollment key that lets copies made by the installer register on the shared relay.
// The key is written to release/enroll.key (gitignored, mode 600) and is NEVER printed. Only its SHA-256 is printed: that is the value of the
// relay's ENROLL_KEY_SHA256 secret (the owner sets it himself: `cd relay` then `npx wrangler secret put ENROLL_KEY_SHA256`).
// Usage: node scripts/make-enroll-key.mjs [--rotate]      A second run keeps the existing key unless --rotate is given.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const file = join(root, 'release', 'enroll.key');
const rotate = process.argv.includes('--rotate');
mkdirSync(dirname(file), { recursive: true });
let state = 'kept';
if (!existsSync(file) || rotate) { writeFileSync(file, randomBytes(24).toString('base64url'), { mode: 0o600 }); state = existsSync(file) && rotate ? 'rotated' : 'created'; }
const key = readFileSync(file, 'utf8').trim();
if (!/^[A-Za-z0-9_-]{8,128}$/.test(key)) throw new Error('release/enroll.key is not a valid key; delete it and run this script again');
console.log(JSON.stringify({ state, file: 'release/enroll.key', ENROLL_KEY_SHA256: createHash('sha256').update(key).digest('hex') }));
