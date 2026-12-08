// Starts the Worker locally in workerd (`wrangler dev --local`, fresh temporary state), runs the relay tests against it, stops it.
// Usage: node test/run-e2e.mjs [port]   (from relay/). Uses throwaway secrets; nothing touches the live relay.
// The key-pair test uses the daemon's identity code, so build the repository root first (`npm run build`).
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

const { console, fetch, setTimeout } = globalThis;
const port = Number(process.argv[2] ?? 8799);
const origin = `http://127.0.0.1:${port}`;
const ownerToken = randomBytes(32).toString('hex');
const enrollKey = randomBytes(16).toString('hex');
const adminToken = randomBytes(32).toString('hex');
const ENROLL_PER_IP_HOUR = 6;
const sha = (text) => createHash('sha256').update(text).digest('hex');
const state = mkdtempSync(join(tmpdir(), 'nas-relay-e2e-'));
const wrangler = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--local', '--port', String(port), '--persist-to', state,
  '--var', `PUBLIC_ORIGIN:${origin}`, '--var', `DEVICE_TOKEN_SHA256:${sha(ownerToken)}`, '--var', `ENROLL_KEY_SHA256:${sha(enrollKey)}`,
  '--var', `ADMIN_TOKEN_SHA256:${sha(adminToken)}`, '--var', `ENROLL_PER_IP_HOUR:${ENROLL_PER_IP_HOUR}`], { stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
wrangler.stdout.on('data', (chunk) => { log += chunk; });
wrangler.stderr.on('data', (chunk) => { log += chunk; });
const stop = () => { try { wrangler.kill(); } catch { /* already gone */ } };
process.on('exit', stop);

let ready = false;
for (let i = 0; i < 90 && !ready; i += 1) {
  await new Promise((done) => setTimeout(done, 1000));
  try { ready = (await fetch(`${origin}/health`)).ok; } catch { ready = false; }
}
if (!ready) { console.log('Worker did not start:\n' + log.slice(-1500)); stop(); process.exit(2); }

const run = (script, args) => new Promise((done) => {
  console.log(`\n== ${script}`);
  spawn(process.execPath, [script, ...args], { stdio: 'inherit' }).on('exit', (code) => done(code ?? 1));
});
const codes = [
  await run('test/e2e-multitenant.mjs', [origin, ownerToken, enrollKey]),
  await run('test/e2e-keypair.mjs', [origin, adminToken, String(ENROLL_PER_IP_HOUR)]),
];
stop();
if (codes.some((code) => code !== 0)) console.log('\nWorker log tail:\n' + log.slice(-1200));
process.exit(codes.every((code) => code === 0) ? 0 : 1);
