import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEVICE_ID_FILE, connectorUrl, deviceQuery, ensureEnrollment, registerDevice } from '../src/enroll.js';
import { loadConfig } from '../src/config.js';
import { Ledger } from '../src/ledger.js';
import { ExecutionPolicy } from '../src/policy.js';
import { DEVICE_TOKEN_FILE, startRelayClient } from '../src/relay-client.js';
import type { Config, RemoteConfig } from '../src/types.js';

const dirs: string[] = [];
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
function fixture(enrollKey?: string): { root: string; config: Config } {
  const root = mkdtempSync(join(tmpdir(), 'nas-enroll-'));
  dirs.push(root);
  const state = join(root, 'state');
  mkdirSync(state, { recursive: true });
  const remote: RemoteConfig = { relayUrl: 'https://relay.example', readRoots: [root], writeRoots: [root], allowedKinds: ['verify_file'],
    interactive: { sessions: false, commands: [], git: false, memory: false, browser: false, computer: false, bridge: false }, ...(enrollKey ? { enrollKey } : {}) };
  return { root, config: { stateDir: state, readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [], mcpHttpPort: 0, remote } };
}
test.after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

test('an install with an enrollment key gets a device id and a token once, and keeps them', () => {
  const { config } = fixture('enroll-key-1234');
  const first = ensureEnrollment(config);
  assert.match(first?.deviceId ?? '', /^[a-f0-9]{32}$/);
  assert.match(readFileSync(join(config.stateDir, DEVICE_TOKEN_FILE), 'utf8'), /^[a-f0-9]{64}$/);
  const token = readFileSync(join(config.stateDir, DEVICE_TOKEN_FILE), 'utf8');
  assert.equal(ensureEnrollment(config)?.deviceId, first?.deviceId, 'the id is stable across calls');
  assert.equal(readFileSync(join(config.stateDir, DEVICE_TOKEN_FILE), 'utf8'), token, 'the token is not replaced');
  assert.equal(deviceQuery(config.stateDir), `?d=${first?.deviceId}`);
});

test('the owner configuration (no enrollment key, no id file) is left exactly as it is', () => {
  const { config } = fixture();
  assert.equal(ensureEnrollment(config), undefined);
  assert.equal(existsSync(join(config.stateDir, DEVICE_ID_FILE)), false);
  assert.equal(existsSync(join(config.stateDir, DEVICE_TOKEN_FILE)), false);
  assert.equal(deviceQuery(config.stateDir), '');
});

test('registration sends the device id, the hash of the token and the key, and never the token', async () => {
  const { config } = fixture('enroll-key-1234');
  const enrolled = ensureEnrollment(config)!;
  const token = readFileSync(join(config.stateDir, DEVICE_TOKEN_FILE), 'utf8').trim();
  const seen: { url: string; body: string }[] = [];
  const fetchImpl = (async (url: URL | string, init?: RequestInit) => { seen.push({ url: String(url), body: String(init?.body) }); return new Response(JSON.stringify({ registered: true }), { status: 201 }); }) as typeof fetch;
  const result = await registerDevice(config, fetchImpl);
  assert.deepEqual(result, { registered: true, connectorUrl: 'https://relay.example/mcp' });
  assert.equal(seen[0]!.url, 'https://relay.example/device/register');
  assert.deepEqual(JSON.parse(seen[0]!.body), { deviceId: enrolled.deviceId, tokenSha256: sha(token), enroll: 'enroll-key-1234' });
  assert.ok(!seen[0]!.body.includes(token), 'the token itself never leaves the PC');
});

test('a refused registration reports the status without echoing the key', async () => {
  const { config } = fixture('enroll-key-1234');
  ensureEnrollment(config);
  const fetchImpl = (async () => new Response('{"error":"unauthorized"}', { status: 401 })) as typeof fetch;
  const result = await registerDevice(config, fetchImpl);
  assert.equal(result.registered, false);
  assert.match(String(result.error), /401/);
  assert.ok(!JSON.stringify(result).includes('enroll-key-1234'));
});

test('the connector URL is the relay origin plus /mcp', () => {
  assert.equal(connectorUrl({ relayUrl: 'https://relay.example' } as RemoteConfig), 'https://relay.example/mcp');
});

test('the relay client connects with the device id of an enrolled install', async () => {
  const { config } = fixture('enroll-key-1234');
  const enrolled = ensureEnrollment(config)!;
  const ledger = new Ledger(config.stateDir);
  const urls: string[] = [];
  class Capture extends EventTarget {
    readyState = 0; static readonly OPEN = 1; static readonly CLOSED = 3;
    constructor(url: URL) { super(); urls.push(String(url)); }
    send(): void { /* not needed */ }
    close(): void { this.readyState = 3; }
  }
  const client = startRelayClient(config, ledger, new ExecutionPolicy(config), () => undefined, () => undefined, undefined,
    { WebSocketImpl: Capture as unknown as typeof WebSocket, reconnect: { baseMs: 1000, capMs: 1000, random: () => 0.5 } });
  try {
    assert.equal(urls[0], `wss://relay.example/device?d=${enrolled.deviceId}`);
  } finally { await client.close(); ledger.close(); }
});

test('the relay client keeps the plain /device URL when there is no id file', async () => {
  const { config } = fixture();
  writeFileSync(join(config.stateDir, DEVICE_TOKEN_FILE), 'a'.repeat(64), { mode: 0o600 });
  const ledger = new Ledger(config.stateDir);
  const urls: string[] = [];
  class Capture extends EventTarget {
    readyState = 0; constructor(url: URL) { super(); urls.push(String(url)); }
    send(): void { /* not needed */ }
    close(): void { this.readyState = 3; }
  }
  const client = startRelayClient(config, ledger, new ExecutionPolicy(config), () => undefined, () => undefined, undefined,
    { WebSocketImpl: Capture as unknown as typeof WebSocket, reconnect: { baseMs: 1000, capMs: 1000, random: () => 0.5 } });
  try { assert.equal(urls[0], 'wss://relay.example/device'); } finally { await client.close(); ledger.close(); }
});

test('remote.enrollKey is accepted when well formed and refused otherwise', () => {
  const { root, config } = fixture();
  const write = (enrollKey: unknown): string => {
    const path = join(root, `config-${String(Math.random()).slice(2)}.json`);
    writeFileSync(path, JSON.stringify({ stateDir: config.stateDir, readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [],
      remote: { relayUrl: 'https://relay.example', readRoots: [root], writeRoots: [root], enrollKey } }));
    return path;
  };
  assert.equal(loadConfig(write('abcd1234-EFGH_5678')).remote?.enrollKey, 'abcd1234-EFGH_5678');
  assert.throws(() => loadConfig(write('short')), /enrollKey/);
  assert.throws(() => loadConfig(write('has space in it!!')), /enrollKey/);
  assert.equal(loadConfig(write(undefined)).remote?.enrollKey, undefined);
});
