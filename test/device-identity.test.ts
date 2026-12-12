import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readdirSync } from 'node:fs';
import {
  RESET_HINT, identityStamp, resetIdentity,
  DEVICE_IDENTITY_FILE, DEVICE_IDENTITY_NEXT_FILE, commitRotation, describeIdentity, deviceIdOf, discardRotation, dpapiProtector, enrollText, hasIdentity,
  loadIdentity, loadOrCreateIdentity, loadPendingRotation, prepareRotation, requestText, signRequest, signedHeaders, signedProtocols, type KeyProtector,
} from '../src/device-identity.js';

const dirs: string[] = [];
const stateDir = (): string => { const dir = mkdtempSync(join(tmpdir(), 'nas-identity-')); dirs.push(dir); return dir; };
test.after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

/** A stand-in for DPAPI: reversible, and it changes every byte, so a test can tell wrapped from plain. Synthetic keys only. */
const xor: KeyProtector = {
  name: 'test-xor',
  protect: (plain) => Buffer.from(plain.map((byte) => byte ^ 0x5a)),
  unprotect: (blob) => Buffer.from(blob.map((byte) => byte ^ 0x5a)),
};
const verifies = (publicKey: string, text: string, signature: string): boolean =>
  verify(null, Buffer.from(text, 'utf8'), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' }), Buffer.from(signature, 'base64url'));

test('the identity is made once and is the same on every later start', () => {
  const dir = stateDir();
  assert.equal(hasIdentity(dir), false);
  assert.equal(loadIdentity(dir, xor), undefined, 'loading never creates');
  const first = loadOrCreateIdentity(dir, xor);
  const text = readFileSync(join(dir, DEVICE_IDENTITY_FILE), 'utf8');
  const again = loadOrCreateIdentity(dir, xor);
  assert.equal(again.deviceId, first.deviceId);
  assert.equal(again.publicKey, first.publicKey);
  assert.equal(readFileSync(join(dir, DEVICE_IDENTITY_FILE), 'utf8'), text, 'the file is not rewritten');
  assert.match(first.deviceId, /^[a-f0-9]{32}$/);
});

test('the device id comes from the public key, and two installs never share one', () => {
  const a = loadOrCreateIdentity(stateDir(), xor);
  const b = loadOrCreateIdentity(stateDir(), xor);
  assert.equal(a.deviceId, createHash('sha256').update(Buffer.from(a.publicKey, 'base64url')).digest('hex').slice(0, 32));
  assert.equal(deviceIdOf(a.publicKey), a.deviceId);
  assert.notEqual(a.deviceId, b.deviceId);
  assert.notEqual(a.publicKey, b.publicKey);
});

test('a signature made by the identity verifies with its public key and with no other', () => {
  const a = loadOrCreateIdentity(stateDir(), xor);
  const b = loadOrCreateIdentity(stateDir(), xor);
  const text = enrollText('https://relay.example', 'abc', a.publicKey);
  const signature = a.sign(text);
  assert.equal(verifies(a.publicKey, text, signature), true);
  assert.equal(verifies(b.publicKey, text, signature), false);
  assert.equal(verifies(a.publicKey, `${text}x`, signature), false);
});

test('the private key is stored wrapped, never in the clear', () => {
  const dir = stateDir();
  loadOrCreateIdentity(dir, xor);
  const file = JSON.parse(readFileSync(join(dir, DEVICE_IDENTITY_FILE), 'utf8')) as { protectedPrivateKey: string; protection: string };
  assert.equal(file.protection, 'test-xor');
  const wrapped = Buffer.from(file.protectedPrivateKey, 'base64');
  // An Ed25519 PKCS#8 key starts with a fixed 16-byte header; a wrapped one must not.
  assert.notEqual(wrapped.subarray(0, 4).toString('hex'), '302e0201');
  assert.equal(xor.unprotect(wrapped).subarray(0, 4).toString('hex'), '302e0201');
});

test('a damaged or altered identity file is reported and never replaced by a new identity', () => {
  const dir = stateDir();
  const first = loadOrCreateIdentity(dir, xor);
  const path = join(dir, DEVICE_IDENTITY_FILE);
  const good = readFileSync(path, 'utf8');

  writeFileSync(path, '{ not json');
  assert.throws(() => loadOrCreateIdentity(dir, xor), /cannot be read/);
  assert.equal(readFileSync(path, 'utf8'), '{ not json', 'the damaged file is left as it is');

  const other = loadOrCreateIdentity(stateDir(), xor);
  writeFileSync(path, JSON.stringify({ ...JSON.parse(good), publicKey: other.publicKey }));
  assert.throws(() => loadOrCreateIdentity(dir, xor), /does not match its public key/);

  writeFileSync(path, JSON.stringify({ ...JSON.parse(good), protection: 'something-else' }));
  assert.throws(() => loadOrCreateIdentity(dir, xor), /cannot open/);

  writeFileSync(path, good);
  assert.equal(loadOrCreateIdentity(dir, xor).deviceId, first.deviceId);
});

test('a signed request carries a fresh nonce and the exact text the relay rebuilds', () => {
  const identity = loadOrCreateIdentity(stateDir(), xor);
  const body = JSON.stringify({ code: 'ABCD2345' });
  const one = signRequest(identity, 'https://relay.example', 'post', '/device/approve', body, 1_700_000_000_000);
  const two = signRequest(identity, 'https://relay.example', 'post', '/device/approve', body, 1_700_000_000_000);
  assert.notEqual(one.nonce, two.nonce);
  assert.equal(one.timestamp, '1700000000000');
  const text = requestText('https://relay.example', 'POST', '/device/approve', identity.deviceId, one.timestamp, one.nonce, createHash('sha256').update(body).digest('hex'));
  assert.equal(verifies(identity.publicKey, text, one.signature), true);
  // The same signature must not pass for another path, body or relay.
  assert.equal(verifies(identity.publicKey, text.replace('/device/approve', '/device/unregister'), one.signature), false);
  assert.equal(verifies(identity.publicKey, text.replace('https://relay.example', 'https://other.example'), one.signature), false);
  assert.deepEqual(Object.keys(signedHeaders(one)).sort(), ['x-nas-device', 'x-nas-nonce', 'x-nas-signature', 'x-nas-timestamp']);
  const protocols = signedProtocols(one);
  assert.equal(protocols[0], 'nas-agent.v2');
  // Subprotocol entries must be HTTP tokens: no "=", "/", "+" or spaces.
  for (const entry of protocols) assert.match(entry, /^[A-Za-z0-9._-]+$/);
});

test('rotation keeps the device id, changes the key, and takes effect only when committed', () => {
  const dir = stateDir();
  const before = loadOrCreateIdentity(dir, xor);
  const { next, proofText } = prepareRotation(dir, xor);
  assert.equal(next.deviceId, before.deviceId);
  assert.notEqual(next.publicKey, before.publicKey);
  assert.equal(verifies(next.publicKey, proofText('https://relay.example'), next.sign(proofText('https://relay.example'))), true);
  assert.equal(loadOrCreateIdentity(dir, xor).publicKey, before.publicKey, 'the current key still answers until the relay accepts the new one');
  assert.equal(loadPendingRotation(dir, xor)?.publicKey, next.publicKey);
  assert.equal(describeIdentity(dir)?.rotationPending, true);

  commitRotation(dir);
  const after = loadOrCreateIdentity(dir, xor);
  assert.equal(after.publicKey, next.publicKey);
  assert.equal(after.deviceId, before.deviceId);
  assert.equal(after.createdAt, before.createdAt);
  assert.equal(existsSync(join(dir, DEVICE_IDENTITY_NEXT_FILE)), false);
  assert.ok(describeIdentity(dir)?.rotatedAt);

  prepareRotation(dir, xor);
  discardRotation(dir);
  assert.equal(loadPendingRotation(dir, xor), undefined);
  assert.equal(loadOrCreateIdentity(dir, xor).publicKey, after.publicKey);
});

test('describeIdentity gives public facts only', () => {
  const dir = stateDir();
  assert.equal(describeIdentity(dir), undefined);
  const identity = loadOrCreateIdentity(dir, xor);
  const facts = describeIdentity(dir)!;
  assert.equal(facts.deviceId, identity.deviceId);
  assert.match(facts.publicKeyFingerprint, /^[a-f0-9]{16}$/);
  assert.ok(!JSON.stringify(facts).includes('protectedPrivateKey'));
});

test('Windows DPAPI wraps and unwraps the key for the current user', { skip: process.platform !== 'win32' }, () => {
  const dpapi = dpapiProtector();
  const plain = Buffer.from('synthetic test bytes, not a real key');
  const wrapped = dpapi.protect(plain);
  assert.ok(!wrapped.includes(plain), 'the wrapped form does not contain the plain bytes');
  assert.deepEqual(dpapi.unprotect(wrapped), plain);
  assert.throws(() => dpapi.unprotect(Buffer.from('not a dpapi blob at all')), /could not unprotect/);

  const dir = stateDir();
  const first = loadOrCreateIdentity(dir);
  const again = loadOrCreateIdentity(dir);
  assert.equal(again.deviceId, first.deviceId);
  assert.equal((JSON.parse(readFileSync(join(dir, DEVICE_IDENTITY_FILE), 'utf8')) as { protection: string }).protection, 'dpapi-current-user');
  assert.equal(verifies(first.publicKey, 'hello', again.sign('hello')), true, 'the reopened key signs for the same public key');
});

test('a rotated key is marked, because it can no longer enroll under the device id', () => {
  const dir = stateDir();
  assert.equal(loadOrCreateIdentity(dir, xor).rotated, false);
  prepareRotation(dir, xor);
  commitRotation(dir);
  assert.equal(loadOrCreateIdentity(dir, xor).rotated, true);
});

test('a key that cannot be unwrapped names the owner-run way out and is not replaced', () => {
  const dir = stateDir();
  const before = loadOrCreateIdentity(dir, xor).deviceId;
  const broken: KeyProtector = { name: 'test-xor', protect: xor.protect, unprotect: () => { throw new Error('Windows could not unprotect the device key'); } };
  assert.throws(() => loadOrCreateIdentity(dir, broken), (error: Error) => error.message.includes('could not unprotect') && error.message.includes('remote-reset-identity yes') && error.message.includes(RESET_HINT));
  assert.equal(loadOrCreateIdentity(dir, xor).deviceId, before, 'the identity is still the same one');
});

test('replacing an identity with equal size and modification time changes its stamp', () => {
  const dir = stateDir();
  const file = join(dir, DEVICE_IDENTITY_FILE);
  const time = new Date('2026-12-08T10:00:00Z');
  writeFileSync(file, 'first');
  utimesSync(file, time, time);
  const before = identityStamp(dir);
  resetIdentity(dir);
  writeFileSync(file, 'other');
  utimesSync(file, time, time);
  assert.notEqual(identityStamp(dir), before);
});

test('a reset sets the identity aside without deleting it, and the next start makes a different one', () => {
  const dir = stateDir();
  assert.deepEqual(resetIdentity(dir), { setAside: null }, 'nothing to reset is not an error');
  const first = loadOrCreateIdentity(dir, xor);
  const stamp = identityStamp(dir);
  prepareRotation(dir, xor);
  const { setAside } = resetIdentity(dir, new Date('2026-12-08T10:00:00.000Z'));
  assert.equal(setAside, 'device-identity.replaced-2026-12-08T10-00-00-000Z.json');
  assert.ok(readdirSync(dir).includes(setAside!), 'the old identity is kept under another name');
  assert.equal(hasIdentity(dir), false);
  assert.equal(existsSync(join(dir, DEVICE_IDENTITY_NEXT_FILE)), false, 'a waiting rotation goes with it');
  assert.equal(identityStamp(dir), 'none');
  const second = loadOrCreateIdentity(dir, xor);
  assert.notEqual(second.deviceId, first.deviceId);
  assert.notEqual(identityStamp(dir), stamp);
});
