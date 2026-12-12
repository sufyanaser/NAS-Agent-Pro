import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { PermissionsInfo } from '../shared/contracts.js';

// The window finds THE daemon the way the daemon announces itself (src/instance.ts in the daemon package): one fixed record per user.
// The window never writes it. It is only read, and what it says is checked against the daemon's own GET /health before it is believed.

export const INSTANCE_FILE = 'instance.json';

export interface InstanceRecord {
  instanceId: string; pid: number; port: number | null; startedAt: string; version: string; commit: string;
  protocolVersion: number; eventVersion: number; configPath: string; stateDir: string;
}

export interface Health {
  instanceId: string; pid: number; port: number; version: string; commit: string; protocolVersion: number; eventVersion: number;
  startedAt: string; uptimeSec: number;
  developerMode?: { available: boolean; active: boolean; expiresAt?: string };
  permissions?: PermissionsInfo;
}

/** Which permissions the daemon runs with: only the source, the digest of the approved policy, lockdown state and any reason it was not applied (never a folder or a tool list). */
function parseDesktop(value: unknown): { apps: number; running: boolean; restartRequired: boolean } | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (!Number.isSafeInteger(raw.apps) || (raw.apps as number) < 0 || typeof raw.running !== 'boolean' || typeof raw.restartRequired !== 'boolean') return undefined;
  return { apps: raw.apps as number, running: raw.running, restartRequired: raw.restartRequired };
}

function parsePermissions(value: unknown): Health['permissions'] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const source = raw.source === 'policy' ? 'approved' : raw.source;
  if (source !== 'config' && source !== 'approved' && source !== 'lockdown') return undefined;
  return {
    source,
    ...(typeof raw.digest === 'string' && /^[a-f0-9]{64}$/.test(raw.digest) ? { digest: raw.digest } : {}),
    ...(typeof raw.approvedAt === 'string' && raw.approvedAt.length > 0 && raw.approvedAt.length < 100 ? { approvedAt: raw.approvedAt } : {}),
    ...(typeof raw.error === 'string' && raw.error.length > 0 ? { error: raw.error.slice(0, 300) } : {}),
    ...(typeof raw.lockdown === 'boolean' ? { lockdown: raw.lockdown } : {}),
    ...(parseDesktop(raw.desktop) ? { desktop: parseDesktop(raw.desktop) } : {}),
  };
}

/** The daemon's Developer Mode report; anything that is not exactly that shape is ignored rather than guessed at. */
function parseDeveloperMode(value: unknown): Health['developerMode'] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.available !== 'boolean' || typeof raw.active !== 'boolean') return undefined;
  return { available: raw.available, active: raw.active, ...(typeof raw.expiresAt === 'string' && raw.expiresAt.length < 100 ? { expiresAt: raw.expiresAt } : {}) };
}

export function instanceDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.NAS_AGENT_INSTANCE_DIR) return env.NAS_AGENT_INSTANCE_DIR;
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'NAS Agent Pro', 'instance');
  return join(env.LOCALAPPDATA ?? join(homedir(), '.local', 'share'), 'NAS Agent Pro', 'instance');
}

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

const str = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length < 2_000;
const int = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);

/** The record of a daemon that is running now, or undefined (no record, unreadable, malformed, or its process is gone). */
export function readLiveInstance(dir: string = instanceDir()): InstanceRecord | undefined {
  const path = join(dir, INSTANCE_FILE);
  if (!existsSync(path)) return undefined;
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>; } catch { return undefined; }
  if (!str(raw.instanceId) || !int(raw.pid) || !str(raw.stateDir) || !str(raw.startedAt)) return undefined;
  if (!pidAlive(raw.pid)) return undefined;
  const port = raw.port === null || raw.port === undefined ? null : int(raw.port) ? raw.port : undefined;
  if (port === undefined) return undefined;
  return {
    instanceId: raw.instanceId, pid: raw.pid, port, startedAt: raw.startedAt, stateDir: raw.stateDir,
    version: str(raw.version) ? raw.version : 'unknown', commit: str(raw.commit) ? raw.commit : 'unknown',
    protocolVersion: int(raw.protocolVersion) ? raw.protocolVersion : 0, eventVersion: int(raw.eventVersion) ? raw.eventVersion : 0,
    configPath: str(raw.configPath) ? raw.configPath : '',
  };
}

/** Asks the daemon on that port who it is. Undefined when nothing answers or the answer is not a daemon's identity. */
export async function fetchHealth(port: number, fetcher: typeof fetch = fetch, timeoutMs = 3_000): Promise<Health | undefined> {
  try {
    const reply = await fetcher(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!reply.ok) return undefined;
    const raw = (await reply.json()) as Record<string, unknown>;
    if (!str(raw.instanceId) || !int(raw.pid) || !int(raw.port) || !str(raw.version) || !str(raw.startedAt)) return undefined;
    return {
      instanceId: raw.instanceId, pid: raw.pid, port: raw.port, version: raw.version, commit: str(raw.commit) ? raw.commit : 'unknown',
      protocolVersion: int(raw.protocolVersion) ? raw.protocolVersion : 0, eventVersion: int(raw.eventVersion) ? raw.eventVersion : 0,
      startedAt: raw.startedAt, uptimeSec: typeof raw.uptimeSec === 'number' ? raw.uptimeSec : 0,
      ...(parseDeveloperMode(raw.developerMode) ? { developerMode: parseDeveloperMode(raw.developerMode) } : {}),
      ...(parsePermissions(raw.permissions) ? { permissions: parsePermissions(raw.permissions) } : {}),
    };
  } catch { return undefined; }
}

/**
 * The commit and version of THIS window. The installer writes VERSION.json at the install root; the window is below it (app\...), so
 * the file is looked for upward from the application folder. A development run has none and says "unknown" rather than guessing.
 */
export function readAppBuild(startDir: string, fallbackVersion: string): { version: string; commit: string } {
  let dir = startDir;
  for (let depth = 0; depth < 6; depth += 1) {
    const file = join(dir, 'VERSION.json');
    if (existsSync(file)) {
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
        return { version: str(raw.version) ? raw.version : fallbackVersion, commit: str(raw.commit) ? raw.commit : 'unknown' };
      } catch { break; }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return { version: fallbackVersion, commit: 'unknown' };
}
