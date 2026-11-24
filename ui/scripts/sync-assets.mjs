// Copies the official NASai brand assets into public/nasai/ unmodified and refuses to continue if any file differs from the pinned hash.
// The source (H:\Projects\NASai) is only read. The copies are build output and are not committed.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(process.env.NASAI_ASSETS ?? 'H:\\Projects\\NASai\\assets\\brand');
const target = resolve(here, '..', 'public', 'nasai');
// First 12 hex characters of SHA-256, from docs/ROADMAP.md (inspected 2026-11-24). The mono mark had no hash there; it is reported, not pinned.
const PINNED = {
  'nasai-mascot.png': 'a1d23d159ea7',
  'nasai-thinking.png': 'caf37506c9f5',
  'nasai-working.png': 'b581f44570de',
  'nasai-success.png': 'a2206e88db2a',
  'nasai-attention.png': 'd3dce3ef5142',
  'nasai-app-icon.png': '85d406b68606',
  'nasai-mark-mono.svg': null,
};

if (!existsSync(source)) { console.error(`NASai assets not found at ${source}. Set NASAI_ASSETS to the brand folder.`); process.exit(1); }
mkdirSync(target, { recursive: true });
let failed = false;
for (const [name, expected] of Object.entries(PINNED)) {
  const from = join(source, name);
  if (!existsSync(from)) { console.error(`MISSING ${name}`); failed = true; continue; }
  const hash = createHash('sha256').update(readFileSync(from)).digest('hex');
  if (expected && !hash.startsWith(expected)) { console.error(`CHANGED ${name}: ${hash.slice(0, 12)} is not the pinned ${expected}`); failed = true; continue; }
  copyFileSync(from, join(target, name));
  console.log(`ok ${name} ${hash.slice(0, 12)}${expected ? '' : ' (unpinned)'}`);
}
if (failed) process.exit(1);
