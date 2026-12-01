import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { REGISTER_SLOW_RETRY_MS, registerUntilAccepted } from '../src/enroll.js';
import { stampLogLine } from '../src/log-format.js';
import type { Config } from '../src/types.js';

function fixture(): { config: Config; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'nas-enroll-retry-'));
  const stateDir = join(root, 'state'); mkdirSync(stateDir);
  const config = { stateDir, readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [], shell: { enabled: false, timeoutMs: 1000 },
    remote: { relayUrl: 'https://relay.test', enrollKey: 'k'.repeat(40), readRoots: [], writeRoots: [], allowedKinds: [], interactive: {} } } as unknown as Config;
  return { config, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const reply = (status: number, body: string): Response => new Response(body, { status });
const until = async (done: () => boolean, ms = 3000): Promise<void> => { const end = Date.now() + ms; while (!done() && Date.now() < end) await new Promise((r) => setTimeout(r, 5)); };

test('registration refused with 401 is retried on the slow cadence and stops once the relay accepts', async () => {
  const fx = fixture(); const logs: string[] = []; const answers = [reply(401, '{"error":"unauthorized"}'), reply(401, '{"error":"unauthorized"}'), reply(201, '{}')]; let calls = 0;
  const job = registerUntilAccepted(fx.config, (m) => logs.push(m), { retryMs: 60_000, slowRetryMs: 15, fetchImpl: (async () => answers[calls++]) as unknown as typeof fetch });
  try {
    await until(() => logs.includes('relay: device registered'));
    assert.equal(calls, 3, 'two refusals, then one accepted request');
    assert.equal(logs.filter((l) => l.startsWith('relay: registration not accepted yet')).length, 2);
    assert.match(logs[0] ?? '', /401/);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(calls, 3, 'no further request after acceptance');
  } finally { job.stop(); fx.cleanup(); }
});

test('a network failure uses the fast cadence, not the slow one', async () => {
  const fx = fixture(); const logs: string[] = []; let calls = 0;
  const job = registerUntilAccepted(fx.config, (m) => logs.push(m), { retryMs: 15, slowRetryMs: 60_000, fetchImpl: (async () => { calls++; if (calls === 1) throw new Error('getaddrinfo ENOTFOUND'); return reply(200, '{}'); }) as unknown as typeof fetch });
  try {
    await until(() => logs.includes('relay: device registered'));
    assert.equal(calls, 2);
    assert.match(logs[0] ?? '', /ENOTFOUND/);
  } finally { job.stop(); fx.cleanup(); }
});

test('stop() ends the retry loop', async () => {
  const fx = fixture(); const logs: string[] = []; let calls = 0;
  const job = registerUntilAccepted(fx.config, (m) => logs.push(m), { slowRetryMs: 10, fetchImpl: (async () => { calls++; return reply(403, '{"error":"forbidden"}'); }) as unknown as typeof fetch });
  try {
    await until(() => calls >= 2);
    job.stop();
    const seen = calls;
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(calls, seen, 'no request after stop');
  } finally { job.stop(); fx.cleanup(); }
});

test('the default slow cadence is one minute, so a relay fixed while the daemon runs is picked up quickly', () => {
  assert.equal(REGISTER_SLOW_RETRY_MS, 60_000);
});

test('log lines carry a UTC timestamp so retries can be placed in time', () => {
  assert.equal(stampLogLine('relay connected', new Date('2026-12-01T20:28:54.123Z')), '2026-12-01T20:28:54.123Z [nas-agent] relay connected');
});
