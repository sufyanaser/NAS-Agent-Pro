// Generates relay/src/portal-assets.ts from canonical, hash-verified NAS Agent Pro assets.
// Preserves the exact official app icon from ui/build/nas-agent-pro.ico (zero redrawing).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const root = resolve(import.meta.dirname, '..', '..');
const icoPath = join(root, 'ui', 'build', 'nas-agent-pro.ico');
const expectedIcoSha = '618d0c4db6642ada9099e630d991e4501509ec9a3799f67a13c6c19c2b9ce44a';
const icoBuf = readFileSync(icoPath);
const actualIcoSha = createHash('sha256').update(icoBuf).digest('hex');
if (actualIcoSha !== expectedIcoSha) {
  throw new Error(`Canonical ICO hash mismatch: expected ${expectedIcoSha}, got ${actualIcoSha}`);
}

// Parse exact PNG slices embedded in ui/build/nas-agent-pro.ico
const icoCount = icoBuf.readUInt16LE(4);
const slices = {};
for (let i = 0; i < icoCount; i += 1) {
  const e = 6 + i * 16;
  const w = icoBuf[e] || 256;
  const size = icoBuf.readUInt32LE(e + 8);
  const off = icoBuf.readUInt32LE(e + 12);
  slices[w] = icoBuf.subarray(off, off + size);
}
if (!slices[256] || !slices[48] || !slices[32]) throw new Error('Expected 256, 48, 32 PNG entries in canonical ICO');

// Compress real verified app screenshots & render deterministic 1200x630 OG share image using canonical 256px icon
const edgeCandidates = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];
const executablePath = edgeCandidates.find((p) => existsSync(p));
if (!executablePath) throw new Error('Edge/Chrome not found for asset preparation');

const proofEnSrc = join(root, '.claude', 'worktrees', 'daemon-unification', 'ui', '.verify', '20-connect-unlinked-en.png');
const proofArSrc = join(root, '.claude', 'worktrees', 'daemon-unification', 'ui', '.verify', '22-connect-unlinked-ar.png');
const proofEnB64 = readFileSync(proofEnSrc).toString('base64');
const proofArB64 = readFileSync(proofArSrc).toString('base64');
const icon256B64 = slices[256].toString('base64');

const browser = await chromium.launch({ executablePath, headless: true });
let ogPngBuf;
let proofEnWebpBuf;
let proofArWebpBuf;
try {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.setContent(`<!doctype html><html><body style="margin:0;width:1200px;height:630px;background:radial-gradient(ellipse 68% 72% at 80% 35%, rgba(45,212,191,0.16), transparent 65%), #090e15;color:#f1f5f9;font-family:'Segoe UI',system-ui,sans-serif;display:flex;align-items:center;padding:72px;box-sizing:border-box;gap:56px;position:relative;overflow:hidden;">
    <div style="flex:1;z-index:1;">
      <div style="display:inline-flex;align-items:center;gap:10px;padding:7px 14px;border-radius:999px;border:1px solid rgba(45,212,191,0.28);background:rgba(45,212,191,0.08);color:#5eead4;font-size:18px;font-weight:600;letter-spacing:.02em;margin-bottom:24px;">NAS Agent Pro · 2NAS</div>
      <div style="font-size:62px;font-weight:800;line-height:1.08;letter-spacing:-.03em;margin-bottom:20px;">Your AI, working<br><span style="color:#45e3d0;">in your workspace.</span></div>
      <div style="font-size:24px;line-height:1.45;color:#94a3b8;max-width:640px;">Local execution layer for ChatGPT &amp; Claude on Windows and macOS — independent per-device keys, scoped folders, approval-gated actions.</div>
      <div style="margin-top:34px;font-size:19px;color:#cbd5e1;font-family:Consolas,monospace;">https://agent.nascw.net · by NAS CodeWorks</div>
    </div>
    <div style="width:280px;height:280px;border-radius:52px;background:linear-gradient(145deg,#0f1c29,#08111b);border:1px solid rgba(69,227,208,0.26);box-shadow:0 30px 90px rgba(0,0,0,0.6),0 0 60px rgba(45,212,191,0.14);display:grid;place-items:center;flex:none;">
      <img src="data:image/png;base64,${icon256B64}" style="width:210px;height:210px;object-fit:contain;" />
    </div>
  </body></html>`);
  ogPngBuf = await page.screenshot({ type: 'png' });

  // Resize real app proof screenshots cleanly to crisp 960x600 JPEG (high quality, compact bundle)
  await page.setViewportSize({ width: 960, height: 600 });
  await page.setContent(`<!doctype html><html><body style="margin:0;background:#fff;"><img src="data:image/png;base64,${proofEnB64}" style="width:960px;height:600px;display:block;object-fit:cover;object-position:top left;"></body></html>`);
  proofEnWebpBuf = await page.screenshot({ type: 'jpeg', quality: 84 });

  await page.setContent(`<!doctype html><html><body style="margin:0;background:#fff;"><img src="data:image/png;base64,${proofArB64}" style="width:960px;height:600px;display:block;object-fit:cover;object-position:top right;"></body></html>`);
  proofArWebpBuf = await page.screenshot({ type: 'jpeg', quality: 84 });
  await ctx.close();
} finally {
  await browser.close();
}

const gsapPath = join(root, 'ui', 'node_modules', 'gsap', 'dist', 'gsap.min.js');
const gsapText = readFileSync(gsapPath, 'utf8');

const outPath = join(root, 'relay', 'src', 'portal-assets.ts');
const ts = `// Auto-generated by relay/scripts/sync-portal-assets.mjs — DO NOT hand-edit.
// Canonical icon provenance: ui/build/nas-agent-pro.ico (commit 37c042a, SHA-256 ${actualIcoSha})
// Real UI proof provenance: ui/.verify/20-connect-unlinked-en.png & 22-connect-unlinked-ar.png (throwaway profile e86bd04f, no personal data)

const b64ToBytes = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

const ICO_B64 = ${JSON.stringify(icoBuf.toString('base64'))};
export const ICON_ICO = b64ToBytes(ICO_B64);

function icoPngSlice(sizePx: number): Uint8Array {
  const view = new DataView(ICON_ICO.buffer, ICON_ICO.byteOffset, ICON_ICO.byteLength);
  const count = view.getUint16(4, true);
  for (let i = 0; i < count; i += 1) {
    const e = 6 + i * 16;
    const w = ICON_ICO[e] || 256;
    if (w === sizePx) {
      const len = view.getUint32(e + 8, true);
      const off = view.getUint32(e + 12, true);
      return ICON_ICO.subarray(off, off + len);
    }
  }
  return ICON_ICO;
}

export const ICON_256_PNG = icoPngSlice(256);
export const ICON_48_PNG = icoPngSlice(48);
export const ICON_32_PNG = icoPngSlice(32);

export const OG_IMAGE_PNG = b64ToBytes(${JSON.stringify(ogPngBuf.toString('base64'))});
export const PROOF_EN_JPG = b64ToBytes(${JSON.stringify(proofEnWebpBuf.toString('base64'))});
export const PROOF_AR_JPG = b64ToBytes(${JSON.stringify(proofArWebpBuf.toString('base64'))});
export const GSAP_MIN_JS = ${JSON.stringify(gsapText)};
`;

writeFileSync(outPath, ts, 'utf8');
console.log(JSON.stringify({
  outPath,
  icoBytes: icoBuf.length,
  icoSha256: actualIcoSha,
  icon256Bytes: slices[256].length,
  icon48Bytes: slices[48].length,
  ogPngBytes: ogPngBuf.length,
  proofEnJpgBytes: proofEnWebpBuf.length,
  proofArJpgBytes: proofArWebpBuf.length,
  gsapBytes: gsapText.length,
  totalTsBytes: Buffer.byteLength(ts, 'utf8'),
}, null, 2));
