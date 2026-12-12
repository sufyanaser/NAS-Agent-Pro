// Builds native macOS .app and .dmg packages (arm64 or x64) for NAS Agent Pro (2NAS).
// Runs on macOS (e.g. GitHub Actions macos-latest runner). Bundles the matching Node.js 24 darwin runtime, compiled daemon,
// Electron UI, and official unmodified NASai icon (.icns generated via sips + iconutil).
// Usage: node scripts/build-macos.mjs --arch arm64|x64 [--channel developer|beta|stable] [--out release] [--skip-build] [--allow-dirty]
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { chmodSync, closeSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readlinkSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { FORBIDDEN_NAME, buildContext, findDeveloperData, needlesFor, scanText } from './release-kit/content-gate.mjs';

const PACKAGER = '@electron/packager@19.0.5';
const CANONICAL_ICON_PNG_SHA256 = '85d406b6860631a39e8afb085a80fd63157deb5befac919780966a89f13c9712';
const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n, fallback) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };

const arch = opt('arch', process.arch === 'arm64' ? 'arm64' : 'x64');
if (!['arm64', 'x64'].includes(arch)) { console.error('--arch must be arm64 or x64'); process.exit(1); }
// Default is "developer" (matching build-release.mjs), so an unlabelled build can never pass for a Stable release.
const channel = opt('channel', 'developer');
if (!['stable', 'beta', 'developer'].includes(channel)) { console.error('--channel must be stable, beta or developer'); process.exit(1); }
if (process.platform !== 'darwin') { console.error('scripts/build-macos.mjs must run on macOS.'); process.exit(1); }

const root = resolve(import.meta.dirname, '..');
const ui = join(root, 'ui');
const outRoot = resolve(root, opt('out', 'release'));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
const commitFull = git('rev-parse', 'HEAD');
const commitShort = git('rev-parse', '--short', 'HEAD');
const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
const dirty = git('status', '--porcelain').split('\n').filter(Boolean).length;
const requireClean = channel === 'stable' || channel === 'beta';
if (requireClean && flag('allow-dirty')) { console.error('--allow-dirty is not permitted for stable or beta builds.'); process.exit(1); }
if (requireClean && (!process.env.APPLE_SIGNING_IDENTITY || !process.env.APPLE_NOTARY_PROFILE)) {
  console.error('Stable/Beta macOS packaging requires an installed Developer ID signing identity and an authenticated notarytool keychain profile (APPLE_SIGNING_IDENTITY, APPLE_NOTARY_PROFILE). No unsigned public package was created.');
  process.exit(1);
}

const run = (cmd, a, cwd = root) => {
  console.log(`> ${cmd} ${a.join(' ')}`);
  const r = spawnSync(cmd, a, { cwd, stdio: 'inherit' });
  if (r.status !== 0) { console.error(`FAILED (${r.status}): ${cmd} ${a.join(' ')}`); process.exit(r.status ?? 1); }
};

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const fail = (title, problems) => {
  console.error(`RELEASE GATE FAILED: ${title}`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
};

function auditBundleSymlinks(bundle) {
  const problems = [];
  const pending = [bundle];
  while (pending.length) {
    const folder = pending.pop();
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isSymbolicLink()) {
        const target = readlinkSync(path);
        const resolved = resolve(dirname(path), target);
        let exists = false;
        try { statSync(path); exists = true; } catch { /* dangling */ }
        const inside = resolved === bundle || resolved.startsWith(bundle + sep);
        console.log(`bundle symlink ${relative(bundle, path)} -> ${target} (resolvedInside=${inside}, exists=${exists})`);
        if (!inside || !exists) problems.push(`${relative(bundle, path)} -> ${target} (inside=${inside}, exists=${exists})`);
      } else if (entry.isDirectory()) pending.push(path);
    }
  }
  if (problems.length) fail('invalid symbolic link destinations in Electron bundle', problems);
}

// Runs the engine shipped inside the signed .app on its bundled runtime, with no Node.js from this machine on PATH and a
// throwaway profile, and checks it answers /health with this build's version and commit. Also resolves playwright-core from
// the bundled daemon (the package whose .bin links are not installed). Read-only on the bundle; nothing is written inside it.
async function smokeBundledEngine(bundle) {
  const res = join(bundle, 'Contents', 'Resources');
  const nodeBin = join(res, 'runtime', 'node');
  const daemonDir = join(res, 'daemon');
  const cli = join(daemonDir, 'dist', 'src', 'cli.js');
  const scratch = mkdtempSync(join(tmpdir(), 'nas-mac-smoke-'));
  const env = { PATH: '/usr/bin:/bin', HOME: scratch, TMPDIR: scratch, NAS_AGENT_INSTANCE_DIR: join(scratch, 'instance') };
  const problems = [];
  const resolved = spawnSync(nodeBin, ['--input-type=module', '-e', "await import('playwright-core'); console.log('ok')"], { cwd: daemonDir, env, encoding: 'utf8', timeout: 60_000 });
  if (resolved.status !== 0 || !resolved.stdout.includes('ok')) problems.push(`bundled daemon cannot load playwright-core: ${(resolved.stderr || resolved.error?.message || '').slice(-300)}`);
  const port = await new Promise((done) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => done(p)); }); });
  for (const dir of ['state', 'in', 'out', 'instance']) mkdirSync(join(scratch, dir), { recursive: true });
  const config = join(scratch, 'config.json');
  writeFileSync(config, JSON.stringify({ stateDir: join(scratch, 'state'), readRoots: [join(scratch, 'in')], writeRoots: [join(scratch, 'out')], mcpHttpPort: port, pollMs: 250,
    maxAttempts: 5, mcpServers: [], protectedPaths: [], shell: { enabled: false, timeoutMs: 120000 },
    remote: { relayUrl: 'https://127.0.0.1:9', allowedKinds: ['verify_file'], interactive: { sessions: false, shell: false, commands: [], git: false, memory: false, browser: false, computer: false, bridge: false } } }));
  let log = '';
  const engine = spawn(nodeBin, [cli, 'daemon', '--config', config], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  engine.stdout.on('data', (c) => { log += c; }); engine.stderr.on('data', (c) => { log += c; });
  let health = null;
  for (const end = Date.now() + 60_000; Date.now() < end && engine.exitCode === null && !health;) {
    try { const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3000) }); if (r.ok) health = await r.json(); } catch { /* not up yet */ }
    if (!health) await new Promise((done) => setTimeout(done, 500));
  }
  engine.kill();
  await new Promise((done) => { if (engine.exitCode !== null) done(); else { engine.once('exit', done); setTimeout(done, 8000); } });
  if (!health) problems.push(`bundled engine did not answer /health (exit=${engine.exitCode}): ${log.slice(-400)}`);
  else {
    if (health.version !== pkg.version) problems.push(`bundled engine reports version ${health.version}, package.json is ${pkg.version}`);
    const reported = String(health.commit ?? '');
    if (reported.length < 7 || !commitFull.startsWith(reported)) problems.push(`bundled engine reports commit ${health.commit}, HEAD is ${commitFull}`);
  }
  rmSync(scratch, { recursive: true, force: true });
  if (problems.length) fail('the engine inside the signed .app does not run', problems);
  console.log(`engine smoke: bundled runtime ran the signed bundle's engine (v${health.version}, ${health.commit}); playwright-core resolves`);
}

// Before packaging: root package.json, ui/package.json, daemon and UI builds must all match HEAD and the same version.
function gateSources() {
  const problems = [];
  if (requireClean && dirty > 0) {
    problems.push(`the working tree has ${dirty} change(s); a ${channel} release must come from a clean tree (pass --allow-dirty only for local testing)`);
  }
  const uiVersion = readJson(join(ui, 'package.json')).version;
  if (uiVersion !== pkg.version) problems.push(`ui/package.json says ${uiVersion} but package.json says ${pkg.version}`);
  const daemonStamp = join(root, 'dist', 'build-info.json');
  if (!existsSync(daemonStamp)) problems.push('dist/build-info.json is missing: run "npm run build"');
  else {
    const b = readJson(daemonStamp);
    if (b.version !== pkg.version) problems.push(`dist/build-info.json version is ${b.version}, package.json is ${pkg.version}`);
    if (b.commit !== commitFull) problems.push(`daemon built from ${b.commit}, HEAD is ${commitFull}`);
    if (requireClean && b.dirty) problems.push(`daemon built from a dirty tree (disallowed on ${channel} channel)`);
  }
  for (const [label, dir] of [['UI renderer', join(ui, 'dist')], ['UI Electron main', join(ui, 'dist-electron')]]) {
    const stampFile = join(dir, 'build-stamp.json');
    if (!existsSync(stampFile)) { problems.push(`${label} has no build stamp: run the UI build`); continue; }
    const s = readJson(stampFile);
    if (s.commit !== commitFull) problems.push(`${label} built from ${s.commit}, HEAD is ${commitFull}`);
    if (requireClean && s.dirty) problems.push(`${label} built from a dirty tree (disallowed on ${channel} channel)`);
  }
  for (const file of ['electron/main.js', 'electron/permissions.js', 'electron/control-config.js', 'electron/desktop-api.js', 'electron/dev-mode.js']) {
    if (!existsSync(join(ui, 'dist-electron', file))) problems.push(`ui/dist-electron/${file} is missing`);
  }
  if (!existsSync(join(ui, 'dist', 'index.html'))) problems.push('ui/dist/index.html is missing');
  if (problems.length) fail('stale or inconsistent build outputs; the macOS package is not built', problems);
  console.log(`build gate: sources and outputs match HEAD ${commitShort} (v${pkg.version}, channel=${channel})`);
}

function openAsar(path) {
  const fd = openSync(path, 'r');
  const pre = Buffer.alloc(16); readSync(fd, pre, 0, 16, 0);
  const jsonLen = pre.readUInt32LE(12);
  const header = Buffer.alloc(jsonLen); readSync(fd, header, 0, jsonLen, 16);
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

function gateAsarContent(asar) {
  const needles = needlesFor(buildContext(root));
  const problems = [];
  const visit = (node, path) => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      const full = path ? `${path}/${name}` : name;
      if (child.files) { if (name !== 'node_modules') visit(child, full); continue; }
      if (FORBIDDEN_NAME.test(name)) { problems.push(`app.asar/${full}: a credential or personal settings file`); continue; }
      if (child.unpacked || !/\.(js|cjs|mjs|json|html|css|md|txt|map|svg|ps1|cs)$/i.test(name) || child.size > 8_000_000) continue;
      problems.push(...scanText(`app.asar/${full}`, asarText(asar, full) ?? '', needles));
    }
  };
  visit(asar.tree, '');
  return problems;
}

function gatePackage(appBundle, expectedIcnsHash) {
  const resDir = join(appBundle, 'Contents', 'Resources');
  const problems = [];
  const asarPath = join(resDir, 'app.asar');
  if (!existsSync(asarPath)) fail('the macOS bundle has no app.asar', [asarPath]);
  const asar = openAsar(asarPath);
  try {
    const mustExist = ['dist-electron/electron/main.js', 'dist-electron/electron/permissions.js', 'dist-electron/electron/control-config.js', 'dist-electron/electron/dev-mode.js', 'dist-electron/electron/desktop-api.js', 'dist/index.html', 'dist-electron/build-stamp.json', 'dist/build-stamp.json'];
    for (const path of mustExist) if (!asarNode(asar, path)) problems.push(`app.asar has no ${path}`);
    if (problems.length === 0) {
      for (const stamp of ['dist-electron/build-stamp.json', 'dist/build-stamp.json']) {
        const s = JSON.parse(asarText(asar, stamp));
        if (s.commit !== commitFull) problems.push(`app.asar ${stamp} says ${s.commit}, HEAD is ${commitFull}`);
      }
      const main = asarText(asar, 'dist-electron/electron/main.js');
      for (const marker of ['permissionsSpec', 'controlConfigPath', 'devModeSpec']) if (!main.includes(marker)) problems.push(`main process lacks ${marker} (IPC or control path)`);
      const html = asarText(asar, 'dist/index.html');
      const script = (html.match(/assets\/(index-[^"']+\.js)/) ?? [])[1];
      if (!script) problems.push('renderer index.html names no bundle');
      else {
        const bundle = asarText(asar, `dist/assets/${script}`);
        for (const marker of ['permissions-status', 'Permissions & Access', 'nav.permissions']) if (!bundle.includes(marker)) problems.push(`renderer bundle lacks ${marker} (Permissions screen or navigation)`);
      }
    }
    problems.push(...gateAsarContent(asar));
  } finally { closeSync(asar.fd); }

  const packagedDaemon = join(resDir, 'daemon');
  problems.push(...findDeveloperData(packagedDaemon, buildContext(root)));
  const daemonBuild = join(packagedDaemon, 'dist', 'build-info.json');
  if (!existsSync(daemonBuild)) problems.push('packaged daemon has no build-info.json');
  else {
    const b = readJson(daemonBuild);
    if (b.version !== pkg.version) problems.push(`packaged daemon version is ${b.version}, package.json is ${pkg.version}`);
    if (b.commit !== commitFull || (requireClean && b.dirty)) problems.push(`packaged daemon built from ${b.commit} (dirty=${b.dirty}), HEAD is ${commitFull}`);
  }

  // Verify the generated canonical .icns is actually embedded in Contents/Resources and referenced by Info.plist.
  const icnsFiles = readdirSync(resDir).filter((f) => f.toLowerCase().endsWith('.icns'));
  if (icnsFiles.length === 0) problems.push('Contents/Resources has no .icns icon file');
  const plistPath = join(appBundle, 'Contents', 'Info.plist');
  if (!existsSync(plistPath)) problems.push('Contents/Info.plist is missing');
  else {
    const plist = readFileSync(plistPath, 'utf8');
    const iconMatch = /<key>CFBundleIconFile<\/key>\s*<string>([^<]+)<\/string>/.exec(plist);
    if (!iconMatch) problems.push('Info.plist has no CFBundleIconFile entry');
    else {
      const iconName = iconMatch[1].endsWith('.icns') ? iconMatch[1] : `${iconMatch[1]}.icns`;
      const bundledIcns = join(resDir, iconName);
      if (!existsSync(bundledIcns)) problems.push(`Info.plist references missing icon ${iconName}`);
      else if (sha256(bundledIcns) !== expectedIcnsHash) problems.push(`bundled icon ${iconName} does not match generated canonical .icns`);
    }
  }

  if (problems.length) fail('the macOS bundle failed package verification', problems);
  console.log('package gate: app.asar, daemon and canonical .icns verified; no developer data in either');
}

function gateIconPng() {
  const iconPng = join(ui, 'public', 'nasai', 'nasai-app-icon.png');
  if (!existsSync(iconPng)) fail('canonical macOS source icon is missing', [iconPng]);
  const actualIconHash = sha256(iconPng);
  if (actualIconHash !== CANONICAL_ICON_PNG_SHA256) {
    fail('canonical macOS source icon hash mismatch (refusing to package a tampered or default icon)', [
      `file:     ${iconPng}`,
      `expected: ${CANONICAL_ICON_PNG_SHA256}`,
      `actual:   ${actualIconHash}`,
    ]);
  }
  console.log(`icon gate: ui/public/nasai/nasai-app-icon.png matches canonical SHA-256 (${actualIconHash.slice(0, 12)}...)`);
  return iconPng;
}

const work = join(outRoot, `.build-mac-${pkg.version}-${arch}`);
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

if (!flag('skip-build')) {
  run('npm', ['run', 'build']);
  run('npm', ['--prefix', 'ui', 'run', 'build']);
  const stamp = { commit: commitFull, dirty: dirty > 0, builtAt: new Date().toISOString() };
  for (const dir of [join(ui, 'dist'), join(ui, 'dist-electron')]) writeFileSync(join(dir, 'build-stamp.json'), JSON.stringify(stamp, null, 2));
}
gateSources();
const iconPng = gateIconPng();

// 1. Assemble daemon payload using strict allow-list
const daemon = join(work, 'daemon');
mkdirSync(join(daemon, 'dist'), { recursive: true });
cpSync(join(root, 'dist', 'src'), join(daemon, 'dist', 'src'), { recursive: true });
copyFileSync(join(root, 'dist', 'build-info.json'), join(daemon, 'dist', 'build-info.json'));
for (const file of ['package.json', 'package-lock.json']) copyFileSync(join(root, file), join(daemon, file));
mkdirSync(join(daemon, 'docs'), { recursive: true });
for (const doc of ['INTERACTIVE-TOOLS.md', 'PERMISSIONS.md']) {
  if (!existsSync(join(root, 'docs', doc))) fail('a file on the package allow-list is missing', [join('docs', doc)]);
  copyFileSync(join(root, 'docs', doc), join(daemon, 'docs', doc));
}
if (!existsSync(join(root, 'PUBLIC_INSTALLATION_GUIDE.md'))) fail('a file on the package allow-list is missing', ['PUBLIC_INSTALLATION_GUIDE.md']);
copyFileSync(join(root, 'PUBLIC_INSTALLATION_GUIDE.md'), join(daemon, 'docs', 'PUBLIC_INSTALLATION_GUIDE.md'));
// --no-bin-links: npm writes node_modules/.bin shims as relative symlinks, and @electron/packager copies
// --extra-resource with fs-extra, which rewrites relative link targets to absolute paths in this staging folder.
// Those links then point outside the .app and codesign rejects them. The daemon never runs a .bin shim.
run('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund', '--no-bin-links'], daemon);

const problems = findDeveloperData(daemon, buildContext(root));
if (problems.length) fail('developer data in the daemon folder; the macOS package is not built', problems);

// 2. Fetch or copy matching Node.js runtime for target macOS arch
const runtimeDir = join(work, 'runtime');
mkdirSync(runtimeDir, { recursive: true });
const nodeDest = join(runtimeDir, 'node');
if (process.arch === arch) {
  copyFileSync(process.execPath, nodeDest);
} else {
  const nodeVer = process.version;
  const tarName = `node-${nodeVer}-darwin-${arch}.tar.gz`;
  const tarPath = join(work, tarName);
  run('curl', ['-fsSL', `https://nodejs.org/dist/${nodeVer}/${tarName}`, '-o', tarPath]);
  run('tar', ['-xzf', tarPath, '-C', work]);
  copyFileSync(join(work, `node-${nodeVer}-darwin-${arch}`, 'bin', 'node'), nodeDest);
}
chmodSync(nodeDest, 0o755);

// 3. Build official .icns from verified unmodified nasai-app-icon.png (never fall back to default Electron icon)
const iconset = join(work, 'nas-agent-pro.iconset');
mkdirSync(iconset, { recursive: true });
for (const [px, name] of [[16, 'icon_16x16.png'], [32, 'icon_16x16@2x.png'], [32, 'icon_32x32.png'], [64, 'icon_32x32@2x.png'], [128, 'icon_128x128.png'], [256, 'icon_128x128@2x.png'], [256, 'icon_256x256.png'], [512, 'icon_256x256@2x.png'], [512, 'icon_512x512.png'], [1024, 'icon_512x512@2x.png']]) {
  run('sips', ['-z', String(px), String(px), iconPng, '--out', join(iconset, name)]);
}
const icns = join(work, 'nas-agent-pro.icns');
run('iconutil', ['-c', 'icns', iconset, '-o', icns]);
if (!existsSync(icns) || statSync(icns).size === 0) fail('iconutil failed to produce nas-agent-pro.icns', [icns]);
const expectedIcnsHash = sha256(icns);

// 4. Package Electron .app
const electronVersion = JSON.parse(readFileSync(join(ui, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
const ignore = ['^/src', '^/test', '^/scripts', '^/\\.verify', '^/tsconfig', '^/vite', '^/eslint', '^/index\\.html$', '^/install\\.log$', '^/package-lock\\.json$'];
run('npx', ['--yes', PACKAGER, ui, 'NAS Agent Pro', '--platform=darwin', `--arch=${arch}`, `--electron-version=${electronVersion}`,
  `--out=${work}`, '--overwrite', '--prune=true', '--app-bundle-id=net.nascw.nas-agent-pro', '--app-category-type=public.app-category.developer-tools',
  `--icon=${icns}`, `--extra-resource=${daemon}`, `--extra-resource=${runtimeDir}`, ...ignore.map((i) => `--ignore=${i}`)]);

const appBundle = join(work, `NAS Agent Pro-darwin-${arch}`, 'NAS Agent Pro.app');
if (!existsSync(appBundle)) { console.error(`Missing packaged app: ${appBundle}`); process.exit(1); }
gatePackage(appBundle, expectedIcnsHash);
auditBundleSymlinks(appBundle);

// 5. Stamp VERSION.json & default config template inside Resources BEFORE code signing so the signature seal stays intact.
const resDir = join(appBundle, 'Contents', 'Resources');
const identity = process.env.APPLE_SIGNING_IDENTITY;
const signed = Boolean(identity);
const versionInfo = {
  name: 'NAS Agent Pro', version: pkg.version, channel, platform: `mac-${arch}`, commit: commitFull, commitShort,
  branch, builtFromDirtyTree: dirty > 0, builtAt: new Date().toISOString(), node: process.version, electron: electronVersion, signed,
};
writeFileSync(join(resDir, 'VERSION.json'), JSON.stringify(versionInfo, null, 2) + '\n');
writeFileSync(join(resDir, 'config.default.json'), JSON.stringify({
  remote: { relayUrl: 'https://agent.nascw.net', allowedKinds: ['verify_file', 'copy_file', 'browser_task', 'agent_task', 'git_task'], interactive: { sessions: false, shell: false, commands: [], git: false, memory: false, browser: false, computer: false, bridge: false } },
  shell: { enabled: false, timeoutMs: 120000 },
}, null, 2) + '\n');

if (identity) {
  run('codesign', ['--force', '--deep', '--options', 'runtime', '--timestamp', '--sign', identity, appBundle]);
} else {
  // Ad-hoc signature so macOS ARM64 can execute the bundle cleanly without claiming Developer ID signing.
  run('codesign', ['--force', '--deep', '--sign', '-', appBundle]);
}
// Prove the code-signing seal is completely intact after all bundle contents are in place.
run('codesign', ['--verify', '--deep', '--strict', appBundle]);
await smokeBundledEngine(appBundle);

// 6. Create .dmg with Applications symlink
const dmgStage = join(work, 'dmg-stage');
mkdirSync(dmgStage, { recursive: true });
  const stagedApp = join(dmgStage, 'NAS Agent Pro.app');
cpSync(appBundle, stagedApp, { recursive: true, verbatimSymlinks: true });
run('codesign', ['--verify', '--deep', '--strict', stagedApp]);
run('ln', ['-s', '/Applications', join(dmgStage, 'Applications')]);
mkdirSync(outRoot, { recursive: true });
const dmgPath = join(outRoot, `NAS-Agent-Pro-${pkg.version}-mac-${arch}.dmg`);
rmSync(dmgPath, { force: true });
run('hdiutil', ['create', '-volname', `NAS Agent Pro ${pkg.version}`, '-srcfolder', dmgStage, '-ov', '-format', 'UDZO', dmgPath]);

if (identity && process.env.APPLE_NOTARY_PROFILE) {
  run('codesign', ['--force', '--timestamp', '--sign', identity, dmgPath]);
  const notarization = spawnSync('xcrun', ['notarytool', 'submit', dmgPath, '--keychain-profile', process.env.APPLE_NOTARY_PROFILE, ...(process.env.APPLE_NOTARY_KEYCHAIN ? ['--keychain', process.env.APPLE_NOTARY_KEYCHAIN] : []), '--wait', '--output-format', 'json'], { cwd: root, encoding: 'utf8' });
  let status;
  try { status = JSON.parse(notarization.stdout ?? '').status; } catch { /* fail closed */ }
  if (notarization.status !== 0 || status !== 'Accepted') fail('macOS notarization did not complete successfully', ['No stable/beta artifact is ready to distribute.']);
  run('xcrun', ['stapler', 'staple', dmgPath]);
  run('xcrun', ['stapler', 'validate', dmgPath]);
  run('codesign', ['--verify', '--strict', dmgPath]);
}

const hash = sha256(dmgPath);
writeFileSync(`${dmgPath}.sha256`, `${hash}  ${basename(dmgPath)}\n`);
rmSync(work, { recursive: true, force: true });
console.log(JSON.stringify({ dmg: dmgPath, bytes: statSync(dmgPath).size, sha256: hash, ...versionInfo }, null, 2));
