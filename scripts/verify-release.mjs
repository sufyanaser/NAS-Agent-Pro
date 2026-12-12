// Runs the PACKAGED engine of a staged release (release/NAS-Agent-Pro-<version>/) in a throwaway profile and checks what a new user's
// first hours depend on. Nothing is installed: no scheduled task, no registry key, no file outside a temporary folder, and the per-user
// instance record is redirected there too, so an engine already running on this PC is not disturbed.
//
// Usage: node scripts/verify-release.mjs [stage folder]      (default: release/NAS-Agent-Pro-<package version>)
//
// The engine runs on the bundled runtime\node.exe with a PATH that holds Windows' own folders only, so a Node.js installed on this
// PC cannot be what makes it work. The "relay" is a local TCP port that only counts connections: any contact, even a refused TLS
// handshake, is seen. It proves the order of events (nothing before the owner links the PC), not the relay protocol itself, which
// relay/test covers.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const { console, fetch, setTimeout } = globalThis;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const stage = resolve(process.argv[2] ?? join(root, 'release', `NAS-Agent-Pro-${version}`));
const node = join(stage, 'runtime', 'node.exe');
const cli = join(stage, 'app', 'resources', 'daemon', 'dist', 'src', 'cli.js');
const results = [];
const check = (name, pass, detail = '') => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).slice(0, 220)})` : ''}`); };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const until = async (done, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await done()) return true; await sleep(250); } return false; };
const freePort = () => new Promise((done) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });

if (process.platform !== 'win32') { console.log('The packaged engine is a Windows build; run this on Windows.'); process.exit(2); }
for (const file of [node, cli, join(stage, 'VERSION.json')]) if (!existsSync(file)) { console.log(`Not a staged release: ${file} is missing`); process.exit(2); }

const info = JSON.parse(readFileSync(join(stage, 'VERSION.json'), 'utf8'));
const work = mkdtempSync(join(tmpdir(), 'nas-verify-release-'));
const state = join(work, 'state'); const input = join(work, 'Input'); const output = join(work, 'Output'); const instance = join(work, 'instance');
for (const dir of [state, input, output, instance]) mkdirSync(dir);
const enginePort = await freePort();
const relayPort = await freePort();
// The same settings the installer writes (scripts/installer-kit/Common.cs), with the relay pointed at the local counter.
const config = join(work, 'config.json');
// gitExecutable "git": what installers up to 0.4.2 wrote on a PC without Git; the engine must start on it with Git tools off.
writeFileSync(config, JSON.stringify({ stateDir: state, readRoots: [input], writeRoots: [output], mcpHttpPort: enginePort, pollMs: 250, maxAttempts: 5, gitExecutable: 'git',
  browserAllowPrivateNetwork: false, browserAllowedHosts: [], mcpServers: [], protectedPaths: [], shell: { enabled: false, timeoutMs: 120000 },
  remote: { relayUrl: `https://127.0.0.1:${relayPort}`, readRoots: [input, output], writeRoots: [output], allowedKinds: ['verify_file', 'copy_file'],
    interactive: { sessions: true, memory: true, git: false, browser: false, computer: false, bridge: false } } }, null, 2));

let contacts = 0;
const relay = createServer((socket) => { contacts += 1; socket.destroy(); });
await new Promise((done) => relay.listen(relayPort, '127.0.0.1', done));

// Windows' own folders only: no Node.js, Git or developer tool from this PC can be picked up.
const windows = process.env.SystemRoot ?? 'C:\\Windows';
const env = { SystemRoot: windows, windir: windows, PATH: [join(windows, 'System32'), windows, join(windows, 'System32', 'WindowsPowerShell', 'v1.0')].join(';'),
  TEMP: work, TMP: work, USERPROFILE: process.env.USERPROFILE ?? '', LOCALAPPDATA: process.env.LOCALAPPDATA ?? '', APPDATA: process.env.APPDATA ?? '',
  USERNAME: process.env.USERNAME ?? '', USERDOMAIN: process.env.USERDOMAIN ?? '', COMPUTERNAME: process.env.COMPUTERNAME ?? '', SystemDrive: process.env.SystemDrive ?? 'C:',
  PATHEXT: '.COM;.EXE;.BAT;.CMD', NAS_AGENT_INSTANCE_DIR: instance };
const run = (...args) => { const r = spawnSync(node, [cli, ...args, '--config', config], { encoding: 'utf8', env, timeout: 60_000, windowsHide: true }); return { status: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() }; };
const json = (text) => { try { return JSON.parse(text.split(/\r?\n/).pop() ?? ''); } catch { return null; } };
let engine; let engineLog = '';
const start = () => { engine = spawn(node, [cli, 'daemon', '--config', config], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  engine.stdout.on('data', (chunk) => { engineLog += chunk; }); engine.stderr.on('data', (chunk) => { engineLog += chunk; }); };
const stop = async () => { if (!engine || engine.exitCode !== null) return; const gone = new Promise((done) => engine.once('exit', done)); engine.kill(); await Promise.race([gone, sleep(8000)]); };
const health = async () => { try { const reply = await fetch(`http://127.0.0.1:${enginePort}/health`, { signal: AbortSignal.timeout(3000) }); return reply.ok ? await reply.json() : null; } catch { return null; } };
const identityFile = join(state, 'device-identity.json');
const readIdentity = () => JSON.parse(readFileSync(identityFile, 'utf8'));

try {
  console.log(`Staged release: ${stage}\nVersion ${info.version}, channel ${info.channel ?? '(none)'}, commit ${String(info.commit).slice(0, 7)}, signed ${info.signed}\n`);

  // ---- 1. the package ----
  const daemonDir = join(stage, 'app', 'resources', 'daemon');
  check('the engine ships compiled, with its own runtime and no source tree', existsSync(node) && existsSync(join(daemonDir, 'node_modules')) && !existsSync(join(daemonDir, 'src')) && !existsSync(join(daemonDir, '.git')) && !existsSync(join(daemonDir, 'test')));
  check('the package holds no settings, identity or key file', !['config.json', 'device-identity.json', 'remote-link.json', 'remote-device.token', 'enroll.key'].some((name) => existsSync(join(stage, 'data', name)) || existsSync(join(daemonDir, name))) && readdirSync(join(stage, 'data')).join(',') === 'config.example.json', readdirSync(join(stage, 'data')).join(','));
  check('the shipped scripts and documents are exactly the allow-listed ones', readdirSync(join(daemonDir, 'scripts')).sort().join(',') === 'computer-use.ps1,desktop-host.ps1,desktop-input.cs,desktop-uia.cs'
    && readdirSync(join(daemonDir, 'docs')).sort().join(',') === 'INTERACTIVE-TOOLS.md,PERMISSIONS.md,PUBLIC_INSTALLATION_GUIDE.md', readdirSync(join(daemonDir, 'docs')).join(','));
  const shippedText = readdirSync(join(daemonDir, 'docs')).map((name) => readFileSync(join(daemonDir, 'docs', name), 'utf8')).join('\n') + readFileSync(join(stage, 'README.md'), 'utf8');
  check('no shipped document describes the publisher\'s keys, deployments or open work', !/ENROLL_KEY_SHA256|update-signing-key|ADMIN_TOKEN_SHA256|wrangler|not deployed/i.test(shippedText) && !/NOT VERIFIED|BLOCKED/.test(shippedText));

  // ---- 2. first start ----
  start();
  const up = await until(async () => (await health()) !== null, 45_000);
  const h = await health();
  check('the packaged engine starts on the bundled runtime with no Node.js on PATH', up, up ? '' : engineLog.slice(-300));
  check('it reports the version and commit of this build', h?.version === info.version && String(info.commit).startsWith(String(h?.commit ?? 'x')) || String(h?.commit ?? '').startsWith(String(info.commit).slice(0, 7)), JSON.stringify({ version: h?.version, commit: h?.commit }));
  const made = await until(() => existsSync(identityFile), 30_000);
  check('the first start makes the device identity by itself', made, made ? '' : engineLog.slice(-300));
  const first = made ? readIdentity() : {};
  check('the key is wrapped by Windows DPAPI for this user, and the id comes from the public key', first.protection === 'dpapi-current-user' && /^[a-f0-9]{32}$/.test(first.deviceId ?? '') && !Buffer.from(first.protectedPrivateKey ?? '', 'base64').subarray(0, 4).equals(Buffer.from('302e0201', 'hex')));
  check('no legacy token or id file is made', !existsSync(join(state, 'remote-device.token')) && !existsSync(join(state, 'remote-device.id')));

  // ---- 3. nothing leaves the PC before the owner agrees ----
  await sleep(6000);
  check('with the link off, the engine does not contact the relay', contacts === 0, `contacts=${contacts}`);
  const facts = json(run('remote-identity').out);
  check('remote-identity reads local facts: key install, link off', facts?.mode === 'key' && facts?.link?.enabled === false && facts?.identity?.deviceId === first.deviceId, JSON.stringify(facts).slice(0, 160));
  const refused = run('remote-status');
  check('remote-status is refused locally while unlinked, without contacting the relay', refused.status === 1 && /not linked to the relay, so nothing was sent/.test(refused.err) && contacts === 0, refused.err.slice(0, 120));
  const dev = json(run('dev-mode', 'status').out);
  check('Developer Mode is off', dev?.active === false, JSON.stringify(dev).slice(0, 120));
  // The commands above ran synchronously, which holds back this process's own connection counter. Let it catch up, then look again:
  // a contact made by any of them would show here.
  await sleep(1000);
  check('none of the commands run while unlinked contacted the relay', contacts === 0, `contacts=${contacts}`);

  // ---- 4. linking is what starts contact, and unlinking ends it ----
  check('the owner turns the link on', json(run('remote-link', 'on').out)?.enabled === true);
  const reached = await until(() => contacts > 0, 15_000);
  check('only then does the engine contact the relay', reached, `contacts=${contacts}`);
  check('the owner turns the link off', json(run('remote-link', 'off').out)?.enabled === false);
  await sleep(4000);
  const after = contacts;
  await sleep(26_000); // longer than the engine's 20 s retry
  check('after unlinking, contact stops, with no restart', contacts === after, `before=${after} after=${contacts}`);

  // ---- 4b. the update command finds the installed copy by itself and stops at the network, not before ----
  const beforeUpdate = contacts;
  const update = run('update-check', '--base', `https://127.0.0.1:${relayPort}/download`);
  await sleep(1000); // the counter runs in this process and was held back while the command ran
  check('update-check reads this package\'s own VERSION.json (no override) and reaches for the channel address', update.status === 1 && !/not an installed copy/.test(update.err) && contacts > beforeUpdate, `${update.err.slice(0, 100)} contacts ${beforeUpdate}->${contacts}`);
  const checked = contacts;

  // ---- 5. the identity survives a restart ----
  await stop();
  check('the engine stops', (await health()) === null);
  start();
  const again = await until(async () => (await health()) !== null, 45_000);
  const second = again ? readIdentity() : {};
  check('after a restart the identity is the same and nothing is contacted', again && second.deviceId === first.deviceId && second.publicKey === first.publicKey && contacts === checked, `contacts=${contacts}`);
  check('the identity file was not rewritten', again && JSON.stringify(second) === JSON.stringify(first));
} catch (error) {
  check('the run completed', false, error instanceof Error ? error.message : String(error));
} finally {
  await stop();
  await new Promise((done) => relay.close(done));
  await sleep(500);
  try { rmSync(work, { recursive: true, force: true }); } catch { console.log(`(could not remove ${work})`); }
}

const failed = results.filter((pass) => !pass).length;
console.log(`SUMMARY pass=${results.length - failed} fail=${failed}`);
process.exit(failed === 0 ? 0 : 1);
