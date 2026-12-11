// Builds the distributable Windows release: a folder and a zip with
//   NAS Agent Pro.exe        launcher (starts the daemon if needed, then the window)
//   app\                      the desktop window packaged with Electron (NAS Agent Pro UI.exe) and the daemon in app\resources\daemon
//   runtime\node.exe          the Node runtime the daemon runs on (copied from the machine that builds)
//   data\config.example.json  template; the first run creates data\config.json from it
// Nothing is signed, published or installed. Run from the repository root on Windows:
//   node scripts/build-release.mjs [--out release] [--force] [--skip-build]
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { FORBIDDEN_NAME, buildContext, findDeveloperData, needlesFor, scanText } from './release-kit/content-gate.mjs';

const PACKAGER = '@electron/packager@19.0.5';
const CANONICAL_ICO_SHA256 = '618d0c4db6642ada9099e630d991e4501509ec9a3799f67a13c6c19c2b9ce44a';
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const root = resolve(import.meta.dirname, '..');
const ui = join(root, 'ui');
const outRoot = resolve(root, option('out', 'release'));
// The update channel this copy belongs to. It is fixed at build time and an installed copy never changes it: a Stable copy accepts
// only Stable manifests. The default is "developer", so a build nobody labelled can never pass for a Stable release.
const channel = option('channel', 'developer');
if (!['stable', 'beta', 'developer'].includes(channel)) { console.error('--channel must be stable, beta or developer'); process.exit(1); }
if (process.platform !== 'win32') { console.error('The release is built on Windows.'); process.exit(1); }

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
const commit = git('rev-parse', '--short', 'HEAD');
const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
const dirty = git('status', '--porcelain').split('\n').filter(Boolean).length;
const name = `NAS-Agent-Pro-${pkg.version}`;
const stage = join(outRoot, name);
const zip = join(outRoot, `${name}-win-x64.zip`);
const work = join(outRoot, `.build-${name}`);

const run = (command, a, cwd = root) => {
  console.log(`> ${command} ${a.join(' ')}`);
  const r = spawnSync(command, a, { cwd, stdio: 'inherit', shell: true });
  if (r.status !== 0) { console.error(`FAILED (${r.status}): ${command} ${a.join(' ')}`); process.exit(r.status ?? 1); }
};

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const fail = (title, problems) => {
  console.error(`RELEASE GATE FAILED: ${title}`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
};

// Stamps the UI renderer and the Electron main build with the commit and clean state they were built from.
function stampUiBuild() {
  const stamp = { commit: git('rev-parse', 'HEAD'), dirty: dirty > 0, builtAt: new Date().toISOString() };
  for (const dir of [join(ui, 'dist'), join(ui, 'dist-electron')]) writeFileSync(join(dir, 'build-stamp.json'), JSON.stringify(stamp, null, 2));
}

// Before packaging: the daemon, the renderer and the Electron main must all be built from the current clean HEAD.
function gateSources() {
  const head = git('rev-parse', 'HEAD');
  const problems = [];
  if (dirty > 0) problems.push(`the working tree has ${dirty} change(s); a release comes from a clean tree`);
  const daemonStamp = join(root, 'dist', 'build-info.json');
  if (!existsSync(daemonStamp)) problems.push('dist/build-info.json is missing: run "npm run build"');
  else {
    const b = readJson(daemonStamp);
    if (b.commit !== head) problems.push(`daemon built from ${b.commit}, HEAD is ${head}`);
    if (b.dirty) problems.push('daemon built from a dirty tree');
  }
  for (const [label, dir] of [['UI renderer', join(ui, 'dist')], ['UI Electron main', join(ui, 'dist-electron')]]) {
    const stampFile = join(dir, 'build-stamp.json');
    if (!existsSync(stampFile)) { problems.push(`${label} has no build stamp: run the UI build`); continue; }
    const s = readJson(stampFile);
    if (s.commit !== head) problems.push(`${label} built from ${s.commit}, HEAD is ${head}`);
    if (s.dirty) problems.push(`${label} built from a dirty tree`);
  }
  for (const file of ['electron/main.js', 'electron/permissions.js', 'electron/control-config.js', 'electron/desktop-api.js', 'electron/dev-mode.js']) {
    if (!existsSync(join(ui, 'dist-electron', file))) problems.push(`ui/dist-electron/${file} is missing`);
  }
  if (!existsSync(join(ui, 'dist', 'index.html'))) problems.push('ui/dist/index.html is missing');
  if (problems.length) fail('stale or inconsistent build outputs; the installer is not built', problems);
  console.log(`build gate: sources and outputs match HEAD ${head.slice(0, 7)}`);
}

// Before packaging: nothing that belongs to the build PC or its owner may travel in the daemon folder (scripts/release-kit/content-gate.mjs).
function gateIcon() {
  const icoPath = join(ui, 'build', 'nas-agent-pro.ico');
  if (!existsSync(icoPath)) fail('canonical Windows icon is missing', [icoPath]);
  const actual = createHash('sha256').update(readFileSync(icoPath)).digest('hex');
  if (actual !== CANONICAL_ICO_SHA256) {
    fail('canonical Windows icon hash mismatch (refusing to package a tampered or default icon)', [
      `file:     ${icoPath}`,
      `expected: ${CANONICAL_ICO_SHA256}`,
      `actual:   ${actual}`,
    ]);
  }
  console.log(`icon gate: ui/build/nas-agent-pro.ico matches canonical SHA-256 (${actual.slice(0, 12)}...)`);
}

function gateNoDeveloperData(dir) {
  const problems = findDeveloperData(dir, buildContext(root));
  if (problems.length) fail('developer data in the package; the installer is not built', problems);
  console.log('content gate: no credential file, enrollment key, private key or build-PC path in the daemon folder');
}

// The same check on the window's archive: every text file inside app.asar, read from the archive itself.
function gateAsarContent(asar) {
  const needles = needlesFor(buildContext(root));
  const problems = [];
  const visit = (node, path) => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      const full = path ? `${path}/${name}` : name;
      if (child.files) { if (name !== 'node_modules') visit(child, full); continue; }
      if (FORBIDDEN_NAME.test(name)) { problems.push(`app.asar/${full}: a credential or personal settings file`); continue; }
      if (child.unpacked || !/.(js|cjs|mjs|json|html|css|md|txt|map|svg|ps1|cs)$/i.test(name) || child.size > 8_000_000) continue;
      problems.push(...scanText(`app.asar/${full}`, asarText(asar, full) ?? '', needles));
    }
  };
  visit(asar.tree, '');
  return problems;
}

// Reads an asar archive's index and file contents directly from the archive.
function openAsar(path) {
  const fd = openSync(path, 'r');
  const pre = Buffer.alloc(16); readSync(fd, pre, 0, 16, 0);
  const jsonLen = pre.readUInt32LE(12);
  const header = Buffer.alloc(jsonLen); readSync(fd, header, 0, jsonLen, 16);
  // File data begins after the header pickle: 8 bytes of prefix plus the payload size stored at offset 4.
  const dataStart = 8 + pre.readUInt32LE(4);
  return { fd, tree: JSON.parse(header.toString('utf8')), dataStart };
}
function asarNode(asar, path) {
  let node = asar.tree;
  for (const part of path.split('/')) { node = node?.files?.[part]; if (!node) return undefined; }
  return node;
}
function asarText(asar, path) {
  const node = asarNode(asar, path);
  if (!node || node.files) return undefined;
  const buf = Buffer.alloc(node.size);
  readSync(asar.fd, buf, 0, node.size, asar.dataStart + Number(node.offset));
  return buf.toString('utf8');
}

// After packaging: the archive that will ship must contain the current build, its Permissions & Access screen, navigation, IPC and Developer Mode.
function gatePackage(packagedDir) {
  const head = git('rev-parse', 'HEAD');
  const problems = [];
  const asarPath = join(packagedDir, 'resources', 'app.asar');
  if (!existsSync(asarPath)) fail('the package has no app.asar', [asarPath]);
  const asar = openAsar(asarPath);
  try {
    const mustExist = ['dist-electron/electron/main.js', 'dist-electron/electron/permissions.js', 'dist-electron/electron/control-config.js', 'dist-electron/electron/dev-mode.js', 'dist-electron/electron/desktop-api.js', 'dist/index.html', 'dist-electron/build-stamp.json', 'dist/build-stamp.json'];
    for (const path of mustExist) if (!asarNode(asar, path)) problems.push(`app.asar has no ${path}`);
    if (problems.length === 0) {
      for (const stamp of ['dist-electron/build-stamp.json', 'dist/build-stamp.json']) {
        const s = JSON.parse(asarText(asar, stamp));
        if (s.commit !== head) problems.push(`app.asar ${stamp} says ${s.commit}, HEAD is ${head}`);
      }
      const main = asarText(asar, 'dist-electron/electron/main.js');
      for (const marker of ['permissionsSpec', 'controlConfigPath', 'devModeSpec']) if (!main.includes(marker)) problems.push(`main process lacks ${marker} (IPC or control path)`);
      const html = asarText(asar, 'dist/index.html');
      const script = (html.match(/assets\/(index-[^"']+\.js)/) ?? [])[1];
      if (!script) problems.push('renderer index.html names no bundle');
      else {
        const bundle = asarText(asar, `dist/assets/${script}`);
        // nav.permissions is the navigation entry's title key; it survives minification as a literal.
        for (const marker of ['permissions-status', 'Permissions & Access', 'nav.permissions']) if (!bundle.includes(marker)) problems.push(`renderer bundle lacks ${marker} (Permissions screen or navigation)`);
      }
    }
    problems.push(...gateAsarContent(asar));
  } finally { closeSync(asar.fd); }
  problems.push(...findDeveloperData(join(packagedDir, 'resources', 'daemon'), buildContext(root)));
  const daemonBuild = join(packagedDir, 'resources', 'daemon', 'dist', 'build-info.json');
  if (!existsSync(daemonBuild)) problems.push('packaged daemon has no build-info.json');
  else {
    const b = readJson(daemonBuild);
    if (b.commit !== head || b.dirty) problems.push(`packaged daemon built from ${b.commit} (dirty=${b.dirty}), HEAD is ${head}`);
  }
  if (problems.length) fail('the package does not contain the current build', problems);
  console.log('package gate: app.asar and daemon contents match HEAD; Permissions screen, navigation, IPC and Developer Mode present; no developer data in either');
}

for (const target of [stage, zip]) {
  if (existsSync(target)) {
    if (!flag('force')) { console.error(`${target} already exists. Choose another --out, or pass --force to replace this release folder only.`); process.exit(1); }
    rmSync(target, { recursive: true, force: true });
  }
}
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

if (!flag('skip-build')) {
  run('npm', ['run', 'build']);
  run('npm', ['--prefix', 'ui', 'run', 'build']);
  stampUiBuild();
}
// Build gate (before anything is packaged or signed): every output must come from the current clean HEAD. --skip-build reuses
// existing outputs, so it is only accepted when these stamps and files prove they match HEAD.
gateSources();
gateIcon();

// 1. daemon: compiled code, manifests, helper scripts, docs, production dependencies only
const daemon = join(work, 'daemon');
mkdirSync(join(daemon, 'dist'), { recursive: true });
cpSync(join(root, 'dist', 'src'), join(daemon, 'dist', 'src'), { recursive: true });
// The daemon reports this file as its build identity (src/build-info.ts); a package without it would answer "unknown".
if (!existsSync(join(root, 'dist', 'build-info.json'))) { console.error('dist/build-info.json is missing; run "npm run build" (do not use --skip-build before a build).'); process.exit(1); }
copyFileSync(join(root, 'dist', 'build-info.json'), join(daemon, 'dist', 'build-info.json'));
for (const file of ['package.json', 'package-lock.json']) copyFileSync(join(root, file), join(daemon, file));
// Allow-lists, not skip-lists: a file ships only when it is named here. Build tools, the installer's sources, the updater, the owner's
// operational records (rollback plans, deployment notes) and anything added later stay out unless someone adds them on purpose.
// Scripts: what the daemon runs at run time (src/computer-use.ts, src/desktop-host.ts and the two C# sources desktop-host.ps1 compiles).
const SHIPPED_SCRIPTS = ['computer-use.ps1', 'desktop-host.ps1', 'desktop-input.cs', 'desktop-uia.cs'];
// Documents: the ones that describe the product to its user. DESKTOP-CONTROL.md and RELIABILITY.md are the publisher's own test
// records (which applications were tried on which PC, what was not deployed) and stay in the repository with the rest.
const SHIPPED_DOCS = ['INTERACTIVE-TOOLS.md', 'PERMISSIONS.md'];
// From the repository root only the user's guide. The audit, the security architecture, the identity design, the changelog, the
// checklist and the validation report describe the publisher's own relay, keys and open work: they stay in the repository.
const SHIPPED_ROOT_DOCS = ['PUBLIC_INSTALLATION_GUIDE.md'];
mkdirSync(join(daemon, 'scripts'), { recursive: true });
mkdirSync(join(daemon, 'docs'), { recursive: true });
for (const [from, names] of [['scripts', SHIPPED_SCRIPTS], ['docs', SHIPPED_DOCS]]) {
  for (const name of names) {
    if (!existsSync(join(root, from, name))) fail('a file on the package allow-list is missing', [join(from, name)]);
    copyFileSync(join(root, from, name), join(daemon, from, name));
  }
}
for (const name of SHIPPED_ROOT_DOCS) {
  if (!existsSync(join(root, name))) fail('a file on the package allow-list is missing', [name]);
  copyFileSync(join(root, name), join(daemon, 'docs', name));
}
run('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], daemon);
gateNoDeveloperData(daemon);

// 2. desktop window packaged with Electron; the daemon travels inside it as resources\daemon (where the window looks for it)
const electronVersion = JSON.parse(readFileSync(join(ui, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
const ignore = ['^/src', '^/test', '^/scripts', '^/\\.verify', '^/tsconfig', '^/vite', '^/eslint', '^/index\\.html$', '^/install\\.log$', '^/package-lock\\.json$'];
run('npx', ['--yes', PACKAGER, `"${ui}"`, '"NAS Agent Pro UI"', '--platform=win32', '--arch=x64', `--electron-version=${electronVersion}`, `--out="${work}"`, '--overwrite', '--prune=true',
  `--icon="${join(ui, 'build', 'nas-agent-pro.ico')}"`, `--extra-resource="${daemon}"`, ...ignore.map((i) => `--ignore="${i}"`)]);
const packaged = join(work, 'NAS Agent Pro UI-win32-x64');
if (!existsSync(join(packaged, 'NAS Agent Pro UI.exe'))) { console.error('The packager did not produce NAS Agent Pro UI.exe'); process.exit(1); }
// Gate on the packaged contents themselves (app.asar entries read from its index, and the daemon folder), not on file names or VERSION.json.
gatePackage(packaged);

// 3. assemble
mkdirSync(stage, { recursive: true });
cpSync(packaged, join(stage, 'app'), { recursive: true });
mkdirSync(join(stage, 'runtime'), { recursive: true });
copyFileSync(process.execPath, join(stage, 'runtime', 'node.exe'));
mkdirSync(join(stage, 'data'), { recursive: true });
copyFileSync(join(root, 'config.example.json'), join(stage, 'data', 'config.example.json'));
const csc = join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
if (!existsSync(csc)) { console.error(`C# compiler not found at ${csc}`); process.exit(1); }
run(`"${csc}"`, ['/nologo', '/target:winexe', `/out:"${join(stage, 'NAS Agent Pro.exe')}"`, `/win32icon:"${join(ui, 'build', 'nas-agent-pro.ico')}"`,
  '/r:System.Windows.Forms.dll', '/r:System.Management.dll', `"${join(root, 'scripts', 'release-kit', 'launcher.cs')}"`]);

// One identity for the whole package: the window (VERSION.json) and the daemon (dist/build-info.json) must carry the same version and commit.
const daemonBuild = JSON.parse(readFileSync(join(daemon, 'dist', 'build-info.json'), 'utf8'));
if (daemonBuild.version !== pkg.version) { console.error(`dist/build-info.json says ${daemonBuild.version} but package.json says ${pkg.version}`); process.exit(1); }
const uiVersion = JSON.parse(readFileSync(join(ui, 'package.json'), 'utf8')).version;
if (uiVersion !== pkg.version) { console.error(`ui/package.json says ${uiVersion} but package.json says ${pkg.version}; keep them equal.`); process.exit(1); }
const fullCommit = git('rev-parse', 'HEAD');
if (daemonBuild.commit !== 'unknown' && !fullCommit.startsWith(daemonBuild.commit) && !daemonBuild.commit.startsWith(fullCommit)) { console.error(`the daemon was built from ${daemonBuild.commit} but HEAD is ${fullCommit}; rebuild.`); process.exit(1); }
const info = { name: 'NAS Agent Pro', version: pkg.version, channel, commit: fullCommit, commitShort: commit, branch, builtFromDirtyTree: dirty > 0, builtAt: new Date().toISOString(), node: process.version, electron: electronVersion, signed: false };
writeFileSync(join(stage, 'VERSION.json'), JSON.stringify(info, null, 2));
const readme = readFileSync(join(root, 'scripts', 'release-kit', 'README.release.md'), 'utf8').replaceAll('{{version}}', pkg.version).replaceAll('{{commit}}', commit).replaceAll('{{node}}', process.version).replaceAll('{{electron}}', electronVersion);
writeFileSync(join(stage, 'README.md'), readme);

// 4. checksums of everything, then the zip and its own checksum
const lines = [];
const walk = (dir) => { for (const entry of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, entry.name); if (entry.isDirectory()) walk(p); else lines.push(`${createHash('sha256').update(readFileSync(p)).digest('hex')} *${relative(stage, p).replaceAll('\\', '/')}`); } };
walk(stage);
writeFileSync(join(stage, 'SHA256SUMS.txt'), lines.sort((a, b) => a.slice(66).localeCompare(b.slice(66))).join('\n') + '\n');
run('powershell', ['-NoProfile', '-Command', `"Compress-Archive -Path '${stage}\\*' -DestinationPath '${zip}' -CompressionLevel Optimal"`]);
const zipHash = createHash('sha256').update(readFileSync(zip)).digest('hex');
writeFileSync(`${zip}.sha256`, `${zipHash} *${basename(zip)}\n`);
rmSync(work, { recursive: true, force: true });
console.log(JSON.stringify({ stage, zip, zipBytes: statSync(zip).size, zipSha256: zipHash, files: lines.length, ...info }, null, 2));
