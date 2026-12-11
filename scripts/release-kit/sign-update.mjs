// Signs the update manifest of a release. Run on the owner's signing PC only; it is the one place the update key exists.
//
//   node scripts/release-kit/sign-update.mjs --init-key
//       Makes the Ed25519 update key once. The private half is wrapped with Windows DPAPI for the current Windows user and written to
//       %LOCALAPPDATA%\NAS CodeWorks\signing\update-signing-key.json, outside the repository. The public half and its id are printed;
//       they go into src/update-keys.ts. An existing key is never replaced.
//
//   node scripts/release-kit/sign-update.mjs --channel stable|beta|developer [--installer <Setup.exe>]
//       Writes release\channel-<name>\ with update-<name>.json, update-<name>.json.sig and a copy of the installer: the three files
//       to upload to the rolling release "channel-<name>". For stable and beta the installer must carry the pinned publisher
//       signature and its VERSION.json channel must match. The result is checked with the same code an installed copy runs.
//
// Needs the daemon build (npm run build): the DPAPI wrapper and the verifier are the daemon's own (dist/src).
// The key is never printed, never written inside the repository and never passed on a command line.
import { createHash, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const fail = (message) => { console.error(message); process.exit(1); };
const dist = async (name) => {
  const path = join(root, 'dist', 'src', name);
  if (!existsSync(path)) fail(`dist/src/${name} is missing: run "npm run build" first`);
  return import(pathToFileURL(path).href);
};

const keyDir = join(process.env.LOCALAPPDATA ?? fail('LOCALAPPDATA is not set'), 'NAS CodeWorks', 'signing');
const keyFile = process.env.NAS_UPDATE_KEY_FILE ?? join(keyDir, 'update-signing-key.json');
if (resolve(keyFile).toLowerCase().startsWith(root.toLowerCase())) fail('The update key must live outside the repository.');
const { dpapiProtector } = await dist('device-identity.js');
const idOf = (publicKey) => createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest('hex').slice(0, 16);

if (flag('--init-key')) {
  if (existsSync(keyFile)) {
    const known = JSON.parse(readFileSync(keyFile, 'utf8'));
    console.log(JSON.stringify({ state: 'kept', id: known.id, publicKey: known.publicKey, file: keyFile, note: 'the key already exists and was not changed' }, null, 2));
    process.exit(0);
  }
  const pair = generateKeyPairSync('ed25519');
  const publicKey = pair.publicKey.export({ format: 'jwk' }).x;
  const pkcs8 = pair.privateKey.export({ format: 'der', type: 'pkcs8' });
  mkdirSync(dirname(keyFile), { recursive: true });
  writeFileSync(keyFile, JSON.stringify({ version: 1, purpose: 'NAS Agent Pro update manifests', id: idOf(publicKey), publicKey,
    protectedPrivateKey: dpapiProtector().protect(pkcs8).toString('base64'), protection: 'dpapi-current-user', createdAt: new Date().toISOString() }, null, 2), { flag: 'wx' });
  pkcs8.fill(0);
  console.log(JSON.stringify({ state: 'created', id: idOf(publicKey), publicKey, file: keyFile,
    next: 'Add { id, publicKey } to UPDATE_KEYS in src/update-keys.ts. Back the key file up: without it no update can be signed for copies that pin this key.' }, null, 2));
  process.exit(0);
}

const channel = opt('--channel');
if (!['stable', 'beta', 'developer'].includes(channel)) fail('Usage: sign-update.mjs --init-key | --channel stable|beta|developer [--installer <Setup.exe>]');
if (!existsSync(keyFile)) fail(`No update key at ${keyFile}. Run this script with --init-key on the signing PC first.`);
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const installer = resolve(opt('--installer') ?? join(root, 'release', `NAS-Agent-Pro-Setup-${version}.exe`));
if (!existsSync(installer)) fail(`Installer not found: ${installer}`);
const named = /^NAS-Agent-Pro-Setup-(\d+\.\d+\.\d+)(?:-win-x64)?\.exe$/.exec(basename(installer));
if (!named) fail('The installer must be named NAS-Agent-Pro-Setup-<x.y.z>.exe or NAS-Agent-Pro-Setup-<x.y.z>-win-x64.exe');
const directReport = `${installer.slice(0, -4)}.build.json`;
const canonicalReport = join(dirname(installer), `NAS-Agent-Pro-Setup-${named[1]}.build.json`);
const report = existsSync(directReport) ? directReport : canonicalReport;
if (!existsSync(report)) fail(`The build report is missing: ${directReport}${directReport !== canonicalReport ? ` (also checked ${canonicalReport})` : ''}`);
const built = JSON.parse(readFileSync(report, 'utf8'));
if (built.version !== named[1]) fail(`The build report is for ${built.version}, the installer is ${named[1]}`);
if ((built.channel ?? 'developer') !== channel) fail(`This installer was built for the ${built.channel ?? 'developer'} channel, not ${channel}. Rebuild with --channel ${channel}.`);

const { checkPublisher, verifyManifest, decideUpdate } = await dist('updater.js');
const { UPDATE_KEYS } = await dist('update-keys.js');
const publisher = checkPublisher(installer);
if (channel !== 'developer' && !publisher.ok) fail(`A ${channel} release must carry the pinned publisher signature: ${publisher.reason}`);

const stored = JSON.parse(readFileSync(keyFile, 'utf8'));
if (!UPDATE_KEYS.some((key) => key.id === stored.id && key.publicKey === stored.publicKey)) {
  fail(`The update key on this PC (id ${stored.id}) is not in UPDATE_KEYS (src/update-keys.ts, then npm run build). Copies built from this source would refuse the manifest.`);
}
const bytesOfInstaller = readFileSync(installer);
const winArtifact = { name: basename(installer), size: statSync(installer).size, sha256: createHash('sha256').update(bytesOfInstaller).digest('hex') };
const artifacts = { 'win-x64': winArtifact };
const extraUploads = [];
for (const [flagName, platformKey] of [['--mac-arm64', 'mac-arm64'], ['--mac-x64', 'mac-x64']]) {
  const macPath = opt(flagName);
  if (!macPath) continue;
  const resolvedMac = resolve(macPath);
  if (!existsSync(resolvedMac)) fail(`${flagName} file not found: ${resolvedMac}`);
  const expectedMac = `NAS-Agent-Pro-${named[1]}-${platformKey}.dmg`;
  if (basename(resolvedMac) !== expectedMac) fail(`${flagName} file must be named ${expectedMac} (got ${basename(resolvedMac)})`);
  const macBytes = readFileSync(resolvedMac);
  artifacts[platformKey] = { name: basename(resolvedMac), size: statSync(resolvedMac).size, sha256: createHash('sha256').update(macBytes).digest('hex') };
  extraUploads.push(resolvedMac);
}
const notes = opt('--notes');
const manifest = { product: 'NAS Agent Pro', channel, version: named[1], commit: String(built.setup?.commit ?? 'unknown'), publishedAt: new Date().toISOString(), keyId: stored.id,
  installer: winArtifact, artifacts, ...(notes ? { releaseNotes: notes } : {}) };
const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
const pkcs8 = dpapiProtector().unprotect(Buffer.from(stored.protectedPrivateKey, 'base64'));
const signature = sign(null, bytes, createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' })).toString('base64url');
pkcs8.fill(0);

// Checked with the code an installed copy runs, against the keys this source pins: a manifest that would be refused is not written.
const verified = verifyManifest(bytes, signature);
const offered = decideUpdate(verified, { version: '0.0.0', channel });
if (!offered.update) fail(`The signed manifest would not be offered to an older copy on ${channel}: ${offered.reason}`);

const out = join(root, 'release', `channel-${channel}`);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, `update-${channel}.json`), bytes);
writeFileSync(join(out, `update-${channel}.json.sig`), signature);
copyFileSync(installer, join(out, basename(installer)));
for (const extra of extraUploads) copyFileSync(extra, join(out, basename(extra)));
console.log(JSON.stringify({ channel, version: verified.version, commit: verified.commit, keyId: stored.id, publisher: { status: publisher.status, pinned: publisher.ok },
  installer: verified.installer, artifacts: verified.artifacts, folder: out, upload: [`update-${channel}.json`, `update-${channel}.json.sig`, basename(installer), ...extraUploads.map((f) => basename(f))],
  note: `Upload these files to the rolling release "channel-${channel}". Nothing was uploaded by this script.` }, null, 2));
