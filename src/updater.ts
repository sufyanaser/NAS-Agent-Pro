// Updates for an installed copy. An update is accepted only when all of this holds:
//   1. its manifest carries an Ed25519 signature by a pinned update key (src/update-keys.ts); the key itself never leaves the owner's
//      signing PC, so nothing built by CI or by anyone else can produce one;
//   2. the manifest is for this product and for the channel this copy was built for (stable, beta or developer);
//   3. its version is higher than the installed one (no downgrade, no replay of an old release);
//   4. the downloaded installer has the size and SHA-256 the signed manifest states;
//   5. the installer's Authenticode signer is a pinned publisher certificate and Windows does not report the file as altered.
// A SHA-256 published next to a file proves nothing about who published it, so it is never trusted by itself: it counts only because
// it is inside the signed manifest. Nothing here runs by itself: checking and applying are owner-run commands (src/cli.ts).
import { createHash, createPublicKey, verify } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { PINNED_PUBLISHER_IDENTITIES, PINNED_PUBLISHERS, UPDATE_KEYS, type PublisherIdentity, type UpdateKey } from './update-keys.js';

export const PRODUCT = 'NAS Agent Pro';
export const UPDATE_CHANNELS = ['stable', 'beta', 'developer'] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];
export const UPDATE_POLICIES = ['automatic', 'notify', 'manual', 'paused'] as const;
export type UpdatePolicy = (typeof UPDATE_POLICIES)[number];
export const UPDATE_PLATFORMS = ['win-x64', 'mac-arm64', 'mac-x64'] as const;
export type UpdatePlatform = (typeof UPDATE_PLATFORMS)[number];
/** Centralized official update service on agent.nascw.net (backed by signed GitHub Releases). */
export const DEFAULT_UPDATE_BASE = 'https://agent.nascw.net/updates';
export const UPDATE_STATE_FILE = 'update-state.json';
const MAX_MANIFEST_BYTES = 16_384;
const MAX_INSTALLER_BYTES = 1_500_000_000;
const VERSION = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/;
const SHA256 = /^[a-f0-9]{64}$/;
const INSTALLER_NAME = /^NAS-Agent-Pro-Setup-\d{1,5}\.\d{1,5}\.\d{1,5}(?:-win-x64)?\.exe$/;
const MAC_ARTIFACT_NAME = /^NAS-Agent-Pro-\d{1,5}\.\d{1,5}\.\d{1,5}-mac-(?:arm64|x64)\.dmg$/;

export interface UpdateArtifact { name: string; size: number; sha256: string }
export interface UpdateManifest {
  product: string; channel: UpdateChannel; version: string; commit: string; publishedAt: string;
  installer: UpdateArtifact;
  artifacts?: Partial<Record<UpdatePlatform, UpdateArtifact>>;
  releaseNotes?: string;
  /** Which pinned key signed it. */
  keyId: string;
}

export const isChannel = (value: unknown): value is UpdateChannel => (UPDATE_CHANNELS as readonly unknown[]).includes(value);
export const isUpdatePolicy = (value: unknown): value is UpdatePolicy => (UPDATE_POLICIES as readonly unknown[]).includes(value);

export function currentPlatform(platform: NodeJS.Platform = process.platform, arch: string = process.arch): UpdatePlatform {
  if (platform === 'darwin') return arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  return 'win-x64';
}

export function artifactFor(manifest: UpdateManifest, platform: UpdatePlatform = currentPlatform()): UpdateArtifact {
  const chosen = manifest.artifacts?.[platform];
  if (chosen) return chosen;
  if (platform === 'win-x64') return manifest.installer;
  throw new Error(`No ${platform} package is published in release ${manifest.version}`);
}

/** Negative when a is older than b, zero when equal, positive when newer. Only plain x.y.z versions are releases. */
export function compareVersions(a: string, b: string): number {
  const pa = VERSION.exec(a); const pb = VERSION.exec(b);
  if (!pa || !pb) throw new Error(`Not a release version: ${!pa ? a : b}`);
  for (let i = 1; i <= 3; i += 1) { const d = Number(pa[i]) - Number(pb[i]); if (d !== 0) return d; }
  return 0;
}

/** The exact text a manifest is signed over: its bytes as published, with nothing parsed or rewritten in between. */
export function verifyManifest(bytes: Buffer, signature: string, keys: readonly UpdateKey[] = UPDATE_KEYS): UpdateManifest {
  if (bytes.length === 0 || bytes.length > MAX_MANIFEST_BYTES) throw new Error('The update manifest is empty or too large');
  if (!/^[A-Za-z0-9_-]{86}$/.test(signature.trim())) throw new Error('The update manifest has no valid signature');
  let raw: Partial<UpdateManifest> & { installer?: Partial<UpdateManifest['installer']> };
  try { raw = JSON.parse(bytes.toString('utf8')) as typeof raw; } catch { throw new Error('The update manifest is not JSON'); }
  const key = keys.find((candidate) => candidate.id === raw.keyId);
  if (!key) throw new Error('The update manifest was not signed with a key this copy trusts');
  const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key.publicKey }, format: 'jwk' });
  if (!verify(null, bytes, publicKey, Buffer.from(signature.trim(), 'base64url'))) throw new Error('The signature on the update manifest is not valid');
  // Only now, with the bytes proven to come from the holder of the update key, is the content looked at.
  const installer: Partial<UpdateManifest['installer']> = raw.installer ?? {};
  if (raw.product !== PRODUCT) throw new Error('The update manifest is for another product');
  if (!isChannel(raw.channel)) throw new Error('The update manifest names no known channel');
  if (typeof raw.version !== 'string' || !VERSION.test(raw.version)) throw new Error('The update manifest has no release version');
  if (typeof raw.commit !== 'string' || !/^[a-f0-9]{7,40}$/.test(raw.commit)) throw new Error('The update manifest has no commit');
  if (typeof raw.publishedAt !== 'string' || Number.isNaN(Date.parse(raw.publishedAt))) throw new Error('The update manifest has no publication time');
  const expectedWinNames = [`NAS-Agent-Pro-Setup-${raw.version}.exe`, `NAS-Agent-Pro-Setup-${raw.version}-win-x64.exe`];
  if (typeof installer.name !== 'string' || !INSTALLER_NAME.test(installer.name) || !expectedWinNames.includes(installer.name)) throw new Error('The update manifest names an unexpected installer file');
  if (!Number.isInteger(installer.size) || installer.size! <= 0 || installer.size! > MAX_INSTALLER_BYTES) throw new Error('The update manifest states an impossible installer size');
  if (typeof installer.sha256 !== 'string' || !SHA256.test(installer.sha256)) throw new Error('The update manifest has no installer checksum');
  let artifacts: Partial<Record<UpdatePlatform, UpdateArtifact>> | undefined;
  if (raw.artifacts !== undefined) {
    if (raw.artifacts === null || typeof raw.artifacts !== 'object' || Array.isArray(raw.artifacts)) throw new Error('The update manifest has invalid platform artifacts');
    artifacts = {};
    for (const platform of UPDATE_PLATFORMS) {
      const entry = (raw.artifacts as Record<string, Partial<UpdateArtifact> | undefined>)[platform];
      if (!entry) continue;
      const validName = platform === 'win-x64'
        ? (typeof entry.name === 'string' && INSTALLER_NAME.test(entry.name) && expectedWinNames.includes(entry.name))
        : (typeof entry.name === 'string' && MAC_ARTIFACT_NAME.test(entry.name) && entry.name === `NAS-Agent-Pro-${raw.version}-${platform}.dmg`);
      if (!validName) throw new Error(`The update manifest names an unexpected ${platform} artifact`);
      if (!Number.isInteger(entry.size) || entry.size! <= 0 || entry.size! > MAX_INSTALLER_BYTES) throw new Error(`The update manifest states an impossible ${platform} artifact size`);
      if (typeof entry.sha256 !== 'string' || !SHA256.test(entry.sha256)) throw new Error(`The update manifest has no ${platform} checksum`);
      artifacts[platform] = { name: entry.name!, size: entry.size!, sha256: entry.sha256 };
    }
  }
  const releaseNotes = typeof raw.releaseNotes === 'string' ? raw.releaseNotes.slice(0, 4_000) : undefined;
  return { product: raw.product, channel: raw.channel, version: raw.version, commit: raw.commit, publishedAt: raw.publishedAt, keyId: key.id,
    installer: { name: installer.name, size: installer.size!, sha256: installer.sha256 },
    ...(artifacts ? { artifacts } : {}), ...(releaseNotes ? { releaseNotes } : {}) };
}

export interface Installed { version: string; channel: UpdateChannel }
export type UpdateDecision = { update: true } | { update: false; reason: string };

/** Whether a verified manifest is an update for this copy. Never true for another channel or for a version that is not higher. */
export function decideUpdate(manifest: UpdateManifest, installed: Installed): UpdateDecision {
  if (manifest.channel !== installed.channel) return { update: false, reason: `The manifest is for the ${manifest.channel} channel; this copy is on ${installed.channel}` };
  const order = compareVersions(manifest.version, installed.version);
  if (order === 0) return { update: false, reason: `Version ${installed.version} is already installed` };
  if (order < 0) return { update: false, reason: `Version ${manifest.version} is older than the installed ${installed.version}; downgrades are refused` };
  return { update: true };
}

const channelUrl = (base: string, channel: UpdateChannel, file: string): URL => {
  const url = new URL(`${base.replace(/\/+$/, '')}/channel-${channel}/${file}`);
  if (url.protocol !== 'https:') throw new Error('Updates are fetched over https only');
  return url;
};

async function fetchSmall(url: URL, fetchImpl: typeof fetch): Promise<Buffer | null> {
  const reply = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
  if (reply.status === 404) return null;
  if (!reply.ok) throw new Error(`The update server answered ${reply.status} for ${url.pathname.split('/').pop() ?? ''}`);
  const data = Buffer.from(await reply.arrayBuffer());
  if (data.length > MAX_MANIFEST_BYTES) throw new Error('The update server sent an oversized file');
  return data;
}

export interface UpdateCheck { available: boolean; reason?: string; manifest?: UpdateManifest }

/** Asks the channel whether a newer signed release exists. Reads two small files; downloads no installer. */
export async function checkForUpdate(installed: Installed, options: { base?: string; keys?: readonly UpdateKey[]; fetchImpl?: typeof fetch } = {}): Promise<UpdateCheck> {
  const base = options.base ?? DEFAULT_UPDATE_BASE;
  const fetchImpl = options.fetchImpl ?? fetch;
  const bytes = await fetchSmall(channelUrl(base, installed.channel, `update-${installed.channel}.json`), fetchImpl);
  if (!bytes) return { available: false, reason: `No release is published on the ${installed.channel} channel` };
  const signature = await fetchSmall(channelUrl(base, installed.channel, `update-${installed.channel}.json.sig`), fetchImpl);
  // An unsigned manifest is not an "unverified update": it is nothing. The copy keeps what it has.
  if (!signature) throw new Error('The update manifest is not signed; it was ignored');
  const manifest = verifyManifest(bytes, signature.toString('utf8'), options.keys);
  const decision = decideUpdate(manifest, installed);
  return decision.update ? { available: true, manifest } : { available: false, reason: decision.reason, manifest };
}

/** Downloads the installer named in a verified manifest and keeps it only if its size and SHA-256 are the ones the manifest states. */
export async function downloadInstaller(manifest: UpdateManifest, folder: string, options: { base?: string; fetchImpl?: typeof fetch; platform?: UpdatePlatform } = {}): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const artifact = artifactFor(manifest, options.platform ?? currentPlatform());
  mkdirSync(folder, { recursive: true });
  const target = join(folder, artifact.name);
  rmSync(target, { force: true });
  const reply = await fetchImpl(channelUrl(options.base ?? DEFAULT_UPDATE_BASE, manifest.channel, artifact.name), { redirect: 'follow', signal: AbortSignal.timeout(1_800_000) });
  if (!reply.ok || !reply.body) throw new Error(`The update server answered ${reply.status} for the installer`);
  const hash = createHash('sha256');
  let size = 0;
  const out = createWriteStream(target, { flags: 'wx' });
  try {
    for await (const chunk of reply.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      // Stop as soon as the file is larger than the signed size: a wrong file is not written to the end.
      if (size > artifact.size) throw new Error('The downloaded installer is larger than the signed manifest states');
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise<void>((resolve) => out.once('drain', resolve));
    }
    await new Promise<void>((resolve, reject) => { out.once('error', reject); out.end(resolve); });
    if (size !== artifact.size) throw new Error('The downloaded installer is smaller than the signed manifest states');
    if (hash.digest('hex') !== artifact.sha256) throw new Error('The downloaded installer does not match the checksum in the signed manifest');
    return target;
  } catch (error) {
    out.destroy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    rmSync(target, { force: true });
    throw error;
  }
}

export interface PublisherCheck { ok: boolean; status: string; thumbprint: string | null; reason?: string }
/** ekus: the signer certificate's EKU OIDs; rootSubject: the subject of the last certificate in its chain. Both only for identity pins. */
export type SignatureReader = (file: string) => { status: string; thumbprint: string | null; ekus?: readonly string[]; rootSubject?: string };

/** Reads the Authenticode signature of a file with Windows PowerShell. The path travels in an environment variable, never in the script. */
export const readAuthenticode: SignatureReader = (file) => {
  if (process.platform !== 'win32') throw new Error('Authenticode signatures can be read on Windows only');
  const script = "$ErrorActionPreference='Stop';$s=Get-AuthenticodeSignature -LiteralPath $env:NAS_SIG_FILE;$c=$s.SignerCertificate;$e='';$r='';"
    + "if($c){$e=(@($c.EnhancedKeyUsageList|ForEach-Object{$_.ObjectId}) -join ',');$h=New-Object Security.Cryptography.X509Certificates.X509Chain;"
    + "$h.ChainPolicy.RevocationMode='NoCheck';[void]$h.Build($c);$r=$h.ChainElements[$h.ChainElements.Count-1].Certificate.Subject};"
    + "[Console]::Out.Write(($s.Status.ToString())+'|'+$(if($c){$c.Thumbprint}else{''})+'|'+$e+'|'+$r)";
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: 120_000, env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'psmodulepath')),
      PSModulePath: join(dirname(powershell), 'Modules'), NAS_SIG_FILE: file } });
  const [status = '', thumbprint = '', ekus = '', ...root] = (result.stdout ?? '').trim().split('|');
  if (result.status !== 0 || !status) throw new Error(`Windows could not read the signature of the installer (${result.error?.message ?? `exit ${String(result.status)}`})`);
  return { status, thumbprint: /^[A-Fa-f0-9]{40}$/.test(thumbprint) ? thumbprint.toUpperCase() : null, ekus: ekus.split(',').filter(Boolean), rootSubject: root.join('|') };
};

/**
 * The installer must be signed by a pinned publisher. Two forms:
 * - Thumbprint (PINNED_PUBLISHERS): the current certificate is self-signed, so on a PC that has not chosen to trust it Windows reports
 *   "UnknownError" (an untrusted root) for a file that is intact; that is accepted, because the certificate is identified by its pinned
 *   thumbprint and the file's bytes are already bound to the signed manifest.
 * - Identity (PINNED_PUBLISHER_IDENTITIES), for public-CA signing with rotating leaf certificates: only a "Valid" signature (a chain to a
 *   trusted root) whose signer carries the pinned EKU OID and whose chain ends at the pinned root. "UnknownError" never passes this form.
 * A file Windows reports as altered, unsigned or unreadable is refused whatever its certificate.
 */
export function checkPublisher(file: string, pinned: readonly string[] = PINNED_PUBLISHERS, read: SignatureReader = readAuthenticode,
  identities: readonly PublisherIdentity[] = PINNED_PUBLISHER_IDENTITIES): PublisherCheck {
  const { status, thumbprint, ekus = [], rootSubject = '' } = read(file);
  if (!['Valid', 'UnknownError'].includes(status)) return { ok: false, status, thumbprint, reason: `Windows reports the installer's signature as ${status}` };
  if (thumbprint && pinned.map((entry) => entry.toUpperCase()).includes(thumbprint)) return { ok: true, status, thumbprint };
  const byIdentity = status === 'Valid' && identities.some((id) => id.eku !== '' && id.rootSubject !== '' && ekus.includes(id.eku) && rootSubject.includes(id.rootSubject));
  if (byIdentity) return { ok: true, status, thumbprint };
  return { ok: false, status, thumbprint, reason: 'The installer is not signed by a publisher certificate this copy trusts' };
}

// ---- what happened to earlier attempts, so a release that fails to install is not tried for ever ----

export interface UpdateHistoryEntry { version: string; at: string; outcome: 'checked' | 'started' | 'installed' | 'failed'; detail?: string }
export interface UpdateState {
  policy: UpdatePolicy;
  lastCheckAt?: string; lastResult?: string; latestVersion?: string; releaseNotes?: string;
  failures: Record<string, number>;
  lastFailure?: { version: string; at: string; reason: string };
  history: UpdateHistoryEntry[];
}
export const MAX_ATTEMPTS_PER_VERSION = 2;

export function readUpdateState(stateDir: string): UpdateState {
  try {
    const raw = JSON.parse(readFileSync(join(stateDir, UPDATE_STATE_FILE), 'utf8')) as Partial<UpdateState>;
    const failures = raw.failures !== null && typeof raw.failures === 'object' ? Object.fromEntries(Object.entries(raw.failures).filter(([, count]) => Number.isInteger(count))) : {};
    const history = Array.isArray(raw.history) ? raw.history.filter((entry): entry is UpdateHistoryEntry =>
      entry !== null && typeof entry === 'object' && typeof entry.version === 'string' && typeof entry.at === 'string' && typeof entry.outcome === 'string').slice(-20) : [];
    return {
      policy: isUpdatePolicy(raw.policy) ? raw.policy : 'notify',
      ...(typeof raw.lastCheckAt === 'string' ? { lastCheckAt: raw.lastCheckAt } : {}),
      ...(typeof raw.lastResult === 'string' ? { lastResult: raw.lastResult } : {}),
      ...(typeof raw.latestVersion === 'string' ? { latestVersion: raw.latestVersion } : {}),
      ...(typeof raw.releaseNotes === 'string' ? { releaseNotes: raw.releaseNotes } : {}),
      failures,
      ...(raw.lastFailure && typeof raw.lastFailure.version === 'string' ? { lastFailure: raw.lastFailure } : {}),
      history,
    };
  } catch { return { policy: 'notify', failures: {}, history: [] }; }
}

export function writeUpdateState(stateDir: string, state: UpdateState): void {
  writeFileSync(join(stateDir, UPDATE_STATE_FILE), JSON.stringify(state, null, 2), { mode: 0o600 });
}

export function setUpdatePolicy(stateDir: string, policy: UpdatePolicy): UpdateState {
  const next: UpdateState = { ...readUpdateState(stateDir), policy };
  writeUpdateState(stateDir, next);
  return next;
}

export function recordFailure(stateDir: string, version: string, reason: string, now: Date = new Date()): UpdateState {
  const state = readUpdateState(stateDir);
  const entry: UpdateHistoryEntry = { version, at: now.toISOString(), outcome: 'failed', detail: reason.slice(0, 200) };
  const next: UpdateState = {
    ...state,
    failures: { ...state.failures, [version]: (state.failures[version] ?? 0) + 1 },
    lastFailure: { version, at: now.toISOString(), reason: reason.slice(0, 300) },
    history: [...state.history, entry].slice(-20),
  };
  writeUpdateState(stateDir, next);
  return next;
}

export const tooManyFailures = (state: UpdateState, version: string): boolean => (state.failures[version] ?? 0) >= MAX_ATTEMPTS_PER_VERSION;

/** What an installed copy says about itself: the VERSION.json the installer put at the root of the install folder. */
export function readInstalled(installRoot: string): Installed & { commit: string; signed: boolean } {
  const path = join(installRoot, 'VERSION.json');
  if (!existsSync(path)) throw new Error('This is not an installed copy (no VERSION.json); updates apply to installed copies only');
  const info = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) as { version?: string; channel?: string; commit?: string; signed?: boolean };
  if (typeof info.version !== 'string' || !VERSION.test(info.version)) throw new Error('VERSION.json holds no release version');
  // A copy that does not say which channel it was built for is a developer build: it can never be moved onto Stable by a manifest.
  return { version: info.version, channel: isChannel(info.channel) ? info.channel : 'developer', commit: String(info.commit ?? 'unknown'), signed: info.signed === true };
}

export const UPDATE_PENDING_FILE = 'update-pending.json';
/** How long an installer may take before an install that did not arrive counts as failed. */
const PENDING_GRACE_MS = 600_000;

export type InstallerStarter = (file: string, args: string[]) => void;
// Node builds the Windows command line and quotes what needs it: the installer's own path (it sits under "...\NAS Agent Pro\state",
// which has a space) and the folder argument. Nothing here is quoted by hand, and no verbatim command line is used.
const startDetached: InstallerStarter = (file, args) => { spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref(); };

/** Resolves the installed copy's root directory containing VERSION.json across Windows and macOS .app bundle layouts. */
export function resolveInstallRoot(fromDir: string, platform: NodeJS.Platform = process.platform, envRoot?: string): string {
  if (envRoot) return envRoot;
  const fiveUp = resolve(fromDir, '..', '..', '..', '..', '..');
  if (platform === 'darwin') {
    const fourUp = resolve(fromDir, '..', '..', '..', '..');
    const threeUp = resolve(fromDir, '..', '..', '..');
    const candidates = [threeUp, fourUp, join(fiveUp, 'Contents', 'Resources'), fiveUp];
    for (const candidate of candidates) {
      if (existsSync(join(candidate, 'VERSION.json'))) return candidate;
    }
    return fourUp;
  }
  return fiveUp;
}

export interface MacDmgUpdateResult {
  status: 'downloaded';
  installerPath: string;
  message: string;
}

/** Verifies that a downloaded macOS .dmg exists on disk and matches the signed manifest SHA-256 without executing it. */
export function verifyMacDmgUpdate(installerPath: string, expectedSha256: string): MacDmgUpdateResult {
  if (!installerPath.toLowerCase().endsWith('.dmg')) {
    throw new Error('Expected a verified macOS .dmg installer package');
  }
  if (!existsSync(installerPath) || statSync(installerPath).size === 0) {
    throw new Error('The downloaded macOS DMG file is missing');
  }
  const actualSha256 = createHash('sha256').update(readFileSync(installerPath)).digest('hex');
  if (actualSha256 !== expectedSha256.toLowerCase()) {
    rmSync(installerPath, { force: true });
    throw new Error('The downloaded macOS DMG failed SHA-256 verification and was deleted');
  }
  return {
    status: 'downloaded',
    installerPath,
    message: 'Verified macOS DMG downloaded; open the DMG to replace NAS Agent Pro.app while preserving Keychain identity and settings.',
  };
}

/**
 * Starts a verified installer over the installed copy and returns at once. The installer replaces the program folders, including the
 * Node runtime this very command runs on, so the command cannot wait for it: it notes what it started, and the outcome is settled on
 * the next run (settlePending). The installer moves the program folders aside first and puts them back if anything fails
 * (scripts/installer-kit/Common.cs); it never touches data, settings or the device identity.
 */
export function startInstaller(installer: string, installRoot: string, stateDir: string, version: string, start: InstallerStarter = startDetached, now: Date = new Date()): void {
  if (installer.toLowerCase().endsWith('.dmg')) {
    throw new Error('macOS DMG packages cannot be started with the Windows silent installer; open the verified DMG to replace NAS Agent Pro.app.');
  }
  if (!existsSync(installer) || statSync(installer).size === 0) throw new Error('The installer file is missing');
  writeFileSync(join(stateDir, UPDATE_PENDING_FILE), JSON.stringify({ version, startedAt: now.toISOString() }), { mode: 0o600 });
  // The folder is one argument, spaces included; the installer reads everything after "/D=" (scripts/installer-kit/Setup.cs).
  start(installer, ['/S', `/D=${installRoot}`, '/noshortcuts']);
}

/**
 * Settles an install started earlier: `installed` when the copy now has that version, `failed` (counted against the version) when it
 * still does not after the grace time, `waiting` while the installer may still be running, `none` when nothing was started.
 */
export function settlePending(stateDir: string, installedVersion: string, now: Date = new Date()): 'none' | 'installed' | 'failed' | 'waiting' {
  const path = join(stateDir, UPDATE_PENDING_FILE);
  let pending: { version?: string; startedAt?: string };
  try { pending = JSON.parse(readFileSync(path, 'utf8')) as typeof pending; } catch { return 'none'; }
  if (typeof pending.version !== 'string' || typeof pending.startedAt !== 'string') { rmSync(path, { force: true }); return 'none'; }
  if (pending.version === installedVersion) { rmSync(path, { force: true }); return 'installed'; }
  if (now.getTime() - Date.parse(pending.startedAt) < PENDING_GRACE_MS) return 'waiting';
  rmSync(path, { force: true });
  recordFailure(stateDir, pending.version, 'the installer was started but the installed copy did not change (it rolls back when it fails)', now);
  return 'failed';
}
