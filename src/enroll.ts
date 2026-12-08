// Enrollment of an installed copy on the shared relay: the copy makes its own device id and token, registers the id and the token's
// SHA-256 with the relay (gated by the enrollment key the installer wrote into the configuration), and then connects as that device.
// The owner's own configuration has no enrollment key and no id file, and none of this applies to it.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEVICE_TOKEN_FILE } from './relay-client.js';
import type { Config, RemoteConfig } from './types.js';
import { enrollText, hasIdentity, signRequest, signedHeaders, type DeviceIdentity } from './device-identity.js';

export const DEVICE_ID_FILE = 'remote-device.id';
const DEVICE_ID = /^[a-f0-9]{32}$/;

export interface Enrollment { deviceId: string }
export interface EnrollResult { registered: boolean; connectorUrl: string; error?: string }

/** The id of this install, or undefined for a configuration that talks to the relay as the owner's device. */
export function readDeviceId(stateDir: string): string | undefined {
  const path = join(stateDir, DEVICE_ID_FILE);
  if (!existsSync(path)) return undefined;
  const id = readFileSync(path, 'utf8').trim();
  return DEVICE_ID.test(id) ? id : undefined;
}

/** `?d=<id>` for the relay's device endpoints; empty for the owner's configuration. */
export const deviceQuery = (stateDir: string): string => { const id = readDeviceId(stateDir); return id ? `?d=${id}` : ''; };

export const connectorUrl = (remote: Pick<RemoteConfig, 'relayUrl'>): string => `${new URL(remote.relayUrl).origin}/mcp`;

/** Makes the id and the token if this install has an enrollment key and lacks them. Idempotent; never replaces either file. */
export function ensureEnrollment(config: Config): Enrollment | undefined {
  const existing = readDeviceId(config.stateDir);
  if (existing) return { deviceId: existing };
  if (!config.remote?.enrollKey) return undefined;
  const tokenPath = join(config.stateDir, DEVICE_TOKEN_FILE);
  if (!existsSync(tokenPath)) writeFileSync(tokenPath, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
  const deviceId = randomBytes(16).toString('hex');
  const idPath = join(config.stateDir, DEVICE_ID_FILE);
  writeFileSync(idPath, deviceId, { flag: 'wx', mode: 0o600 });
  try { chmodSync(idPath, 0o600); } catch { /* not supported on this file system */ }
  return { deviceId };
}

/** Registers this install on the relay. Safe to repeat: the relay answers 200 for the same id and token. */
export async function registerDevice(config: Config, fetchImpl: typeof fetch = fetch): Promise<EnrollResult> {
  const remote = config.remote;
  if (!remote?.enrollKey) throw new Error('This configuration has no remote.enrollKey');
  const enrollment = ensureEnrollment(config);
  if (!enrollment) throw new Error('No device id');
  const token = readFileSync(join(config.stateDir, DEVICE_TOKEN_FILE), 'utf8').trim();
  const result: EnrollResult = { registered: false, connectorUrl: connectorUrl(remote) };
  try {
    const reply = await fetchImpl(new URL('/device/register', remote.relayUrl), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: enrollment.deviceId, tokenSha256: createHash('sha256').update(token).digest('hex'), enroll: remote.enrollKey }),
      signal: AbortSignal.timeout(15_000),
    });
    if (reply.ok) return { ...result, registered: true };
    // The relay's explanation is short and holds no secret; the key we sent is never repeated.
    return { ...result, error: `Relay answered ${reply.status}: ${(await reply.text()).slice(0, 160).replaceAll(remote.enrollKey, '***')}` };
  } catch (error) {
    return { ...result, error: error instanceof Error ? error.message : String(error) };
  }
}

/** How long to wait after the relay refuses (401/403/409). One minute: a relay fixed while the daemon runs is picked up quickly, and a refusal is still never hammered. */
export const REGISTER_SLOW_RETRY_MS = 60_000;

/** Registers in the background until the relay accepts, then stops. A refusal is retried slowly: the relay may be redeployed with enrollment enabled. */
export function registerUntilAccepted(config: Config, log: (message: string) => void, options: { retryMs?: number; slowRetryMs?: number; fetchImpl?: typeof fetch } = {}): { stop(): void } {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const attempt = async (): Promise<void> => {
    if (stopped) return;
    const result = await registerDevice(config, options.fetchImpl);
    if (result.registered) { log('relay: device registered'); return; }
    log(`relay: registration not accepted yet (${result.error ?? 'unknown'})`);
    if (stopped) return;
    timer = setTimeout(() => { void attempt(); }, /\b(401|403|409)\b/.test(result.error ?? '') ? (options.slowRetryMs ?? REGISTER_SLOW_RETRY_MS) : (options.retryMs ?? 20_000));
    timer.unref();
  };
  void attempt();
  return { stop: () => { stopped = true; if (timer) clearTimeout(timer); } };
}

// ---- nas-agent.v2: enrollment with the device's own key pair. No key is shipped with the installer and none is shared between devices. ----

/** The owner's consent to connect this PC to the relay. Off until the owner turns it on at the PC (the app or the CLI). */
export const REMOTE_LINK_FILE = 'remote-link.json';
export interface RemoteLink { enabled: boolean; changedAt?: string }

export function readLink(stateDir: string): RemoteLink {
  try {
    const link = JSON.parse(readFileSync(join(stateDir, REMOTE_LINK_FILE), 'utf8')) as Partial<RemoteLink>;
    return { enabled: link.enabled === true, ...(typeof link.changedAt === 'string' ? { changedAt: link.changedAt } : {}) };
  } catch { return { enabled: false }; } // a missing or unreadable file means "not linked"
}

export function setLink(stateDir: string, enabled: boolean): RemoteLink {
  const link: RemoteLink = { enabled, changedAt: new Date().toISOString() };
  writeFileSync(join(stateDir, REMOTE_LINK_FILE), JSON.stringify(link, null, 2), { mode: 0o600 });
  return link;
}

/**
 * How this install proves itself to the relay.
 *  - `key`: its own key pair (every install from 0.4.0 on). It connects only while the owner's link switch is on.
 *  - `legacy`: a device token made by an earlier version, or the owner's own relay configuration. Unchanged behaviour.
 */
export type RemoteMode = 'key' | 'legacy';
export const remoteMode = (stateDir: string): RemoteMode => (!hasIdentity(stateDir) && existsSync(join(stateDir, DEVICE_TOKEN_FILE)) ? 'legacy' : 'key');

export interface KeyEnrollResult extends EnrollResult { deviceId: string; status?: number; retryAfterSeconds?: number }

/** Asks the relay for a challenge and answers it with a signature. Safe to repeat: the relay answers 200 for a key it already knows. */
export async function enrollWithKey(config: Config, identity: DeviceIdentity, fetchImpl: typeof fetch = fetch): Promise<KeyEnrollResult> {
  if (!config.remote) throw new Error('Remote control is not configured');
  const origin = new URL(config.remote.relayUrl).origin;
  const result: KeyEnrollResult = { registered: false, connectorUrl: connectorUrl(config.remote), deviceId: identity.deviceId };
  const post = (path: string, body: unknown): Promise<Response> => fetchImpl(new URL(path, origin), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  const refused = async (reply: Response): Promise<KeyEnrollResult> => {
    const retry = Number(reply.headers.get('retry-after'));
    return { ...result, status: reply.status, error: `Relay answered ${reply.status}: ${(await reply.text()).slice(0, 160)}`, ...(retry > 0 ? { retryAfterSeconds: retry } : {}) };
  };
  try {
    const asked = await post('/device/enroll/challenge', { publicKey: identity.publicKey });
    if (!asked.ok) return await refused(asked);
    const { nonce } = await asked.json() as { nonce?: string };
    if (typeof nonce !== 'string' || !/^[a-f0-9]{64}$/.test(nonce)) return { ...result, error: 'The relay sent no usable challenge' };
    // The signed text names this relay's origin, so the answer is worthless anywhere else.
    const reply = await post('/device/enroll', { publicKey: identity.publicKey, nonce, signature: identity.sign(enrollText(origin, nonce, identity.publicKey)) });
    if (!reply.ok) return await refused(reply);
    const body = await reply.json() as { deviceId?: string };
    if (body.deviceId !== identity.deviceId) return { ...result, error: 'The relay enrolled this key under an unexpected device id' };
    return { ...result, registered: true, status: reply.status };
  } catch (error) {
    return { ...result, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Enrolls in the background until the relay accepts, then calls `onAccepted` once. A refusal waits as long as the relay asks. */
export function enrollUntilAccepted(config: Config, identity: DeviceIdentity, log: (message: string) => void, onAccepted: () => void,
  options: { retryMs?: number; slowRetryMs?: number; fetchImpl?: typeof fetch } = {}): { stop(): void } {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const attempt = async (): Promise<void> => {
    if (stopped) return;
    const result = await enrollWithKey(config, identity, options.fetchImpl);
    if (stopped) return;
    if (result.registered) { log(`relay: device ${identity.deviceId.slice(0, 8)} enrolled`); onAccepted(); return; }
    log(`relay: enrollment not accepted yet (${result.error ?? 'unknown'})`);
    const refusal = result.status !== undefined && result.status >= 400 && result.status < 500;
    const wait = result.retryAfterSeconds ? Math.min(result.retryAfterSeconds, 3_600) * 1_000 : refusal ? (options.slowRetryMs ?? REGISTER_SLOW_RETRY_MS) : (options.retryMs ?? 20_000);
    timer = setTimeout(() => { void attempt(); }, wait);
    timer.unref();
  };
  void attempt();
  return { stop: () => { stopped = true; if (timer) clearTimeout(timer); } };
}

/** Asks the relay whether it knows this device. `unknown` means it answered and refused; `unreachable` means no answer. */
export async function probeDevice(config: Config, identity: DeviceIdentity, fetchImpl: typeof fetch = fetch): Promise<{ state: 'known' | 'unknown' | 'unreachable'; detail?: string }> {
  try {
    const reply = await signedCall(config, identity, '/device/status', undefined, fetchImpl);
    if (reply.ok) return { state: 'known' };
    const detail = `${reply.status}: ${(await reply.text()).slice(0, 160)}`;
    return reply.status === 401 || reply.status === 403 ? { state: 'unknown', detail } : { state: 'unreachable', detail };
  } catch (error) { return { state: 'unreachable', detail: error instanceof Error ? error.message : String(error) }; }
}

/** One call to the relay as this device: signed for this relay, this path and this body, and usable once. */
export function signedCall(config: Config, identity: DeviceIdentity, path: string, body?: unknown, fetchImpl: typeof fetch = fetch): Promise<Response> {
  if (!config.remote) throw new Error('Remote control is not configured');
  const origin = new URL(config.remote.relayUrl).origin;
  const text = body === undefined ? '' : JSON.stringify(body);
  const method = body === undefined ? 'GET' : 'POST';
  return fetchImpl(new URL(path, origin), {
    method, headers: { 'content-type': 'application/json', ...signedHeaders(signRequest(identity, origin, method, path, text)) },
    body: body === undefined ? undefined : text, signal: AbortSignal.timeout(20_000),
  });
}
