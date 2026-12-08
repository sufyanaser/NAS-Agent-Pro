import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Daemon } from '../src/daemon.js';
import { DEVICE_IDENTITY_FILE, commitRotation, enrollText, hasIdentity, loadOrCreateIdentity, prepareRotation, requestText, resetIdentity, type KeyProtector } from '../src/device-identity.js';
import { REMOTE_LINK_FILE, enrollUntilAccepted, enrollWithKey, readLink, remoteMode, setLink, signedCall } from '../src/enroll.js';
import { Ledger } from '../src/ledger.js';
import { ExecutionPolicy } from '../src/policy.js';
import { DEVICE_TOKEN_FILE, startRelayClient } from '../src/relay-client.js';
import type { Config, RemoteConfig } from '../src/types.js';

const ORIGIN = 'https://relay.example';
const dirs: string[] = [];
/** A stand-in for DPAPI. Every key in this file is made for the test and deleted with it. */
const xor: KeyProtector = { name: 'test-xor', protect: (plain) => Buffer.from(plain.map((b) => b ^ 0x5a)), unprotect: (blob) => Buffer.from(blob.map((b) => b ^ 0x5a)) };
function fixture(): { root: string; config: Config } {
  const root = mkdtempSync(join(tmpdir(), 'nas-enroll-key-'));
  dirs.push(root);
  const state = join(root, 'state');
  mkdirSync(state, { recursive: true });
  const remote: RemoteConfig = { relayUrl: ORIGIN, readRoots: [root], writeRoots: [root], allowedKinds: ['verify_file'],
    interactive: { sessions: false, commands: [], git: false, memory: false, browser: false, computer: false, bridge: false } };
  return { root, config: { stateDir: state, readRoots: [root], writeRoots: [root], pollMs: 20, mcpServers: [], mcpHttpPort: 0, remote } };
}
test.after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });
const verifies = (publicKey: string, text: string, signature: string): boolean =>
  verify(null, Buffer.from(text, 'utf8'), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' }), Buffer.from(signature, 'base64url'));
const reply = (status: number, body: unknown, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(body), { status, headers });
const until = async (done: () => boolean, ms = 4_000): Promise<void> => { const end = Date.now() + ms; while (!done() && Date.now() < end) await new Promise((r) => setTimeout(r, 15)); };

test('an install is "key" unless it carries a token from an earlier version', () => {
  const { config } = fixture();
  assert.equal(remoteMode(config.stateDir), 'key');
  writeFileSync(join(config.stateDir, DEVICE_TOKEN_FILE), 'a'.repeat(64));
  assert.equal(remoteMode(config.stateDir), 'legacy');
  loadOrCreateIdentity(config.stateDir, xor);
  assert.equal(remoteMode(config.stateDir), 'key', 'once a key pair exists it is the identity');
});

test('the remote link is off until the owner turns it on, and an unreadable switch means off', () => {
  const { config } = fixture();
  assert.deepEqual(readLink(config.stateDir), { enabled: false });
  assert.equal(setLink(config.stateDir, true).enabled, true);
  assert.equal(readLink(config.stateDir).enabled, true);
  assert.equal(setLink(config.stateDir, false).enabled, false);
  writeFileSync(join(config.stateDir, REMOTE_LINK_FILE), '{ broken');
  assert.equal(readLink(config.stateDir).enabled, false);
  writeFileSync(join(config.stateDir, REMOTE_LINK_FILE), JSON.stringify({ enabled: 'yes' }));
  assert.equal(readLink(config.stateDir).enabled, false, 'only the boolean true turns it on');
});

test('enrollment answers the relay\'s challenge with a signature and sends no secret', async () => {
  const { config } = fixture();
  const identity = loadOrCreateIdentity(config.stateDir, xor);
  const nonce = 'c'.repeat(64);
  const seen: { url: string; body: Record<string, string> }[] = [];
  const fetchImpl = (async (url: URL | string, init?: RequestInit) => {
    seen.push({ url: String(url), body: JSON.parse(String(init?.body)) as Record<string, string> });
    return String(url).endsWith('/challenge') ? reply(200, { nonce, expiresInSeconds: 120 }) : reply(201, { registered: true, deviceId: identity.deviceId });
  }) as typeof fetch;
  const result = await enrollWithKey(config, identity, fetchImpl);
  assert.equal(result.registered, true);
  assert.equal(result.connectorUrl, `${ORIGIN}/mcp`);
  assert.deepEqual(seen.map((call) => call.url), [`${ORIGIN}/device/enroll/challenge`, `${ORIGIN}/device/enroll`]);
  assert.deepEqual(seen[0]!.body, { publicKey: identity.publicKey });
  assert.deepEqual(Object.keys(seen[1]!.body).sort(), ['nonce', 'publicKey', 'signature']);
  assert.equal(verifies(identity.publicKey, enrollText(ORIGIN, nonce, identity.publicKey), seen[1]!.body.signature!), true, 'the signature covers this relay, this challenge and this key');
  assert.ok(!JSON.stringify(seen).includes('enroll":'), 'no shared enrollment key is sent');
});

test('a refused enrollment reports the status and how long the relay asked to wait', async () => {
  const { config } = fixture();
  const identity = loadOrCreateIdentity(config.stateDir, xor);
  const limited = await enrollWithKey(config, identity, (async () => reply(429, { error: 'too many' }, { 'retry-after': '3600' })) as typeof fetch);
  assert.equal(limited.registered, false);
  assert.equal(limited.status, 429);
  assert.equal(limited.retryAfterSeconds, 3600);
  const closed = await enrollWithKey(config, identity, (async () => reply(403, { error: 'enrollment is closed on this relay' })) as typeof fetch);
  assert.match(String(closed.error), /403/);
  const wrongId = await enrollWithKey(config, identity, (async (url: URL | string) =>
    (String(url).endsWith('/challenge') ? reply(200, { nonce: 'd'.repeat(64) }) : reply(201, { deviceId: 'f'.repeat(32) }))) as typeof fetch);
  assert.equal(wrongId.registered, false, 'a relay that enrolls the key under another id is not trusted');
  const offline = await enrollWithKey(config, identity, (async () => { throw new Error('network down'); }) as typeof fetch);
  assert.match(String(offline.error), /network down/);
});

test('background enrollment retries a refusal and reports acceptance once', async () => {
  const { config } = fixture();
  const identity = loadOrCreateIdentity(config.stateDir, xor);
  let round = 0;
  const fetchImpl = (async (url: URL | string) => {
    if (String(url).endsWith('/challenge')) { round += 1; return round === 1 ? reply(403, { error: 'closed' }) : reply(200, { nonce: 'e'.repeat(64) }); }
    return reply(200, { deviceId: identity.deviceId });
  }) as typeof fetch;
  const logs: string[] = [];
  let accepted = 0;
  const job = enrollUntilAccepted(config, identity, (m) => logs.push(m), () => { accepted += 1; }, { retryMs: 60_000, slowRetryMs: 15, fetchImpl });
  try {
    await until(() => accepted > 0);
    assert.equal(accepted, 1);
    assert.ok(logs.some((line) => /not accepted yet.*403/.test(line)));
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(accepted, 1, 'acceptance is reported once and the loop ends');
  } finally { job.stop(); }
});

test('a call to the relay is signed for its path and body', async () => {
  const { config } = fixture();
  const identity = loadOrCreateIdentity(config.stateDir, xor);
  let captured: { url: string; method: string; headers: Record<string, string>; body: string } | undefined;
  const fetchImpl = (async (url: URL | string, init?: RequestInit) => {
    captured = { url: String(url), method: String(init?.method), headers: init?.headers as Record<string, string>, body: String(init?.body ?? '') };
    return reply(200, { approved: true });
  }) as typeof fetch;
  await signedCall(config, identity, '/device/approve', { code: 'ABCD-2345' }, fetchImpl);
  const h = captured!.headers;
  assert.equal(captured!.url, `${ORIGIN}/device/approve`);
  assert.equal(h['x-nas-device'], identity.deviceId);
  assert.equal(h.authorization, undefined, 'no bearer token is sent');
  const text = requestText(ORIGIN, 'POST', '/device/approve', identity.deviceId, h['x-nas-timestamp']!, h['x-nas-nonce']!, createHash('sha256').update(captured!.body).digest('hex'));
  assert.equal(verifies(identity.publicKey, text, h['x-nas-signature']!), true);
});

class Capture extends EventTarget {
  static opened: { url: string; protocols: string[] }[] = [];
  static readonly OPEN = 1; static readonly CONNECTING = 0; static readonly CLOSED = 3;
  readyState = 0;
  constructor(url: URL | string, protocols: string[]) { super(); Capture.opened.push({ url: String(url), protocols }); }
  send(): void { /* not needed */ }
  close(): void { this.readyState = 3; }
}

test('the relay client of a key device signs its connection and sends no token', async () => {
  const { config } = fixture();
  const identity = loadOrCreateIdentity(config.stateDir, xor);
  const ledger = new Ledger(config.stateDir);
  Capture.opened = [];
  const client = startRelayClient(config, ledger, new ExecutionPolicy(config), () => undefined, () => undefined, undefined,
    { WebSocketImpl: Capture as unknown as typeof WebSocket, reconnect: { baseMs: 1000, capMs: 1000, random: () => 0.5 }, identity });
  try {
    const { url, protocols } = Capture.opened[0]!;
    assert.equal(url, 'wss://relay.example/device', 'no device id or token in the address');
    assert.equal(protocols[0], 'nas-agent.v2');
    const pick = (prefix: string): string => protocols.find((entry) => entry.startsWith(prefix))!.slice(prefix.length);
    assert.equal(pick('d.'), identity.deviceId);
    assert.ok(!protocols.some((entry) => entry.startsWith('token.')));
    const text = requestText(ORIGIN, 'GET', '/device', identity.deviceId, pick('t.'), pick('n.'), createHash('sha256').update('').digest('hex'));
    assert.equal(verifies(identity.publicKey, text, pick('s.')), true);
  } finally { await client.close(); ledger.close(); }
});

test('the daemon makes its identity on first start and contacts the relay only after the owner turns the link on', async () => {
  const { config } = fixture();
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  const realSocket = globalThis.WebSocket;
  Capture.opened = [];
  let deviceId = '';
  globalThis.fetch = (async (url: URL | string, init?: RequestInit) => {
    calls.push(String(url));
    if (String(url).endsWith('/challenge')) { deviceId = createHash('sha256').update(Buffer.from((JSON.parse(String(init?.body)) as { publicKey: string }).publicKey, 'base64url')).digest('hex').slice(0, 32); return reply(200, { nonce: 'a'.repeat(64) }); }
    return reply(201, { deviceId });
  }) as typeof fetch;
  globalThis.WebSocket = Capture as unknown as typeof WebSocket;
  const logs: string[] = [];
  const daemon = new Daemon(config, { handleSignals: false, keyProtector: xor, log: (m) => logs.push(m) });
  const running = daemon.run();
  try {
    await until(() => existsSync(join(config.stateDir, DEVICE_IDENTITY_FILE)));
    assert.equal(existsSync(join(config.stateDir, DEVICE_IDENTITY_FILE)), true, 'the identity exists without any consent: it is local');
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(calls, [], 'no request leaves the PC while the link is off');
    assert.equal(Capture.opened.length, 0, 'and no tunnel is opened');
    assert.equal(existsSync(join(config.stateDir, DEVICE_TOKEN_FILE)), false, 'no token file is made any more');

    setLink(config.stateDir, true);
    await until(() => Capture.opened.length > 0, 8_000);
    assert.deepEqual(calls, [`${ORIGIN}/device/enroll/challenge`, `${ORIGIN}/device/enroll`]);
    assert.equal(Capture.opened[0]!.protocols[0], 'nas-agent.v2');

    setLink(config.stateDir, false);
    await until(() => logs.some((line) => /remote link: off/.test(line)), 8_000);
    assert.ok(logs.some((line) => /remote link: off/.test(line)), 'turning the link off disconnects without a restart');
  } finally {
    daemon.stop();
    await running;
    globalThis.fetch = realFetch;
    globalThis.WebSocket = realSocket;
  }
});

// ---- consent, rotation and reset as the owner meets them ----------------------------------------------------------------------------


/** Runs the real command line against a relay address nothing listens on: any request would fail as a network error, not as "not linked". */
function cli(config: Config, root: string, ...args: string[]): { status: number | null; out: string; err: string } {
  const path = join(root, 'config.json');
  writeFileSync(path, JSON.stringify({ stateDir: config.stateDir, readRoots: [root], writeRoots: [root], mcpServers: [],
    remote: { relayUrl: 'https://127.0.0.1:9', readRoots: [root], writeRoots: [root] } }));
  const run = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.js'), ...args, '--config', path], { encoding: 'utf8', timeout: 60_000 });
  return { status: run.status, out: run.stdout, err: run.stderr };
}

test('while the link is off no command sends anything to the relay', () => {
  const { root, config } = fixture();
  for (const args of [['remote-status'], ['remote-approve', 'ABCD-2345'], ['remote-revoke'], ['remote-unregister'], ['remote-rotate-key']]) {
    const result = cli(config, root, ...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.err, /not linked to the relay, so nothing was sent/, args.join(' '));
    assert.doesNotMatch(result.err, /fetch failed|ECONNREFUSED|Relay answered/, `${args.join(' ')} must not reach the network`);
  }
  assert.equal(hasIdentity(config.stateDir), false, 'and none of them made an identity');
  const facts = JSON.parse(cli(config, root, 'remote-identity').out) as { mode: string; identity: unknown; link: { enabled: boolean } };
  assert.deepEqual([facts.mode, facts.identity, facts.link.enabled], ['key', null, false], 'reading local facts needs no link');
  assert.equal((JSON.parse(cli(config, root, 'remote-link', 'on').out) as { enabled: boolean }).enabled, true);
  assert.equal(readLink(config.stateDir).enabled, true);
  assert.equal((JSON.parse(cli(config, root, 'remote-link', 'off').out) as { enabled: boolean }).enabled, false);
});

test('the identity reset needs the word "yes", keeps the old file and turns the link off', () => {
  const { root, config } = fixture();
  loadOrCreateIdentity(config.stateDir, xor);
  const refused = cli(config, root, 'remote-reset-identity');
  assert.equal(refused.status, 1);
  assert.match(refused.err, /remote-reset-identity yes/);
  assert.equal(hasIdentity(config.stateDir), true, 'nothing changed without the word');
  const done = JSON.parse(cli(config, root, 'remote-reset-identity', 'yes').out) as { setAside: string; unregistered: boolean; link: string };
  assert.match(done.setAside, /^device-identity\.replaced-/);
  assert.equal(done.unregistered, false, 'the link was off, so the relay was not contacted');
  assert.equal(done.link, 'off');
  assert.equal(hasIdentity(config.stateDir), false);
  assert.ok(readdirSync(config.stateDir).includes(done.setAside));
});

/** A relay that never opens the tunnel and answers as the test tells it; records every request. */
function fakeRelay(): { calls: string[]; statusCode: number; restore(): void } {
  const realFetch = globalThis.fetch; const realSocket = globalThis.WebSocket;
  const state = { calls: [] as string[], statusCode: 200, restore: () => { globalThis.fetch = realFetch; globalThis.WebSocket = realSocket; } };
  globalThis.fetch = (async (url: URL | string, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    state.calls.push(path);
    if (path === '/device/enroll/challenge') return reply(200, { nonce: 'a'.repeat(64) });
    if (path === '/device/enroll') return reply(200, { deviceId: createHash('sha256').update(Buffer.from((JSON.parse(String(init?.body)) as { publicKey: string }).publicKey, 'base64url')).digest('hex').slice(0, 32) });
    if (path === '/device/status') return state.statusCode === 200 ? reply(200, { deviceConnected: false }) : reply(state.statusCode, { error: 'unauthorized' });
    return reply(404, {});
  }) as typeof fetch;
  globalThis.WebSocket = Capture as unknown as typeof WebSocket;
  Capture.opened = [];
  return state;
}
const signerOf = (protocols: string[]): string => protocols.find((entry) => entry.startsWith('d.'))!.slice(2);
const signedBy = (publicKey: string, protocols: string[]): boolean => {
  const pick = (prefix: string): string => protocols.find((entry) => entry.startsWith(prefix))!.slice(prefix.length);
  return verifies(publicKey, requestText(ORIGIN, 'GET', '/device', pick('d.'), pick('t.'), pick('n.'), createHash('sha256').update('').digest('hex')), pick('s.'));
};

test('a running daemon picks up a rotated key and reconnects with it, without enrolling again', async () => {
  const { config } = fixture();
  const relay = fakeRelay();
  const daemon = new Daemon(config, { handleSignals: false, keyProtector: xor, remoteTiming: { checkMs: 50, probeMs: 3_600_000 } });
  const running = daemon.run();
  try {
    await until(() => hasIdentity(config.stateDir));
    const first = loadOrCreateIdentity(config.stateDir, xor);
    setLink(config.stateDir, true);
    await until(() => Capture.opened.length === 1);
    assert.equal(signedBy(first.publicKey, Capture.opened[0]!.protocols), true);

    const { next } = prepareRotation(config.stateDir, xor);
    commitRotation(config.stateDir);
    await until(() => Capture.opened.length === 2);
    assert.equal(Capture.opened.length, 2, 'a new connection was opened');
    assert.equal(signerOf(Capture.opened[1]!.protocols), first.deviceId, 'for the same device id');
    assert.equal(signedBy(next.publicKey, Capture.opened[1]!.protocols), true, 'signed by the new key');
    assert.equal(signedBy(first.publicKey, Capture.opened[1]!.protocols), false);
    assert.deepEqual(relay.calls, ['/device/enroll/challenge', '/device/enroll'], 'the rotated key is not enrolled a second time');
  } finally { daemon.stop(); await running; relay.restore(); }
});

test('a running daemon follows an identity reset by making a new identity', async () => {
  const { config } = fixture();
  const relay = fakeRelay();
  const daemon = new Daemon(config, { handleSignals: false, keyProtector: xor, remoteTiming: { checkMs: 50 } });
  const running = daemon.run();
  try {
    await until(() => hasIdentity(config.stateDir));
    const before = loadOrCreateIdentity(config.stateDir, xor).deviceId;
    resetIdentity(config.stateDir);
    await until(() => hasIdentity(config.stateDir));
    assert.notEqual(loadOrCreateIdentity(config.stateDir, xor).deviceId, before);
    assert.deepEqual(relay.calls, [], 'the link is off, so the new identity is local only');
  } finally { daemon.stop(); await running; relay.restore(); }
});

test('when the relay stops knowing the device, the daemon enrolls it again', async () => {
  const { config } = fixture();
  const relay = fakeRelay();
  const logs: string[] = [];
  const daemon = new Daemon(config, { handleSignals: false, keyProtector: xor, log: (m) => logs.push(m), remoteTiming: { checkMs: 40, probeMs: 150 } });
  const running = daemon.run();
  try {
    setLink(config.stateDir, true);
    await until(() => Capture.opened.length === 1);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(relay.calls.filter((path) => path === '/device/enroll').length, 1, 'a tunnel that is merely slow to open causes no new enrollment');
    relay.statusCode = 401; // the operator removed the device, or an idle device was evicted
    await until(() => relay.calls.filter((path) => path === '/device/enroll').length >= 2, 8_000);
    assert.ok(logs.some((line) => /relay no longer knows this device.*enrolling again/.test(line)), logs.join(' | ').slice(-300));
    assert.ok(relay.calls.filter((path) => path === '/device/enroll').length >= 2);
  } finally { daemon.stop(); await running; relay.restore(); }
});
