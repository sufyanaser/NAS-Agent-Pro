// Builds native macOS .app and .dmg packages (arm64 or x64) for NAS Agent Pro (2NAS).
// Runs on macOS (e.g. GitHub Actions macos-14 runner). Bundles the matching Node.js 24 darwin runtime, compiled daemon,
// Electron UI, and official unmodified NASai icon (.icns generated via sips + iconutil).
// Usage: node scripts/build-macos.mjs --arch arm64|x64 [--channel stable|beta|developer] [--out release] [--skip-build]
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { findDeveloperData, buildContext } from './release-kit/content-gate.mjs';

const PACKAGER = '@electron/packager@19.0.5';
const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n, fallback) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };

const arch = opt('arch', process.arch === 'arm64' ? 'arm64' : 'x64');
if (!['arm64', 'x64'].includes(arch)) { console.error('--arch must be arm64 or x64'); process.exit(1); }
const channel = opt('channel', 'stable');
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

const run = (cmd, a, cwd = root) => {
  console.log(`> ${cmd} ${a.join(' ')}`);
  const r = spawnSync(cmd, a, { cwd, stdio: 'inherit' });
  if (r.status !== 0) { console.error(`FAILED (${r.status}): ${cmd} ${a.join(' ')}`); process.exit(r.status ?? 1); }
};

const work = join(outRoot, `.build-mac-${pkg.version}-${arch}`);
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

if (!flag('skip-build')) {
  run('npm', ['run', 'build']);
  run('npm', ['--prefix', 'ui', 'run', 'build']);
  const stamp = { commit: commitFull, dirty: dirty > 0, builtAt: new Date().toISOString() };
  for (const dir of [join(ui, 'dist'), join(ui, 'dist-electron')]) writeFileSync(join(dir, 'build-stamp.json'), JSON.stringify(stamp, null, 2));
}

// 1. Assemble daemon payload using strict allow-list
const daemon = join(work, 'daemon');
mkdirSync(join(daemon, 'dist'), { recursive: true });
cpSync(join(root, 'dist', 'src'), join(daemon, 'dist', 'src'), { recursive: true });
copyFileSync(join(root, 'dist', 'build-info.json'), join(daemon, 'dist', 'build-info.json'));
for (const file of ['package.json', 'package-lock.json']) copyFileSync(join(root, file), join(daemon, file));
mkdirSync(join(daemon, 'docs'), { recursive: true });
for (const doc of ['INTERACTIVE-TOOLS.md', 'PERMISSIONS.md']) copyFileSync(join(root, 'docs', doc), join(daemon, 'docs', doc));
copyFileSync(join(root, 'PUBLIC_INSTALLATION_GUIDE.md'), join(daemon, 'docs', 'PUBLIC_INSTALLATION_GUIDE.md'));
run('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], daemon);

const problems = findDeveloperData(daemon, buildContext(root));
if (problems.length) { console.error('CONTENT GATE FAILED:\n' + problems.join('\n')); process.exit(1); }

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

// 3. Build official .icns from unmodified nasai-app-icon.png
const iconPng = join(ui, 'public', 'nasai', 'nasai-app-icon.png');
let icnsFlag = [];
if (existsSync(iconPng)) {
  const iconset = join(work, 'nas-agent-pro.iconset');
  mkdirSync(iconset, { recursive: true });
  for (const [px, name] of [[16, 'icon_16x16.png'], [32, 'icon_16x16@2x.png'], [32, 'icon_32x32.png'], [64, 'icon_32x32@2x.png'], [128, 'icon_128x128.png'], [256, 'icon_128x128@2x.png'], [256, 'icon_256x256.png'], [512, 'icon_256x256@2x.png'], [512, 'icon_512x512.png'], [1024, 'icon_512x512@2x.png']]) {
    run('sips', ['-z', String(px), String(px), iconPng, '--out', join(iconset, name)]);
  }
  const icns = join(work, 'nas-agent-pro.icns');
  run('iconutil', ['-c', 'icns', iconset, '-o', icns]);
  icnsFlag = [`--icon=${icns}`];
}

// 4. Package Electron .app
const electronVersion = JSON.parse(readFileSync(join(ui, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
const ignore = ['^/src', '^/test', '^/scripts', '^/\\.verify', '^/tsconfig', '^/vite', '^/eslint', '^/index\\.html$', '^/install\\.log$', '^/package-lock\\.json$'];
run('npx', ['--yes', PACKAGER, ui, 'NAS Agent Pro', '--platform=darwin', `--arch=${arch}`, `--electron-version=${electronVersion}`,
  `--out=${work}`, '--overwrite', '--prune=true', '--app-bundle-id=net.nascw.nas-agent-pro', '--app-category-type=public.app-category.developer-tools',
  ...icnsFlag, `--extra-resource=${daemon}`, `--extra-resource=${runtimeDir}`, ...ignore.map((i) => `--ignore=${i}`)]);

const appBundle = join(work, `NAS Agent Pro-darwin-${arch}`, 'NAS Agent Pro.app');
if (!existsSync(appBundle)) { console.error(`Missing packaged app: ${appBundle}`); process.exit(1); }

// 5. Stamp VERSION.json & default config template inside Resources
const resDir = join(appBundle, 'Contents', 'Resources');
let signed = false;
const identity = process.env.APPLE_SIGNING_IDENTITY;
if (identity) {
  run('codesign', ['--force', '--deep', '--options', 'runtime', '--timestamp', '--sign', identity, appBundle]);
  signed = true;
} else {
  // Ad-hoc signature so macOS ARM64 can execute the bundle cleanly without claiming Developer ID signing.
  run('codesign', ['--force', '--deep', '--sign', '-', appBundle]);
}
const versionInfo = {
  name: 'NAS Agent Pro', version: pkg.version, channel, platform: `mac-${arch}`, commit: commitFull, commitShort,
  branch, builtFromDirtyTree: dirty > 0, builtAt: new Date().toISOString(), node: process.version, electron: electronVersion, signed,
};
writeFileSync(join(resDir, 'VERSION.json'), JSON.stringify(versionInfo, null, 2) + '\n');
writeFileSync(join(resDir, 'config.default.json'), JSON.stringify({
  remote: { relayUrl: 'https://agent.nascw.net', allowedKinds: ['verify_file', 'copy_file', 'browser_task', 'agent_task', 'git_task'], interactive: { sessions: false, shell: false, commands: [], git: false, memory: false, browser: false, computer: false, bridge: false } },
  shell: { enabled: false, timeoutMs: 120000 },
}, null, 2) + '\n');

// 6. Create .dmg with Applications symlink
const dmgStage = join(work, 'dmg-stage');
mkdirSync(dmgStage, { recursive: true });
cpSync(appBundle, join(dmgStage, 'NAS Agent Pro.app'), { recursive: true });
run('ln', ['-s', '/Applications', join(dmgStage, 'Applications')]);
mkdirSync(outRoot, { recursive: true });
const dmgPath = join(outRoot, `NAS-Agent-Pro-${pkg.version}-mac-${arch}.dmg`);
rmSync(dmgPath, { force: true });
run('hdiutil', ['create', '-volname', `NAS Agent Pro ${pkg.version}`, '-srcfolder', dmgStage, '-ov', '-format', 'UDZO', dmgPath]);

if (identity && process.env.APPLE_ID && process.env.APPLE_TEAM_ID && process.env.APPLE_APP_PASSWORD) {
  run('codesign', ['--force', '--timestamp', '--sign', identity, dmgPath]);
  run('xcrun', ['notarytool', 'submit', dmgPath, '--apple-id', process.env.APPLE_ID, '--team-id', process.env.APPLE_TEAM_ID, '--password', process.env.APPLE_APP_PASSWORD, '--wait']);
  run('xcrun', ['stapler', 'staple', dmgPath]);
}

const hash = createHash('sha256').update(readFileSync(dmgPath)).digest('hex');
writeFileSync(`${dmgPath}.sha256`, `${hash}  ${basename(dmgPath)}\n`);
rmSync(work, { recursive: true, force: true });
console.log(JSON.stringify({ dmg: dmgPath, bytes: statSync(dmgPath).size, sha256: hash, ...versionInfo }, null, 2));
