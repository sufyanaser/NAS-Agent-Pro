// Builds the distributable Windows release: a folder and a zip with
//   NAS Agent Pro.exe        launcher (starts the daemon if needed, then the window)
//   app\                      the desktop window packaged with Electron (NAS Agent Pro UI.exe) and the daemon in app\resources\daemon
//   runtime\node.exe          the Node runtime the daemon runs on (copied from the machine that builds)
//   data\config.example.json  template; the first run creates data\config.json from it
// Nothing is signed, published or installed. Run from the repository root on Windows:
//   node scripts/build-release.mjs [--out release] [--force] [--skip-build]
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

const PACKAGER = '@electron/packager@19.0.5';
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const root = resolve(import.meta.dirname, '..');
const ui = join(root, 'ui');
const outRoot = resolve(root, option('out', 'release'));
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
}

// 1. daemon: compiled code, manifests, helper scripts, docs, production dependencies only
const daemon = join(work, 'daemon');
mkdirSync(join(daemon, 'dist'), { recursive: true });
cpSync(join(root, 'dist', 'src'), join(daemon, 'dist', 'src'), { recursive: true });
// The daemon reports this file as its build identity (src/build-info.ts); a package without it would answer "unknown".
if (!existsSync(join(root, 'dist', 'build-info.json'))) { console.error('dist/build-info.json is missing; run "npm run build" (do not use --skip-build before a build).'); process.exit(1); }
copyFileSync(join(root, 'dist', 'build-info.json'), join(daemon, 'dist', 'build-info.json'));
for (const file of ['package.json', 'package-lock.json']) copyFileSync(join(root, file), join(daemon, file));
const SCRIPT_SKIP = /^(verify-|measure-|soak|live-validate|probe-|smoke-|build-release|release-kit$)/i;
cpSync(join(root, 'scripts'), join(daemon, 'scripts'), { recursive: true, filter: (p) => !SCRIPT_SKIP.test(basename(p)) });
cpSync(join(root, 'docs'), join(daemon, 'docs'), { recursive: true, filter: (p) => !/evidence/i.test(p) });
run('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], daemon);

// 2. desktop window packaged with Electron; the daemon travels inside it as resources\daemon (where the window looks for it)
const electronVersion = JSON.parse(readFileSync(join(ui, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
const ignore = ['^/src', '^/test', '^/scripts', '^/\\.verify', '^/tsconfig', '^/vite', '^/eslint', '^/index\\.html$', '^/install\\.log$', '^/package-lock\\.json$'];
run('npx', ['--yes', PACKAGER, `"${ui}"`, '"NAS Agent Pro UI"', '--platform=win32', '--arch=x64', `--electron-version=${electronVersion}`, `--out="${work}"`, '--overwrite', '--prune=true',
  `--icon="${join(ui, 'build', 'nas-agent-pro.ico')}"`, `--extra-resource="${daemon}"`, ...ignore.map((i) => `--ignore="${i}"`)]);
const packaged = join(work, 'NAS Agent Pro UI-win32-x64');
if (!existsSync(join(packaged, 'NAS Agent Pro UI.exe'))) { console.error('The packager did not produce NAS Agent Pro UI.exe'); process.exit(1); }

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
const info = { name: 'NAS Agent Pro', version: pkg.version, commit: fullCommit, commitShort: commit, branch, builtFromDirtyTree: dirty > 0, builtAt: new Date().toISOString(), node: process.version, electron: electronVersion, signed: false };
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
