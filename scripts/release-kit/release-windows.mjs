#!/usr/bin/env node
// One command for a Windows release, run on the owner's signing PC (the code-signing and update keys never leave it).
// It refuses at the first failed gate; nothing is built before every gate passes and nothing is published without --publish --confirm.
//
//   node scripts/release-kit/release-windows.mjs --public-ca [--sign-provider artifact | --cert <thumbprint>]   build + GitHub draft
//   node scripts/release-kit/release-windows.mjs --internal                                                  build + draft marked INTERNAL
//   node scripts/release-kit/release-windows.mjs --publish --confirm v<version>                              publish that draft as Latest,
//                                                                                                           then upload the Stable channel
//   add --dry-run to run the gates (and the build, unless --gates-only) without writing anything to GitHub.
//
// Gates: clean tree; HEAD pushed to its remote branch; CI "ci" succeeded for exactly HEAD; versions in sync (check-version-sync.mjs);
// v<version> not tagged and not published. Build: build-installer --rebuild-release --channel stable (gates inside), verify-release.mjs.
// A commercial (--public-ca) build must report Authenticode Valid on this PC. Outputs go to release\out-v<version>\.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import process from 'node:process';

const { console } = globalThis;
const root = resolve(import.meta.dirname, '..', '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const REPO = process.env.NAS_RELEASE_REPO ?? 'sufyanaser/NAS-Agent-Pro';
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const tag = `v${version}`;
const dry = flag('dry-run');

const fail = (message) => { console.error(`RELEASE STOPPED: ${message}`); process.exit(1); };
const step = (message) => console.log(`\n== ${message}`);
const sh = (cmd, a, options = {}) => execFileSync(cmd, a, { cwd: root, encoding: 'utf8', ...options }).trim();
const run = (cmd, a) => { const r = spawnSync(cmd, a, { cwd: root, stdio: 'inherit', shell: false }); if (r.status !== 0) fail(`${cmd} ${a.join(' ')} exited ${r.status}`); };
const gh = (a) => sh('gh', [...a, '--repo', REPO]);
const ghTry = (a) => { try { return { ok: true, out: gh(a) }; } catch (error) { return { ok: false, out: String(error.stderr ?? error.message) }; } };
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

function gates() {
  step('gates');
  const dirty = sh('git', ['status', '--porcelain']);
  if (dirty) fail(`the working tree is not clean:\n${dirty}`);
  const head = sh('git', ['rev-parse', 'HEAD']);
  const branch = sh('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
  sh('git', ['fetch', '--quiet', 'origin', branch]);
  if (sh('git', ['rev-parse', `origin/${branch}`]) !== head) fail(`HEAD ${head.slice(0, 7)} is not the pushed tip of origin/${branch}; push first`);
  const runs = JSON.parse(gh(['run', 'list', '--commit', head, '--workflow', 'ci', '--json', 'status,conclusion,databaseId', '--limit', '5']));
  const ok = runs.find((r) => r.status === 'completed' && r.conclusion === 'success');
  if (!ok) fail(`CI has not succeeded for ${head.slice(0, 7)} (${runs.map((r) => `${r.databaseId}:${r.status}/${r.conclusion}`).join(', ') || 'no run'})`);
  console.log(`CI ${ok.databaseId} succeeded for ${head.slice(0, 7)} on ${branch}`);
  run(process.execPath, [join(root, 'scripts', 'check-version-sync.mjs')]);
  if (sh('git', ['ls-remote', '--tags', 'origin', tag])) fail(`${tag} is already tagged; a published or tagged version is never reused (RELEASE_POLICY.md)`);
  const existing = ghTry(['release', 'view', tag, '--json', 'isDraft']);
  if (existing.ok && JSON.parse(existing.out).isDraft === false) fail(`${tag} is already published`);
  console.log(`${tag} is free (${existing.ok ? 'a draft exists and will be updated' : 'no release yet'})`);
  return { head };
}

function build(publicCa) {
  step('build and sign');
  const signArgs = [];
  if (publicCa) signArgs.push('--public-ca');
  const provider = opt('sign-provider'); if (provider) signArgs.push('--sign-provider', provider);
  const cert = opt('cert'); if (cert) signArgs.push('--cert', cert);
  run(process.execPath, [join(root, 'scripts', 'build-installer.mjs'), '--rebuild-release', '--channel', 'stable', ...signArgs]);
  run(process.execPath, [join(root, 'scripts', 'verify-release.mjs')]);
  const setup = join(root, 'release', `NAS-Agent-Pro-Setup-${version}.exe`);
  const status = sh(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', '(Get-AuthenticodeSignature -LiteralPath $env:NAS_FILE).Status.ToString()'],
    { env: { ...process.env, NAS_FILE: setup, PSModulePath: join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'Modules') } });
  console.log(`Authenticode on this PC: ${status}`);
  if (publicCa && status !== 'Valid') fail(`a commercial build must report Valid, got ${status}`);
  step('signed update manifest');
  run(process.execPath, [join(root, 'scripts', 'release-kit', 'sign-update.mjs'), '--channel', 'stable']);
  return setup;
}

function assemble(setup, head, internal) {
  step('assets');
  const out = join(root, 'release', `out-${tag}`);
  rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
  const files = [];
  const put = (from, name = basename(from)) => { copyFileSync(from, join(out, name)); files.push(join(out, name)); };
  put(join(root, 'release', `NAS-Agent-Pro-Setup-${version}-win-x64.exe`));
  put(join(root, 'release', `NAS-Agent-Pro-${version}-win-x64.zip`));
  for (const file of [...files]) { writeFileSync(`${file}.sha256`, `${sha256(file)}  ${basename(file)}\n`); files.push(`${file}.sha256`); }
  const sbom = join(out, `NAS-Agent-Pro-${version}-sbom.cdx.json`);
  writeFileSync(sbom, sh('npm', ['sbom', '--omit', 'dev', '--sbom-format', 'cyclonedx'], { shell: true }));
  files.push(sbom);
  writeFileSync(join(out, 'SHA256SUMS.txt'), files.filter((f) => !f.endsWith('.sha256')).map((f) => `${sha256(f)}  ${basename(f)}`).join('\n') + '\n');
  files.push(join(out, 'SHA256SUMS.txt'));
  if (sha256(setup) !== sha256(files[0])) fail('the installer copy does not match the signed installer');
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  const section = changelog.split(/\n(?=## )/).find((part) => part.startsWith(`## ${version}`) || part.startsWith(`## [${version}]`));
  if (!section) fail(`CHANGELOG.md has no section for ${version}`);
  const notes = join(out, 'RELEASE_NOTES.md');
  writeFileSync(notes, [internal ? '> **INTERNAL — signed with the internal certificate. Not for distribution.**\n' : '',
    section.replace(/^## .*\n/, '').trim(), '', `Built from \`${head}\`. Windows x64 only.`, '',
    `Installer SHA-256: \`${sha256(files[0])}\``].join('\n'));
  console.log(`assets in ${out}`);
  return { out, files, notes };
}

function draft(head, assets, internal) {
  step(dry ? 'GitHub draft (dry run: nothing written)' : 'GitHub draft');
  const title = `NAS Agent Pro ${version} (Windows)${internal ? ' — INTERNAL' : ''}`;
  if (dry) { console.log(`would create or update draft ${tag} at ${head.slice(0, 7)} with ${assets.files.length} assets`); return; }
  if (ghTry(['release', 'view', tag]).ok) {
    gh(['release', 'edit', tag, '--draft', '--target', head, '--title', title, '--notes-file', assets.notes]);
    gh(['release', 'upload', tag, '--clobber', ...assets.files]);
  } else {
    gh(['release', 'create', tag, '--draft', '--target', head, '--title', title, '--notes-file', assets.notes, ...assets.files]);
  }
  console.log(JSON.parse(gh(['release', 'view', tag, '--json', 'url'])).url);
}

function publish() {
  step('publish');
  if (opt('confirm') !== tag) fail(`publishing needs --confirm ${tag}, written out`);
  const view = ghTry(['release', 'view', tag, '--json', 'isDraft,name,assets']);
  if (!view.ok) fail(`there is no draft ${tag}; build it first`);
  const release = JSON.parse(view.out);
  if (!release.isDraft) fail(`${tag} is already published`);
  if (/INTERNAL/.test(release.name)) fail(`${tag} is an INTERNAL draft (internal certificate); it is never published as Stable`);
  const channel = join(root, 'release', 'channel-stable');
  const manifest = JSON.parse(readFileSync(join(channel, 'update-stable.json'), 'utf8'));
  if (manifest.version !== version) fail(`release\\channel-stable holds ${manifest.version}, not ${version}`);
  const installer = release.assets.find((a) => /^NAS-Agent-Pro-Setup-.*-win-x64\.exe$/.test(a.name));
  if (!installer || installer.digest !== `sha256:${manifest.installer.sha256}`) fail('the draft installer does not match the signed update manifest');
  if (dry) { console.log(`would publish ${tag} as Latest and upload the Stable channel files`); return; }
  gh(['release', 'edit', tag, '--draft=false', '--latest']);
  gh(['release', 'upload', 'channel-stable', '--clobber', ...['update-stable.json', 'update-stable.json.sig', basename(manifest.installer.name)].map((f) => join(channel, f))]);
  console.log(`${tag} published as Latest; Stable channel updated. Next: the website (relay) deploy, which is a separate owner-approved step.`);
}

if (flag('publish')) { gates(); publish(); process.exit(0); }
const internal = flag('internal');
const publicCa = flag('public-ca') || opt('sign-provider') === 'artifact';
if (!internal && !publicCa) fail('choose --public-ca (commercial) or --internal (internal draft only)');
if (internal && publicCa) fail('--internal and --public-ca exclude each other');
const { head } = gates();
if (flag('gates-only')) { console.log('\nall gates passed'); process.exit(0); }
const setup = build(publicCa);
const assets = assemble(setup, head, internal);
draft(head, assets, internal);
console.log('\n=== End Report ===');
