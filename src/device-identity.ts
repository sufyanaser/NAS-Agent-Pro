// The identity of one installed copy: an Ed25519 key pair made on this PC at first run. The private key never leaves the PC and is stored
// wrapped by Windows DPAPI for the current Windows user, so a copy of the file is useless on another PC or under another account.
// The device id is the first 32 hex characters of the SHA-256 of the first public key, so nobody can claim an id without holding its key.
// Nothing here talks to the network: registering the device on a relay is a separate step that needs the owner's consent (src/enroll.ts).
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEVICE_IDENTITY_FILE = 'device-identity.json';
/** A rotated key waits here until the relay has accepted it; see rotateIdentity. */
export const DEVICE_IDENTITY_NEXT_FILE = 'device-identity.next.json';
export const PROTOCOL = 'nas-agent.v2';
const DEVICE_ID = /^[a-f0-9]{32}$/;
const PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/;
const DPAPI_ENTROPY = 'NAS Agent Pro device key v1';
const KEYCHAIN_SERVICE = 'net.nascw.nas-agent-pro.device-key';
const KEYCHAIN_ACCOUNT = 'device-key-wrap-v1';

/** Wraps and unwraps the private key. The default is DPAPI for the current Windows user; tests pass their own. */
export interface KeyProtector { readonly name: string; protect(plain: Buffer): Buffer; unprotect(blob: Buffer): Buffer }

export interface DeviceIdentity {
  readonly deviceId: string;
  /** Raw 32-byte Ed25519 public key, base64url. */
  readonly publicKey: string;
  readonly createdAt: string;
  readonly protection: string;
  /** True once the key was rotated: the id still comes from the first key, so this key can no longer enroll under it. */
  readonly rotated: boolean;
  /** Ed25519 signature of the UTF-8 text, base64url. */
  sign(text: string): string;
}

interface IdentityFile { version: 1; deviceId: string; publicKey: string; protectedPrivateKey: string; protection: string; createdAt: string; rotatedAt?: string }

const sha256Hex = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');
export const deviceIdOf = (publicKey: string): string => sha256Hex(Buffer.from(publicKey, 'base64url')).slice(0, 32);

function runDpapi(operation: 'protect' | 'unprotect', data: Buffer): Buffer {
  if (process.platform !== 'win32') throw new Error('Device keys are protected with Windows DPAPI; this platform has none.');
  // The fixed script reads base64 from standard input and writes base64 to standard output: the key is never an argument or a file.
  const script = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;"
    + "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());"
    + `$e=[Text.Encoding]::UTF8.GetBytes('${DPAPI_ENTROPY}');`
    + "$s=[Security.Cryptography.DataProtectionScope]::CurrentUser;"
    + "if($env:NAS_DPAPI_OP -eq 'protect'){$o=[Security.Cryptography.ProtectedData]::Protect($b,$e,$s)}else{$o=[Security.Cryptography.ProtectedData]::Unprotect($b,$e,$s)};"
    + "[Console]::Out.Write([Convert]::ToBase64String($o))";
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    input: data.toString('base64'), encoding: 'utf8', windowsHide: true, timeout: 30_000,
    env: { ...process.env, NAS_DPAPI_OP: operation },
  });
  const out = (result.stdout ?? '').trim();
  if (result.status !== 0 || !/^[A-Za-z0-9+/=]+$/.test(out)) {
    throw new Error(`Windows could not ${operation} the device key (${result.error?.message ?? `exit ${String(result.status)}`}). It can be read only by the Windows user who created it.`);
  }
  return Buffer.from(out, 'base64');
}

export const dpapiProtector = (): KeyProtector => ({
  name: 'dpapi-current-user',
  protect: (plain) => runDpapi('protect', plain),
  unprotect: (blob) => runDpapi('unprotect', blob),
});

function readOrCreateMacKeychainKey(createIfMissing: boolean): Buffer {
  if (process.platform !== 'darwin') throw new Error('macOS Keychain protection is available on macOS only.');
  const find = spawnSync('/usr/bin/security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT, '-w'], {
    encoding: 'utf8', timeout: 15_000,
  });
  const found = (find.stdout ?? '').trim();
  if (find.status === 0 && /^[a-f0-9]{64}$/i.test(found)) return Buffer.from(found, 'hex');
  if (!createIfMissing) {
    throw new Error(`macOS Keychain could not read the device wrapping key (exit ${String(find.status)}). Grant Keychain access or reset the device identity.`);
  }
  const key = randomBytes(32);
  const add = spawnSync('/usr/bin/security', ['add-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT, '-w', key.toString('hex'), '-U'], {
    encoding: 'utf8', timeout: 15_000,
  });
  if (add.status !== 0) {
    key.fill(0);
    throw new Error(`macOS Keychain could not store the device wrapping key (exit ${String(add.status)}).`);
  }
  return key;
}

/** Wraps the private key using AES-256-GCM with a 256-bit wrapping key stored in the user's macOS Keychain. */
export const keychainProtector = (): KeyProtector => ({
  name: 'macos-keychain',
  protect(plain: Buffer): Buffer {
    const wrapKey = readOrCreateMacKeychainKey(true);
    try {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', wrapKey, iv);
      const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), enc]);
    } finally { wrapKey.fill(0); }
  },
  unprotect(blob: Buffer): Buffer {
    if (blob.length < 29) throw new Error('The Keychain-protected device key blob is truncated.');
    const wrapKey = readOrCreateMacKeychainKey(false);
    try {
      const decipher = createDecipheriv('aes-256-gcm', wrapKey, blob.subarray(0, 12));
      decipher.setAuthTag(blob.subarray(12, 28));
      return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]);
    } finally { wrapKey.fill(0); }
  },
});

/** Selects the native OS credential protector: Windows DPAPI on win32, macOS Keychain on darwin. */
export function platformProtector(): KeyProtector {
  if (process.platform === 'win32') return dpapiProtector();
  if (process.platform === 'darwin') return keychainProtector();
  throw new Error(`No native credential store protector is configured for platform "${process.platform}".`);
}

function fromKey(file: IdentityFile, privateKey: KeyObject): DeviceIdentity {
  return {
    deviceId: file.deviceId, publicKey: file.publicKey, createdAt: file.createdAt, protection: file.protection,
    rotated: deviceIdOf(file.publicKey) !== file.deviceId,
    sign: (text) => sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64url'),
  };
}

function newKeyFile(protector: KeyProtector, deviceId?: string, createdAt?: string): { file: IdentityFile; privateKey: KeyObject } {
  const pair = generateKeyPairSync('ed25519');
  const publicKey = String((pair.publicKey.export({ format: 'jwk' }) as { x?: string }).x ?? '');
  if (!PUBLIC_KEY.test(publicKey)) throw new Error('The generated public key has an unexpected form');
  const pkcs8 = pair.privateKey.export({ format: 'der', type: 'pkcs8' });
  const now = new Date().toISOString();
  const file: IdentityFile = {
    version: 1, deviceId: deviceId ?? deviceIdOf(publicKey), publicKey,
    protectedPrivateKey: protector.protect(pkcs8).toString('base64'), protection: protector.name,
    createdAt: createdAt ?? now, ...(deviceId ? { rotatedAt: now } : {}),
  };
  pkcs8.fill(0);
  return { file, privateKey: pair.privateKey };
}

function parse(path: string): IdentityFile {
  let file: Partial<IdentityFile>;
  try { file = JSON.parse(readFileSync(path, 'utf8')) as Partial<IdentityFile>; }
  catch { throw new Error(`The device identity file cannot be read: ${path}`); }
  if (file.version !== 1 || !DEVICE_ID.test(String(file.deviceId)) || !PUBLIC_KEY.test(String(file.publicKey))
    || typeof file.protectedPrivateKey !== 'string' || typeof file.protection !== 'string' || typeof file.createdAt !== 'string') {
    throw new Error(`The device identity file is damaged: ${path}`);
  }
  return file as IdentityFile;
}

function open(path: string, protector: KeyProtector): DeviceIdentity {
  const file = parse(path);
  if (file.protection !== protector.name) throw new Error(`The device key was protected with "${file.protection}", which this build cannot open.`);
  let pkcs8: Buffer;
  try { pkcs8 = protector.unprotect(Buffer.from(file.protectedPrivateKey, 'base64')); }
  catch (error) { throw new Error(`${error instanceof Error ? error.message : String(error)} ${RESET_HINT}`); }
  let privateKey: KeyObject;
  try { privateKey = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' }); }
  finally { pkcs8.fill(0); }
  const derived = String((createPublicKey(privateKey).export({ format: 'jwk' }) as { x?: string }).x ?? '');
  if (derived !== file.publicKey) throw new Error('The device key does not match its public key; the identity file was altered.');
  return fromKey(file, privateKey);
}

/** Appended to every "the key cannot be used" error, so the owner is told the one supported way out. */
export const RESET_HINT = 'If this key can no longer be used (an administrator reset the Windows password, the profile was moved, or the relay no longer accepts it), the owner can set it aside with the command "remote-reset-identity yes"; this PC then gets a new identity and must be linked again.';

/**
 * Sets the identity aside so the next start makes a new one. Run only by the owner, by name, never automatically: the old identity's
 * registration and every connector linked to it stop working. The old file is renamed, not deleted.
 */
export function resetIdentity(stateDir: string, now: Date = new Date()): { setAside: string | null } {
  rmSync(join(stateDir, DEVICE_IDENTITY_NEXT_FILE), { force: true });
  const path = join(stateDir, DEVICE_IDENTITY_FILE);
  if (!existsSync(path)) return { setAside: null };
  const aside = `device-identity.replaced-${now.toISOString().replace(/[:.]/g, '-')}.json`;
  renameSync(path, join(stateDir, aside));
  return { setAside: aside };
}

/** Changes whenever the identity file is created, replaced or removed; the daemon watches it to pick up a rotation or a reset. */
export function identityStamp(stateDir: string): string {
  try {
    const s = statSync(join(stateDir, DEVICE_IDENTITY_FILE), { bigint: true });
    return `${s.dev}:${s.ino}:${s.mtimeNs}:${s.size}`;
  } catch { return 'none'; }
}

export const hasIdentity = (stateDir: string): boolean => existsSync(join(stateDir, DEVICE_IDENTITY_FILE));

/** Public facts only (no key is opened): for status displays. */
export function describeIdentity(stateDir: string): { deviceId: string; publicKeyFingerprint: string; protection: string; createdAt: string; rotatedAt?: string; rotationPending: boolean } | undefined {
  if (!hasIdentity(stateDir)) return undefined;
  const file = parse(join(stateDir, DEVICE_IDENTITY_FILE));
  return {
    deviceId: file.deviceId, publicKeyFingerprint: sha256Hex(Buffer.from(file.publicKey, 'base64url')).slice(0, 16), protection: file.protection,
    createdAt: file.createdAt, ...(file.rotatedAt ? { rotatedAt: file.rotatedAt } : {}), rotationPending: existsSync(join(stateDir, DEVICE_IDENTITY_NEXT_FILE)),
  };
}

/** Opens the identity of this install. Never creates one. */
export function loadIdentity(stateDir: string, protector: KeyProtector = platformProtector()): DeviceIdentity | undefined {
  return hasIdentity(stateDir) ? open(join(stateDir, DEVICE_IDENTITY_FILE), protector) : undefined;
}

/**
 * The identity of this install, made once. An existing file is never replaced: if it cannot be opened the caller gets the error, because
 * a silently regenerated identity would orphan the device's registration and every connector linked to it.
 */
export function loadOrCreateIdentity(stateDir: string, protector: KeyProtector = platformProtector()): DeviceIdentity {
  const path = join(stateDir, DEVICE_IDENTITY_FILE);
  if (existsSync(path)) return open(path, protector);
  const { file, privateKey } = newKeyFile(protector);
  // "wx": two starts at the same moment cannot both write; the loser reads the winner's file.
  try { writeFileSync(path, JSON.stringify(file, null, 2), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return open(path, protector); throw error; }
  return fromKey(file, privateKey);
}

/** Step one of a rotation: a new key for the same device id, kept beside the current one until the relay accepts it. */
export function prepareRotation(stateDir: string, protector: KeyProtector = platformProtector()): { next: DeviceIdentity; proofText: (origin: string) => string } {
  const current = parse(join(stateDir, DEVICE_IDENTITY_FILE));
  const { file, privateKey } = newKeyFile(protector, current.deviceId, current.createdAt);
  writeFileSync(join(stateDir, DEVICE_IDENTITY_NEXT_FILE), JSON.stringify(file, null, 2), { mode: 0o600 });
  return { next: fromKey(file, privateKey), proofText: (origin) => rotationText(origin, file.deviceId, file.publicKey) };
}

/** Step two: the relay accepted the new key, so it becomes the identity. */
export function commitRotation(stateDir: string): void {
  renameSync(join(stateDir, DEVICE_IDENTITY_NEXT_FILE), join(stateDir, DEVICE_IDENTITY_FILE));
}

export function discardRotation(stateDir: string): void { rmSync(join(stateDir, DEVICE_IDENTITY_NEXT_FILE), { force: true }); }

export function loadPendingRotation(stateDir: string, protector: KeyProtector = platformProtector()): DeviceIdentity | undefined {
  const path = join(stateDir, DEVICE_IDENTITY_NEXT_FILE);
  return existsSync(path) ? open(path, protector) : undefined;
}

// ---- what gets signed. The relay builds the same texts (relay/src/device-auth.ts); the origin binds a signature to one relay. ----

export const enrollText = (origin: string, nonce: string, publicKey: string): string => `${PROTOCOL} enroll\n${origin}\n${nonce}\n${publicKey}`;
export const rotationText = (origin: string, deviceId: string, newPublicKey: string): string => `${PROTOCOL} rotate\n${origin}\n${deviceId}\n${newPublicKey}`;
export const requestText = (origin: string, method: string, pathname: string, deviceId: string, timestamp: string, nonce: string, bodySha256: string): string =>
  `${PROTOCOL} request\n${origin}\n${method.toUpperCase()}\n${pathname}\n${deviceId}\n${timestamp}\n${nonce}\n${bodySha256}`;

export interface SignedRequest { deviceId: string; timestamp: string; nonce: string; signature: string }

/** One signed request: valid for a short time and for one use, so a captured copy cannot be replayed. */
export function signRequest(identity: DeviceIdentity, origin: string, method: string, pathname: string, body = '', now: number = Date.now()): SignedRequest {
  const timestamp = String(now);
  const nonce = randomBytes(16).toString('hex');
  return { deviceId: identity.deviceId, timestamp, nonce, signature: identity.sign(requestText(origin, method, pathname, identity.deviceId, timestamp, nonce, sha256Hex(body))) };
}

export const signedHeaders = (signed: SignedRequest): Record<string, string> => ({
  'x-nas-device': signed.deviceId, 'x-nas-timestamp': signed.timestamp, 'x-nas-nonce': signed.nonce, 'x-nas-signature': signed.signature,
});

/** A WebSocket cannot carry headers, so the same four values travel as subprotocol entries. */
export const signedProtocols = (signed: SignedRequest): string[] => [PROTOCOL, `d.${signed.deviceId}`, `t.${signed.timestamp}`, `n.${signed.nonce}`, `s.${signed.signature}`];
