import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  MAX_ATTEMPTS_PER_VERSION, UPDATE_PENDING_FILE, artifactFor, checkForUpdate, checkPublisher, compareVersions, decideUpdate, downloadInstaller, readAuthenticode, readInstalled, readUpdateState,
  recordFailure, resolveInstallRoot, setUpdatePolicy, settlePending, startInstaller, tooManyFailures, verifyMacDmgUpdate, verifyManifest,
} from '../src/updater.js';
import { PINNED_PUBLISHER_IDENTITIES, PINNED_PUBLISHERS, UPDATE_KEYS, type UpdateKey } from '../src/update-keys.js';

const dirs: string[] = [];
const folder = (): string => { const dir = mkdtempSync(join(tmpdir(), 'nas-update-')); dirs.push(dir); return dir; };
test.after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

/** A signing key made for this test run. The real update key is never read by a test. */
function testKey(): { key: UpdateKey; privateKey: KeyObject } {
  const pair = generateKeyPairSync('ed25519');
  const publicKey = String((pair.publicKey.export({ format: 'jwk' }) as { x?: string }).x);
  return { key: { id: createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest('hex').slice(0, 16), publicKey }, privateKey: pair.privateKey };
}
const signer = testKey();
const BASE = 'https://updates.example/download';
const installerBytes = Buffer.from('synthetic installer bytes for the updater tests');
const sha = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
function manifestOf(patch: Record<string, unknown> = {}, installerPatch: Record<string, unknown> = {}): { bytes: Buffer; signature: string } {
  const version = String(patch.version ?? '0.4.1');
  const body = { product: 'NAS Agent Pro', channel: 'stable', version, commit: 'abcdef1', publishedAt: '2026-12-08T10:00:00.000Z', keyId: signer.key.id,
    installer: { name: `NAS-Agent-Pro-Setup-${version}.exe`, size: installerBytes.length, sha256: sha(installerBytes), ...installerPatch }, ...patch };
  const bytes = Buffer.from(JSON.stringify(body, null, 2) + '\n');
  return { bytes, signature: sign(null, bytes, signer.privateKey).toString('base64url') };
}
/** A stand-in for the release host: serves what the test puts in `files`, 404 otherwise. */
function host(files: Record<string, Buffer>): { fetchImpl: typeof fetch; asked: string[] } {
  const asked: string[] = [];
  const fetchImpl = (async (url: URL | string) => {
    const name = new URL(String(url)).pathname.split('/').pop()!;
    asked.push(new URL(String(url)).pathname);
    return files[name] ? new Response(new Uint8Array(files[name]), { status: 200 }) : new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, asked };
}

test('versions compare by number, and only plain x.y.z versions are releases', () => {
  assert.ok(compareVersions('0.4.1', '0.4.0') > 0);
  assert.ok(compareVersions('0.10.0', '0.9.9') > 0, 'numbers, not text');
  assert.ok(compareVersions('1.0.0', '0.99.99') > 0);
  assert.equal(compareVersions('0.4.0', '0.4.0'), 0);
  assert.ok(compareVersions('0.3.3', '0.4.0') < 0);
  for (const bad of ['0.4', '0.4.0-beta', 'v0.4.0', '0.4.0.1', 'latest', '']) assert.throws(() => compareVersions(bad, '0.4.0'), /Not a release version/);
});

test('a manifest is accepted only with a valid signature by a trusted key over its exact bytes', () => {
  const { bytes, signature } = manifestOf();
  const manifest = verifyManifest(bytes, signature, [signer.key]);
  assert.deepEqual([manifest.channel, manifest.version, manifest.installer.name], ['stable', '0.4.1', 'NAS-Agent-Pro-Setup-0.4.1.exe']);

  const altered = Buffer.from(bytes.toString('utf8').replace('0.4.1', '0.4.2'));
  assert.throws(() => verifyManifest(altered, signature, [signer.key]), /signature on the update manifest is not valid/, 'a changed byte breaks it');
  assert.throws(() => verifyManifest(bytes, signature, [testKey().key]), /not signed with a key this copy trusts/, 'another key is not trusted');
  const other = testKey();
  const forged = sign(null, bytes, other.privateKey).toString('base64url');
  assert.throws(() => verifyManifest(bytes, forged, [signer.key]), /not valid/, 'a signature by someone else under the trusted key id');
  assert.throws(() => verifyManifest(bytes, '', [signer.key]), /no valid signature/);
  assert.throws(() => verifyManifest(bytes, 'not-a-signature', [signer.key]), /no valid signature/);
  assert.throws(() => verifyManifest(Buffer.from('{ not json'), signature, [signer.key]), /not JSON/);
  assert.throws(() => verifyManifest(Buffer.alloc(20_000, 0x20), signature, [signer.key]), /too large/);
});

test('a correctly signed manifest with wrong content is still refused', () => {
  const refuse = (patch: Record<string, unknown>, installerPatch: Record<string, unknown>, expected: RegExp): void => {
    const { bytes, signature } = manifestOf(patch, installerPatch);
    assert.throws(() => verifyManifest(bytes, signature, [signer.key]), expected);
  };
  refuse({ product: 'Something Else' }, {}, /another product/);
  refuse({ channel: 'nightly' }, {}, /no known channel/);
  refuse({ version: '0.4.1-rc1' }, { name: 'NAS-Agent-Pro-Setup-0.4.1.exe' }, /no release version/);
  refuse({}, { name: 'evil.exe' }, /unexpected installer file/);
  refuse({}, { name: '..\\NAS-Agent-Pro-Setup-0.4.1.exe' }, /unexpected installer file/);
  refuse({}, { name: 'NAS-Agent-Pro-Setup-9.9.9.exe' }, /unexpected installer file/);
  refuse({}, { size: 0 }, /impossible installer size/);
  refuse({}, { sha256: 'abc' }, /no installer checksum/);
  refuse({ publishedAt: 'yesterday' }, {}, /no publication time/);
});

test('an update is offered only for the same channel and a higher version', () => {
  const stable = verifyManifest(...Object.values(manifestOf()) as [Buffer, string], [signer.key]);
  assert.deepEqual(decideUpdate(stable, { version: '0.4.0', channel: 'stable' }), { update: true });
  const same = decideUpdate(stable, { version: '0.4.1', channel: 'stable' });
  assert.ok(!same.update && /already installed/.test(same.reason));
  const down = decideUpdate(stable, { version: '0.5.0', channel: 'stable' });
  assert.ok(!down.update && /downgrades are refused/.test(down.reason), 'an old release cannot be replayed');
  const cross = decideUpdate(stable, { version: '0.4.0', channel: 'developer' });
  assert.ok(!cross.update && /this copy is on developer/.test(cross.reason));
  const dev = verifyManifest(...Object.values(manifestOf({ channel: 'developer', version: '0.9.0' })) as [Buffer, string], [signer.key]);
  const onto = decideUpdate(dev, { version: '0.4.0', channel: 'stable' });
  assert.ok(!onto.update && /this copy is on stable/.test(onto.reason), 'a developer build never lands on Stable, even signed and newer');
});

test('checking reads the channel\'s own manifest and refuses an unsigned or forged one', async () => {
  const { bytes, signature } = manifestOf();
  const good = host({ 'update-stable.json': bytes, 'update-stable.json.sig': Buffer.from(signature) });
  const found = await checkForUpdate({ version: '0.4.0', channel: 'stable' }, { base: BASE, keys: [signer.key], fetchImpl: good.fetchImpl });
  assert.equal(found.available, true);
  assert.deepEqual(good.asked, ['/download/channel-stable/update-stable.json', '/download/channel-stable/update-stable.json.sig']);

  const current = await checkForUpdate({ version: '0.4.1', channel: 'stable' }, { base: BASE, keys: [signer.key], fetchImpl: good.fetchImpl });
  assert.equal(current.available, false);

  const none = await checkForUpdate({ version: '0.4.0', channel: 'beta' }, { base: BASE, keys: [signer.key], fetchImpl: good.fetchImpl });
  assert.ok(!none.available && /No release is published on the beta channel/.test(String(none.reason)), 'another channel is another address');

  const unsigned = host({ 'update-stable.json': bytes });
  await assert.rejects(checkForUpdate({ version: '0.4.0', channel: 'stable' }, { base: BASE, keys: [signer.key], fetchImpl: unsigned.fetchImpl }), /not signed; it was ignored/);
  const forged = host({ 'update-stable.json': Buffer.from(bytes.toString().replace('abcdef1', 'abcdef2')), 'update-stable.json.sig': Buffer.from(signature) });
  await assert.rejects(checkForUpdate({ version: '0.4.0', channel: 'stable' }, { base: BASE, keys: [signer.key], fetchImpl: forged.fetchImpl }), /not valid/);
  await assert.rejects(checkForUpdate({ version: '0.4.0', channel: 'stable' }, { base: 'http://updates.example/download', keys: [signer.key], fetchImpl: good.fetchImpl }), /https only/);
  await assert.rejects(checkForUpdate({ version: '0.4.0', channel: 'stable' }, { base: BASE, keys: [signer.key], fetchImpl: (async () => new Response('down', { status: 503 })) as typeof fetch }), /answered 503/);
});

test('a copy with no pinned key of its own trusts no manifest at all', () => {
  const { bytes, signature } = manifestOf();
  assert.throws(() => verifyManifest(bytes, signature, []), /not signed with a key this copy trusts/);
  for (const key of UPDATE_KEYS) { assert.match(key.id, /^[a-f0-9]{16}$/); assert.match(key.publicKey, /^[A-Za-z0-9_-]{43}$/); assert.equal(createHash('sha256').update(Buffer.from(key.publicKey, 'base64url')).digest('hex').slice(0, 16), key.id); }
});

test('the installer is kept only if it is exactly the file the signed manifest describes', async () => {
  const { bytes, signature } = manifestOf();
  const manifest = verifyManifest(bytes, signature, [signer.key]);
  const dir = folder();
  const good = host({ 'NAS-Agent-Pro-Setup-0.4.1.exe': installerBytes });
  const path = await downloadInstaller(manifest, dir, { base: BASE, fetchImpl: good.fetchImpl });
  assert.deepEqual(readFileSync(path), installerBytes);
  assert.deepEqual(good.asked, ['/download/channel-stable/NAS-Agent-Pro-Setup-0.4.1.exe']);

  const swapped = Buffer.from(installerBytes); swapped[0] = swapped[0]! ^ 0xff;
  await assert.rejects(downloadInstaller(manifest, dir, { base: BASE, fetchImpl: host({ 'NAS-Agent-Pro-Setup-0.4.1.exe': swapped }).fetchImpl }), /does not match the checksum/);
  assert.equal(existsSync(path), false, 'a wrong file is deleted, including the good one it replaced');
  await assert.rejects(downloadInstaller(manifest, dir, { base: BASE, fetchImpl: host({ 'NAS-Agent-Pro-Setup-0.4.1.exe': Buffer.concat([installerBytes, Buffer.from('x')]) }).fetchImpl }), /larger than the signed manifest/);
  await assert.rejects(downloadInstaller(manifest, dir, { base: BASE, fetchImpl: host({ 'NAS-Agent-Pro-Setup-0.4.1.exe': installerBytes.subarray(0, 10) }).fetchImpl }), /smaller than the signed manifest/);
  await assert.rejects(downloadInstaller(manifest, dir, { base: BASE, fetchImpl: host({}).fetchImpl }), /answered 404/);
  assert.equal(existsSync(path), false);
});

test('the installer must be signed by a pinned publisher and not reported as altered', () => {
  const pinned = ['AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'];
  const read = (status: string, thumbprint: string | null) => () => ({ status, thumbprint });
  assert.equal(checkPublisher('x', pinned, read('Valid', pinned[0]!)).ok, true);
  assert.equal(checkPublisher('x', pinned, read('UnknownError', pinned[0]!)).ok, true, 'a self-signed certificate on a PC that has not trusted it');
  assert.match(String(checkPublisher('x', pinned, read('Valid', 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB')).reason), /not signed by a publisher certificate this copy trusts/);
  assert.match(String(checkPublisher('x', pinned, read('HashMismatch', pinned[0]!)).reason), /HashMismatch/, 'an altered file is refused even with the right certificate');
  assert.match(String(checkPublisher('x', pinned, read('NotSigned', null)).reason), /NotSigned/);
  assert.equal(checkPublisher('x', pinned, read('Valid', null)).ok, false);
  assert.equal(checkPublisher('x', [], read('Valid', pinned[0]!)).ok, false, 'no pinned publisher means nothing is trusted');
  for (const thumbprint of PINNED_PUBLISHERS) assert.match(thumbprint, /^[A-F0-9]{40}$/);
});

test('Windows reads a real signature, and a validly signed file from another publisher is refused', { skip: process.platform !== 'win32' }, () => {
  // node.exe is signed by its own publisher: a real, intact Authenticode signature that is not ours.
  const result = checkPublisher(process.execPath);
  assert.equal(result.ok, false);
  assert.match(String(result.thumbprint), /^[A-F0-9]{40}$/, 'the signer was read');
  assert.match(String(result.reason), /not signed by a publisher certificate this copy trusts/);
  const unsigned = join(folder(), 'plain.exe');
  writeFileSync(unsigned, 'not an executable');
  assert.equal(checkPublisher(unsigned).ok, false);
});

test('an identity pin accepts only a Valid chain with the pinned EKU and root; a thumbprint pin is unaffected', () => {
  const eku = '1.3.6.1.4.1.311.97.123.456.789';
  const identities = [{ eku, rootSubject: 'Microsoft Identity Verification Root Certificate Authority 2020', label: 'test account' }];
  const root = 'CN=Microsoft Identity Verification Root Certificate Authority 2020, O=Microsoft Corporation, L=Redmond, S=Washington, C=US';
  const read = (status: string, ekus: string[], rootSubject: string) => () => ({ status, thumbprint: 'C'.repeat(40), ekus, rootSubject });
  assert.equal(checkPublisher('x', [], read('Valid', ['1.3.6.1.5.5.7.3.3', eku], root), identities).ok, true, 'a rotated leaf from the pinned account');
  assert.equal(checkPublisher('x', [], read('UnknownError', [eku], root), identities).ok, false, 'an untrusted chain never passes by identity');
  assert.equal(checkPublisher('x', [], read('Valid', ['1.3.6.1.4.1.311.97.999'], root), identities).ok, false, 'another account of the same service');
  assert.equal(checkPublisher('x', [], read('Valid', [eku], 'CN=Some Other Root'), identities).ok, false, 'the EKU under another root');
  assert.equal(checkPublisher('x', [], read('HashMismatch', [eku], root), identities).ok, false);
  assert.equal(checkPublisher('x', [], read('Valid', [eku], root), [{ eku: '', rootSubject: '', label: 'blank' }]).ok, false, 'a blank entry matches nothing');
  assert.equal(checkPublisher('x', [], read('Valid', [eku], root)).ok, false, 'the shipped identity list is empty');
  assert.equal(PINNED_PUBLISHER_IDENTITIES.length, 0);
});

test('Windows reports a real signer EKU and chain root that an identity pin can match', { skip: process.platform !== 'win32' }, () => {
  const signature = readAuthenticode(process.execPath);
  assert.equal(signature.status, 'Valid');
  assert.ok(signature.ekus?.includes('1.3.6.1.5.5.7.3.3'), `code-signing EKU read: ${String(signature.ekus)}`);
  assert.ok((signature.rootSubject ?? '').length > 0, 'chain root read');
  const pin = [{ eku: '1.3.6.1.5.5.7.3.3', rootSubject: String(signature.rootSubject), label: 'node.exe publisher root' }];
  assert.equal(checkPublisher(process.execPath, [], readAuthenticode, pin).ok, true, 'the real reader feeds the identity form');
  assert.equal(checkPublisher(process.execPath, [], readAuthenticode, [{ ...pin[0]!, rootSubject: 'CN=Not This Root' }]).ok, false);
});

test('failed attempts are counted per version, so a release that will not install is not tried for ever', () => {
  const dir = folder();
  assert.deepEqual(readUpdateState(dir), { policy: 'notify', failures: {}, history: [] });
  assert.equal(tooManyFailures(readUpdateState(dir), '0.4.1'), false);
  for (let i = 0; i < MAX_ATTEMPTS_PER_VERSION; i += 1) recordFailure(dir, '0.4.1', 'installer exited with 1', new Date('2026-12-08T10:00:00.000Z'));
  const state = readUpdateState(dir);
  assert.equal(tooManyFailures(state, '0.4.1'), true);
  assert.equal(tooManyFailures(state, '0.4.2'), false, 'the next release gets its own attempts');
  assert.deepEqual(state.lastFailure, { version: '0.4.1', at: '2026-12-08T10:00:00.000Z', reason: 'installer exited with 1' });
  assert.equal(setUpdatePolicy(dir, 'automatic').policy, 'automatic');
  assert.equal(readUpdateState(dir).policy, 'automatic');
  writeFileSync(join(dir, 'update-state.json'), '{ broken');
  assert.deepEqual(readUpdateState(dir), { policy: 'notify', failures: {}, history: [] }, 'a damaged record reads as empty');
});

test('signed manifests can carry cross-platform Windows and macOS artifacts', () => {
  const macBytes = Buffer.from('synthetic mac dmg');
  const { bytes, signature } = manifestOf({
    artifacts: {
      'win-x64': { name: 'NAS-Agent-Pro-Setup-0.4.1-win-x64.exe', size: installerBytes.length, sha256: sha(installerBytes) },
      'mac-arm64': { name: 'NAS-Agent-Pro-0.4.1-mac-arm64.dmg', size: macBytes.length, sha256: sha(macBytes) },
    },
    releaseNotes: 'Official 0.4.1 release',
  });
  const manifest = verifyManifest(bytes, signature, [signer.key]);
  assert.equal(artifactFor(manifest, 'win-x64').name, 'NAS-Agent-Pro-Setup-0.4.1-win-x64.exe');
  assert.equal(artifactFor(manifest, 'mac-arm64').name, 'NAS-Agent-Pro-0.4.1-mac-arm64.dmg');
  assert.throws(() => artifactFor(manifest, 'mac-x64'), /No mac-x64 package/);
});

test('an installed copy reports its version and channel; one that names no channel is a developer build', () => {
  const dir = folder();
  assert.throws(() => readInstalled(dir), /not an installed copy/);
  writeFileSync(join(dir, 'VERSION.json'), JSON.stringify({ version: '0.4.0', channel: 'stable', commit: 'abc1234', signed: true }));
  assert.deepEqual(readInstalled(dir), { version: '0.4.0', channel: 'stable', commit: 'abc1234', signed: true });
  writeFileSync(join(dir, 'VERSION.json'), '\uFEFF' + JSON.stringify({ version: '0.3.3', commit: 'abc1234' }));
  assert.equal(readInstalled(dir).channel, 'developer');
  writeFileSync(join(dir, 'VERSION.json'), JSON.stringify({ version: '0.4.0', channel: 'release' }));
  assert.equal(readInstalled(dir).channel, 'developer', 'an unknown channel name is not Stable');
  writeFileSync(join(dir, 'VERSION.json'), JSON.stringify({ version: 'latest' }));
  assert.throws(() => readInstalled(dir), /no release version/);
});

test('the installer is started silently over the install folder, with the folder as one argument, and the outcome is settled later', () => {
  const dir = folder();
  const state = folder();
  const installer = join(dir, 'NAS-Agent-Pro-Setup-0.4.1.exe');
  writeFileSync(installer, installerBytes);
  const calls: { file: string; args: string[] }[] = [];
  const started = new Date('2026-12-08T10:00:00.000Z');
  assert.equal(settlePending(state, '0.4.0'), 'none');
  startInstaller(installer, 'C:\\Users\\someone\\AppData\\Local\\Programs\\NAS Agent Pro', state, '0.4.1', (file, args) => { calls.push({ file, args }); }, started);
  assert.deepEqual(calls, [{ file: installer, args: ['/S', '/D=C:\\Users\\someone\\AppData\\Local\\Programs\\NAS Agent Pro', '/noshortcuts'] }]);
  assert.equal(existsSync(join(state, UPDATE_PENDING_FILE)), true);

  assert.equal(settlePending(state, '0.4.0', new Date(started.getTime() + 60_000)), 'waiting', 'the installer may still be running');
  assert.equal(settlePending(state, '0.4.1', new Date(started.getTime() + 120_000)), 'installed');
  assert.equal(existsSync(join(state, UPDATE_PENDING_FILE)), false);
  assert.equal(tooManyFailures(readUpdateState(state), '0.4.1'), false);

  // The installer rolls back when it fails, so "still the old version after the grace time" is a failed attempt, and it is counted.
  for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_VERSION; attempt += 1) {
    startInstaller(installer, dir, state, '0.4.1', () => undefined, started);
    assert.equal(settlePending(state, '0.4.0', new Date(started.getTime() + 11 * 60_000)), 'failed');
  }
  assert.equal(tooManyFailures(readUpdateState(state), '0.4.1'), true);
  assert.throws(() => startInstaller(join(dir, 'missing.exe'), dir, state, '0.4.1', () => undefined), /missing/);
});

test('resolveInstallRoot finds VERSION.json across macOS .app bundle levels and Windows install layout', () => {
  // Layout A: <App>.app/Contents/Resources/daemon/dist/src -> VERSION.json at Contents/Resources (3 levels up)
  const appA = folder();
  const resA = join(appA, 'NAS Agent Pro.app', 'Contents', 'Resources');
  const fromA = join(resA, 'daemon', 'dist', 'src');
  mkdirSync(fromA, { recursive: true });
  writeFileSync(join(resA, 'VERSION.json'), JSON.stringify({ version: '0.4.1', channel: 'stable', commit: 'abcdef1', signed: true }));
  assert.equal(resolveInstallRoot(fromA, 'darwin'), resA);
  assert.equal(readInstalled(resolveInstallRoot(fromA, 'darwin')).version, '0.4.1');

  // Layout B: 4 levels up from daemon/dist/src
  const appB = folder();
  const resB = join(appB, 'Contents', 'Resources');
  const fromB = join(resB, 'app', 'daemon', 'dist', 'src');
  mkdirSync(fromB, { recursive: true });
  writeFileSync(join(resB, 'VERSION.json'), JSON.stringify({ version: '0.4.2', channel: 'beta', commit: 'abcdef1', signed: true }));
  assert.equal(resolveInstallRoot(fromB, 'darwin'), resB);
  assert.equal(readInstalled(resolveInstallRoot(fromB, 'darwin')).channel, 'beta');

  // Layout C: 5 levels up fallback
  const appC = folder();
  const fromC = join(appC, 'app', 'resources', 'daemon', 'dist', 'src');
  mkdirSync(fromC, { recursive: true });
  writeFileSync(join(appC, 'VERSION.json'), JSON.stringify({ version: '0.4.3', channel: 'stable', commit: 'abcdef1', signed: true }));
  assert.equal(resolveInstallRoot(fromC, 'darwin'), appC);
  assert.equal(resolveInstallRoot(fromC, 'win32'), appC);

  // Explicit env override always wins
  assert.equal(resolveInstallRoot(fromC, 'darwin', '/custom/root'), '/custom/root');
});

test('macOS DMG update verifies SHA-256 and returns structured downloaded result without spawning Windows Setup.exe', () => {
  const dir = folder();
  const state = folder();
  const dmgPath = join(dir, 'NAS-Agent-Pro-0.4.1-mac-arm64.dmg');
  const dmgBytes = Buffer.from('synthetic macOS DMG payload');
  writeFileSync(dmgPath, dmgBytes);

  const result = verifyMacDmgUpdate(dmgPath, sha(dmgBytes));
  assert.deepEqual(result, {
    status: 'downloaded',
    installerPath: dmgPath,
    message: 'Verified macOS DMG downloaded; open the DMG to replace NAS Agent Pro.app while preserving Keychain identity and settings.',
  });

  // startInstaller must never spawn a .dmg with Windows /S flags.
  assert.throws(() => startInstaller(dmgPath, dir, state, '0.4.1', () => { throw new Error('must not execute'); }), /DMG/i);

  // Tampered DMG fails SHA-256 verification and is deleted.
  assert.throws(() => verifyMacDmgUpdate(dmgPath, '0'.repeat(64)), /SHA-256/);
  assert.equal(existsSync(dmgPath), false, 'tampered DMG is removed');
  assert.throws(() => verifyMacDmgUpdate(dmgPath, sha(dmgBytes)), /missing/);
  assert.throws(() => verifyMacDmgUpdate(join(dir, 'Setup.exe'), sha(dmgBytes)), /\.dmg/);
});

test('a real program started from a folder with spaces receives the folder argument whole', { skip: process.platform !== 'win32' }, async () => {
  // A stand-in for the installer: a tiny program, compiled here with the C# compiler that ships with Windows, that writes the
  // arguments it received to a file. It lives where the real installer does: under a folder whose name has spaces.
  const csc = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!existsSync(csc)) return; // no compiler on this PC: the argument list itself is checked by the test above
  const dir = join(folder(), 'NAS Agent Pro', 'state', 'updates');
  mkdirSync(dir, { recursive: true });
  const state = folder();
  const source = join(dir, 'echo.cs');
  const out = join(state, 'received.txt');
  writeFileSync(source, 'using System;using System.IO;static class P{static void Main(string[] a){File.WriteAllLines(Environment.GetEnvironmentVariable("NAS_ECHO_OUT"),a);}}');
  const exe = join(dir, 'NAS-Agent-Pro-Setup-0.4.1.exe');
  const built = spawnSync(csc, ['/nologo', '/target:winexe', `/out:${exe}`, source], { encoding: 'utf8' });
  assert.equal(built.status, 0, built.stdout + built.stderr);
  const target = 'C:\\Users\\some one\\AppData\\Local\\Programs\\NAS Agent Pro';
  process.env.NAS_ECHO_OUT = out;
  try {
    startInstaller(exe, target, state, '0.4.1');
    for (let i = 0; i < 100 && !existsSync(out); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(existsSync(out), true, 'the program ran from a path with spaces');
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(readFileSync(out, 'utf8').trim().split(/\r?\n/), ['/S', `/D=${target}`, '/noshortcuts']);
  } finally { delete process.env.NAS_ECHO_OUT; }
});
