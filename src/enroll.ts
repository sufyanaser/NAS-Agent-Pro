// Enrollment of an installed copy on the shared relay: the copy makes its own device id and token, registers the id and the token's
// SHA-256 with the relay (gated by the enrollment key the installer wrote into the configuration), and then connects as that device.
// The owner's own configuration has no enrollment key and no id file, and none of this applies to it.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEVICE_TOKEN_FILE } from './relay-client.js';
import type { Config, RemoteConfig } from './types.js';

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
