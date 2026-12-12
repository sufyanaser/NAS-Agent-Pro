// Builds the signed, branded installer: release/NAS-Agent-Pro-Setup-<version>.exe (+ .sha256, + build report).
// Prerequisite: release/NAS-Agent-Pro-<version>/ from scripts/build-release.mjs (use --rebuild-release to make it first).
// Usage: node scripts/build-installer.mjs [--rebuild-release] [--allow-stale] [--channel stable|beta|developer] [--no-sign] [--no-timestamp] [--cert <thumbprint>]
// --channel is passed to build-release.mjs when the release folder is (re)built. A Stable or Beta build must be signed.
// Signing uses the certificate in Cert:\CurrentUser\My (subject CN=Sufyan Nasser Ali) through scripts/installer-kit/sign.ps1; no password or key file is read.
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = pkg.version;
const releaseDir = join(root, 'release');
const stage = join(releaseDir, `NAS-Agent-Pro-${version}`);
const work = join(releaseDir, '_installer-build');
const kit = join(root, 'scripts', 'installer-kit');
const CSC = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
const ICO = join(root, 'ui', 'build', 'nas-agent-pro.ico');
const CANONICAL_ICO_SHA256 = '618d0c4db6642ada9099e630d991e4501509ec9a3799f67a13c6c19c2b9ce44a';
const CER = join(releaseDir, 'NAS-CodeWorks-Signing.cer');
const log = (m) => console.log(m);
const report = { version, steps: [] };

function run(cmd, a, o = {}) {
  const r = spawnSync(cmd, a, { encoding: 'utf8', maxBuffer: 1 << 28, ...o });
  if (r.status !== 0) throw new Error(`${cmd} failed (${r.status})\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
}

// A real zip (deflate, one disk) written by .NET. Paths are passed through environment variables, so no drive letter is parsed by a shell.
function zipFolder(folder, zipPath, includeBase) {
  rmSync(zipPath, { force: true });
  const script = "Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:ZIP_SRC, $env:ZIP_DST, [IO.Compression.CompressionLevel]::Optimal, $env:ZIP_BASE -eq '1')";
  run('powershell.exe', ['-NoProfile', '-Command', script], {
    env: { ...process.env, ZIP_SRC: folder, ZIP_DST: zipPath, ZIP_BASE: includeBase ? '1' : '0' },
  });
}
function sha256(file) { return createHash('sha256').update(readFileSync(file)).digest('hex'); }
function mb(file) { return (statSync(file).size / 1048576).toFixed(1) + ' MB'; }
function walk(dir, out = []) { for (const e of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, e.name); if (e.isDirectory()) walk(p, out); else out.push(p); } return out; }

// --sign-provider store (default) | artifact; --public-ca: the signing certificate chains to a public root (OV/EV or Artifact Signing).
// Then sign.ps1 must see a Valid signature, and the self-signed publisher.cer (and with it the installer's /trust option) is not embedded.
const signProvider = opt('--sign-provider') ?? 'store';
if (!['store', 'artifact'].includes(signProvider)) throw new Error('--sign-provider must be store or artifact');
const publicCa = flag('--public-ca') || signProvider === 'artifact';

function sign(files) {
  if (flag('--no-sign')) { report.steps.push({ sign: 'skipped', files }); return; }
  const a = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(kit, 'sign.ps1'), '-Files', files.join(';')];
  a.push('-Provider', signProvider);
  const t = opt('--cert'); if (t) a.push('-Thumbprint', t);
  if (publicCa) a.push('-RequireTrusted');
  if (flag('--no-timestamp')) a.push('-NoTimestamp');
  // Windows PowerShell 5.1 must load its own modules: a PSModulePath inherited from PowerShell 7 makes it load the 7.x
  // Microsoft.PowerShell.Security module, and then there is no Cert: drive and no certificate is found (same isolation as src/updater.ts).
  const winPs = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0');
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'psmodulepath')), PSModulePath: join(winPs, 'Modules') };
  const out = run(join(winPs, 'powershell.exe'), a, { env });
  out.split(/\r?\n/).filter(Boolean).forEach((l) => log('  ' + l));
  report.steps.push({ sign: out.trim().split(/\r?\n/) });
}

function csc(out, sources, { resources = [], target = 'winexe', icon = ICO } = {}) {
  const refs = ['System.dll', 'System.Core.dll', 'System.Drawing.dll', 'System.Windows.Forms.dll', 'System.Management.dll', 'System.IO.Compression.dll', 'System.IO.Compression.FileSystem.dll'];
  const a = ['/nologo', '/optimize+', '/codepage:65001', `/target:${target}`, `/out:${out}`, `/win32icon:${icon}`, `/win32manifest:${join(kit, 'app.manifest')}`, ...refs.map((r) => `/r:${r}`), ...resources.map(([f, n]) => `/resource:${f},${n}`), ...sources];
  run(CSC, a);
}

// 1. Staged release folder (the portable build) must exist.
if (flag('--rebuild-release') || !existsSync(stage)) {
  log('release folder missing or rebuild requested: running build-release.mjs');
  // No --skip-build: the release always builds the daemon and the UI from HEAD, and its gate refuses stale outputs.
  run('node', [join(root, 'scripts', 'build-release.mjs'), '--force', ...(opt('--channel') ? ['--channel', opt('--channel')] : [])], { cwd: root, stdio: 'inherit' });
}
if (!existsSync(join(stage, 'app', 'NAS Agent Pro UI.exe'))) throw new Error('staged release incomplete: ' + stage);
if (!publicCa && !existsSync(CER)) throw new Error('public certificate not found: ' + CER);
if (!existsSync(ICO)) throw new Error('canonical Windows icon not found: ' + ICO);
const icoHash = sha256(ICO);
if (icoHash !== CANONICAL_ICO_SHA256) {
  throw new Error(`canonical Windows icon hash mismatch for ${ICO}: expected ${CANONICAL_ICO_SHA256}, got ${icoHash}`);
}
// The channel and identity were fixed when the release folder was built. Refuse stale staged binaries unless --allow-stale is explicit.
const stagedVersionPath = join(stage, 'VERSION.json');
if (!existsSync(stagedVersionPath)) throw new Error('staged release is missing VERSION.json: ' + stagedVersionPath);
const stagedInfo = JSON.parse(readFileSync(stagedVersionPath, 'utf8'));
let headFull = null;
try { headFull = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(); } catch { /* git unavailable */ }
const staleProblems = [];
if (stagedInfo.version !== version) staleProblems.push(`stage/VERSION.json version is ${stagedInfo.version}, package.json is ${version}`);
if (headFull && stagedInfo.commit !== headFull) staleProblems.push(`stage/VERSION.json commit is ${stagedInfo.commit}, HEAD is ${headFull}`);
if (staleProblems.length > 0) {
  if (flag('--allow-stale')) log(`WARNING: proceeding with stale stage (--allow-stale): ${staleProblems.join('; ')}`);
  else throw new Error(`stale staged release (${staleProblems.join('; ')}); pass --rebuild-release (or --allow-stale to override)`);
}
const stagedChannel = stagedInfo.channel ?? 'developer';
if (opt('--channel') && opt('--channel') !== stagedChannel) throw new Error(`the release folder was built for the ${stagedChannel} channel; pass --rebuild-release to build it for ${opt('--channel')}`);
if (flag('--no-sign') && stagedChannel !== 'developer') throw new Error(`a ${stagedChannel} build must be signed; only the developer channel may be unsigned`);
report.channel = stagedChannel;
log(`channel: ${stagedChannel}`);

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

// 2. Launcher: recompile from source (it now understands /background), then sign the shipped binaries.
log('1/6 launcher + signing staged binaries');
const launcher = join(stage, 'NAS Agent Pro.exe');
csc(launcher, [join(root, 'scripts', 'release-kit', 'launcher.cs')], { icon: ICO });
sign([launcher, join(stage, 'app', 'NAS Agent Pro UI.exe')]);
// build-release.mjs stamps "signed": false because nothing is signed yet at that point. Once signing has succeeded (sign() throws otherwise) the
// stamp must say so, before the checksums and the zip are made, so the shipped VERSION.json matches the shipped binaries.
if (!flag('--no-sign')) {
  const versionFile = join(stage, 'VERSION.json');
  const info = JSON.parse(readFileSync(versionFile, 'utf8'));
  writeFileSync(versionFile, JSON.stringify({ ...info, signed: true, signedAt: new Date().toISOString() }, null, 2) + '\n');
}

// 3. Refresh checksums and the portable zip so they match the signed files.
log('2/6 checksums + portable zip');
const sums = walk(stage).filter((f) => !/SHA256SUMS\.txt$/i.test(f)).map((f) => `${sha256(f)}  ${relative(stage, f).replace(/\\/g, '/')}`).join('\n') + '\n';
writeFileSync(join(stage, 'SHA256SUMS.txt'), sums);
const portable = join(releaseDir, `NAS-Agent-Pro-${version}-win-x64.zip`);
rmSync(portable, { force: true });
// Zip files are written by .NET (ZipFile). bsdtar wrote a tar stream named .zip, which the installer cannot read.
zipFolder(stage, portable, true);
writeFileSync(portable + '.sha256', `${sha256(portable)}  ${portable.split('\\').pop()}\n`);
report.portable = { file: portable, size: mb(portable) };

// 4. Installer payload = the staged folder content at the zip root.
log('3/6 payload');
const payload = join(work, 'payload.zip');
zipFolder(stage, payload, false);
report.payload = mb(payload);

// 5. Build constants + logo (256 px PNG inside the .ico).
let commit = 'unknown';
try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(); } catch { /* no git: the commit stays unknown */ }
// The installer carries the relay's address and nothing else about it: no enrollment key, no token, no credential of any kind. Each
// installed copy makes its own key pair on its own PC (src/device-identity.ts) and enrolls with it after its owner agrees.
const relayUrl = (process.env.NAS_RELAY_URL ?? 'https://agent.nascw.net').replace(/\/+$/, '');
if (!/^https:\/\/[a-z0-9.-]+$/i.test(relayUrl)) throw new Error('NAS_RELAY_URL must be a bare https origin');
report.enrollment = { relay: relayUrl, embeddedCredentials: 'none' };
log(`relay ${relayUrl}; no credential is embedded`);
writeFileSync(join(work, 'Build.g.cs'), `namespace NasKit { static class Build { public const string Version = "${version}"; public const string Commit = "${commit}"; public const string RelayUrl = "${relayUrl}"; } }\n`, 'utf8');
const ico = readFileSync(ICO); let png;
for (let i = 0; i < ico.readUInt16LE(4); i++) { const e = 6 + i * 16; const w = ico[e] || 256; if (w === 256) png = ico.subarray(ico.readUInt32LE(e + 12), ico.readUInt32LE(e + 12) + ico.readUInt32LE(e + 8)); }
if (!png) throw new Error('no 256 px image in ico');
writeFileSync(join(work, 'logo.png'), png);

// 6. Uninstall.exe, then Setup.exe with everything embedded.
log('4/6 Uninstall.exe');
const common = [join(kit, 'Ui.cs'), join(kit, 'Common.cs'), join(work, 'Build.g.cs')];
const uninstall = join(work, 'Uninstall.exe');
csc(uninstall, [...common, join(kit, 'Uninstall.cs')], { resources: [[join(work, 'logo.png'), 'logo.png']] });
sign([uninstall]);

log('5/6 Setup.exe');
const setup = join(releaseDir, `NAS-Agent-Pro-Setup-${version}.exe`);
csc(setup, [...common, join(kit, 'Setup.cs')], { resources: [[payload, 'payload.zip'], [uninstall, 'uninstall.exe'], [join(work, 'logo.png'), 'logo.png'], ...(publicCa ? [] : [[CER, 'publisher.cer']])] });
log('6/6 signing Setup.exe');
sign([setup]);
const setupHash = sha256(setup);
writeFileSync(setup + '.sha256', `${setupHash}  ${setup.split('\\').pop()}\n`);
const winNamed = join(releaseDir, `NAS-Agent-Pro-Setup-${version}-win-x64.exe`);
copyFileSync(setup, winNamed);
writeFileSync(winNamed + '.sha256', `${setupHash}  ${winNamed.split('\\').pop()}\n`);

report.setup = { file: setup, winFile: winNamed, size: mb(setup), sha256: setupHash, commit };
writeFileSync(join(releaseDir, `NAS-Agent-Pro-Setup-${version}.build.json`), JSON.stringify(report, null, 2));
log(`\nSetup: ${setup} (${mb(setup)})\nsha256: ${report.setup.sha256}`);
