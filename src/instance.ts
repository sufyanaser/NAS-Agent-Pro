import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * One daemon per user on this PC. The lock of src/daemon.ts is keyed on the state folder, so two copies with two configurations
 * (the development checkout and the installed copy) never met and both ran. This file is the single, fixed place every copy
 * checks first: whoever holds it is THE daemon; a second start refuses and says who is running.
 */
export const INSTANCE_PROTOCOL_VERSION = 1;
export const INSTANCE_FILE = 'instance.json';
/** A record younger than this is a daemon that is still starting (no port yet / not answering yet). */
export const STARTING_GRACE_MS = 60_000;

export interface InstanceRecord {
  instanceId: string;
  pid: number;
  /** null until the local HTTP endpoint is bound. */
  port: number | null;
  startedAt: string;
  version: string;
  commit: string;
  /** Version of this record and of /health. */
  protocolVersion: number;
  /** Version of the /events feed the daemon speaks (AGENT_EVENT_VERSION). */
  eventVersion: number;
  configPath: string;
  stateDir: string;
  execPath: string;
}

export class DaemonAlreadyRunning extends Error {
  constructor(readonly existing: InstanceRecord, readonly reason: string) {
    super(`Daemon already running: pid ${existing.pid}, port ${existing.port ?? 'starting'}, instance ${existing.instanceId}, version ${existing.version} (${existing.commit}), config ${existing.configPath} (${reason})`);
    this.name = 'DaemonAlreadyRunning';
  }
}

/** The fixed per-user location. NAS_AGENT_INSTANCE_DIR exists for tests and for a portable install. */
export function instanceDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.NAS_AGENT_INSTANCE_DIR) return env.NAS_AGENT_INSTANCE_DIR;
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'NAS Agent Pro', 'instance');
  const base = env.LOCALAPPDATA ?? join(homedir(), '.local', 'share');
  return join(base, 'NAS Agent Pro', 'instance');
}

export function newInstanceRecord(parts: Pick<InstanceRecord, 'version' | 'commit' | 'eventVersion' | 'configPath' | 'stateDir'>): InstanceRecord {
  return {
    instanceId: randomUUID(), pid: process.pid, port: null, startedAt: new Date().toISOString(),
    protocolVersion: INSTANCE_PROTOCOL_VERSION, execPath: process.execPath, ...parts,
  };
}

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

function parseRecord(text: string): InstanceRecord | undefined {
  try {
    const value = JSON.parse(text) as Partial<InstanceRecord>;
    if (typeof value.instanceId !== 'string' || !Number.isInteger(value.pid)) return undefined;
    return value as InstanceRecord;
  } catch { return undefined; }
}

export function readInstance(dir: string): InstanceRecord | undefined {
  const path = join(dir, INSTANCE_FILE);
  if (!existsSync(path)) return undefined;
  try { return parseRecord(readFileSync(path, 'utf8')); } catch { return undefined; }
}

/** A record whose process is alive. This says nothing about whether it answers; use verifyInstance for that. */
export function readLiveInstance(dir: string): InstanceRecord | undefined {
  const record = readInstance(dir);
  return record && pidAlive(record.pid) ? record : undefined;
}

/** Asks the daemon itself (GET /health on loopback, no credential, no secret in the answer) whether it is the one in the record. */
export async function probeHealth(record: InstanceRecord, timeoutMs = 1_500): Promise<boolean> {
  if (!record.port) return false;
  try {
    const reply = await fetch(`http://127.0.0.1:${record.port}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!reply.ok) return false;
    const body = await reply.json() as { instanceId?: string };
    return body.instanceId === record.instanceId;
  } catch { return false; }
}

export type HealthProbe = (record: InstanceRecord) => Promise<boolean>;

export interface InstanceHandle {
  readonly record: InstanceRecord;
  /** Records the port once the local endpoint is bound. */
  setPort(port: number): void;
  /** Removes the record, only when it is still this daemon's. */
  release(): void;
}

function writeAtomic(path: string, record: InstanceRecord): void {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(record, null, 2), { mode: 0o600 });
  renameSync(temp, path);
}

/**
 * Takes the machine-wide instance lock or throws DaemonAlreadyRunning. A record is stale (and taken over) only when its process is gone,
 * or when the process is alive but past the starting grace and does not answer as that instance (a reused pid, a hung process is never killed here).
 */
export async function acquireInstance(dir: string, record: InstanceRecord, probe: HealthProbe = probeHealth, now: () => number = Date.now): Promise<InstanceHandle> {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, INSTANCE_FILE);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (existsSync(path)) {
      const existing = readInstance(dir);
      if (existing) {
        if (existing.pid !== process.pid && pidAlive(existing.pid)) {
          const age = now() - Date.parse(existing.startedAt);
          if (age < STARTING_GRACE_MS) throw new DaemonAlreadyRunning(existing, 'still starting');
          if (await probe(existing)) throw new DaemonAlreadyRunning(existing, 'answering');
        }
      } else {
        // Unreadable: a writer may be in the middle of it. Only an old file is stale.
        let youngMs = Number.POSITIVE_INFINITY;
        try { youngMs = now() - statSync(path).mtimeMs; } catch { /* gone meanwhile */ }
        if (youngMs < 10_000) throw new DaemonAlreadyRunning({ ...record, instanceId: 'unknown', pid: 0 }, 'record being written');
      }
      try { unlinkSync(path); } catch { /* another starter removed it; the exclusive create below decides */ }
    }
    try { writeFileSync(path, JSON.stringify(record, null, 2), { flag: 'wx', mode: 0o600 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue; // lost the race: loop reads who won
      throw error;
    }
    let current = record;
    return {
      get record() { return current; },
      setPort(port: number) { current = { ...current, port }; writeAtomic(path, current); },
      release() {
        try { if (readInstance(dir)?.instanceId === record.instanceId) unlinkSync(path); } catch { /* already gone */ }
      },
    };
  }
  const winner = readInstance(dir);
  if (winner) throw new DaemonAlreadyRunning(winner, 'lost the start race');
  throw new Error(`Could not take the instance lock in ${dir}`);
}
