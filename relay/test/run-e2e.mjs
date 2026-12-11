// Runs the relay tests: unit checks on the source, then the Worker in workerd (`wrangler dev --local`, fresh temporary state each time).
// Usage: node test/run-e2e.mjs [port]   (from relay/). Uses throwaway secrets and synthetic keys; nothing touches the live relay.
// The key-pair suite uses the daemon's own code, so build the repository root first (`npm run build`).
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

const { console, fetch, setTimeout } = globalThis;
const basePort = Number(process.argv[2] ?? 8799);
const sha = (text) => createHash('sha256').update(text).digest('hex');
const run = (script, args = []) => new Promise((done) => {
  console.log(`\n== ${script} ${args.slice(1).filter((a) => !/^[a-f0-9]{32,}$/.test(a)).join(' ')}`);
  spawn(process.execPath, [script, ...args], { stdio: 'inherit' }).on('exit', (code) => done(code ?? 1));
});

/** One Worker with its own state and variables. Returns its origin and a stop function, or null if it did not start. */
async function worker(port, vars) {
  const origin = `http://127.0.0.1:${port}`;
  const state = mkdtempSync(join(tmpdir(), 'nas-relay-e2e-'));
  const child = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port), '--host', `127.0.0.1:${port}`, '--persist-to', state,
    ...Object.entries({ PUBLIC_ORIGIN: origin, ...vars }).flatMap(([key, value]) => ['--var', `${key}:${value}`])], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (chunk) => { log += chunk; });
  child.stderr.on('data', (chunk) => { log += chunk; });
  const stop = () => new Promise((done) => { child.once('exit', done); try { child.kill(); } catch { done(); } setTimeout(done, 3000); });
  process.on('exit', () => { try { child.kill(); } catch { /* already gone */ } });
  for (let i = 0; i < 90; i += 1) {
    await new Promise((done) => setTimeout(done, 1000));
    try { if ((await fetch(`${origin}/health`)).ok) return { origin, stop, log: () => log }; } catch { /* not up yet */ }
  }
  console.log('Worker did not start:\n' + log.slice(-1500));
  await stop();
  return null;
}

const codes = [await run('test/unit-device-auth.mjs')];

const ownerToken = randomBytes(32).toString('hex');
const enrollKey = randomBytes(16).toString('hex');
const adminToken = randomBytes(32).toString('hex');
const ENROLL_PER_IP_HOUR = 8;
const main = await worker(basePort, { DEVICE_TOKEN_SHA256: sha(ownerToken), ENROLL_KEY_SHA256: sha(enrollKey), ADMIN_TOKEN_SHA256: sha(adminToken), ENROLL_PER_IP_HOUR });
if (!main) process.exit(2);
codes.push(await run('test/e2e-multitenant.mjs', [main.origin, ownerToken, enrollKey]));
codes.push(await run('test/e2e-keypair.mjs', [main.origin, adminToken, String(ENROLL_PER_IP_HOUR)]));
if (codes.some((code) => code !== 0)) console.log('\nWorker log tail:\n' + main.log().slice(-1500));
await main.stop();

const full = await worker(basePort + 1, { DEVICE_TOKEN_SHA256: sha(ownerToken), MAX_DEVICES: 3, IDLE_EVICT_MINUTES: 0, ENROLL_PER_IP_HOUR: 50, ENROLL_PER_IP_DAY: 50 });
if (!full) process.exit(2);
codes.push(await run('test/e2e-capacity.mjs', [full.origin, 'capacity']));
if (codes.at(-1) !== 0) console.log('\nWorker log tail:\n' + full.log().slice(-1500));
await full.stop();

const closed = await worker(basePort + 2, { DEVICE_TOKEN_SHA256: sha(ownerToken), OPEN_ENROLLMENT: 'off' });
if (!closed) process.exit(2);
codes.push(await run('test/e2e-capacity.mjs', [closed.origin, 'closed']));
await closed.stop();

console.log(`\nRELAY TESTS ${codes.every((code) => code === 0) ? 'PASS' : 'FAIL'} (${codes.length} suites)`);
process.exit(codes.every((code) => code === 0) ? 0 : 1);
