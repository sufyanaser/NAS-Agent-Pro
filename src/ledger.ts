import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { Job, JobInput, JobOrigin, JobStatus } from './types.js';

function now(): string { return new Date().toISOString(); }

export class Ledger {
  private readonly db: DatabaseSync;
  private readonly maxAttempts: number;

  constructor(stateDir: string, options: { maxAttempts?: number } = {}) {
    this.maxAttempts = options.maxAttempts ?? 5;
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(stateDir, 'ledger.db'));
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, source TEXT NOT NULL,
        destination TEXT, expected_sha256 TEXT, status TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, result TEXT,
        error TEXT, engine TEXT, prompt TEXT, cancel_requested INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL,
        job_id TEXT, event TEXT NOT NULL, detail TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT OR IGNORE INTO settings (key, value) VALUES ('halted', '0');
    `);
    const columns = this.db.prepare('PRAGMA table_info(jobs)').all() as { name: string }[];
    if (!columns.some((column) => column.name === 'engine')) this.db.exec('ALTER TABLE jobs ADD COLUMN engine TEXT');
    if (!columns.some((column) => column.name === 'prompt')) this.db.exec('ALTER TABLE jobs ADD COLUMN prompt TEXT');
    if (!columns.some((column) => column.name === 'origin')) this.db.exec("ALTER TABLE jobs ADD COLUMN origin TEXT NOT NULL DEFAULT 'local'");
  }

  close(): void { this.db.close(); }

  private audit(jobId: string | null, event: string, detail: string): void {
    this.db.prepare('INSERT INTO audit (at, job_id, event, detail) VALUES (?, ?, ?, ?)')
      .run(now(), jobId, event, detail);
  }

  submit(input: JobInput): string {
    if (!input || typeof input !== 'object') throw new Error('Invalid job');
    if (!['verify_file', 'copy_file', 'agent_task', 'browser_task', 'command_task', 'code_task', 'computer_task', 'git_task', 'bridge_task'].includes(input.kind)) throw new Error('Unsupported job kind');
    if ((input.kind === 'command_task' || input.kind === 'computer_task') && input.origin === 'remote') throw new Error(`${input.kind} cannot be submitted remotely`);
    if ((input.kind === 'command_task' || input.kind === 'code_task' || input.kind === 'computer_task' || input.kind === 'git_task' || input.kind === 'bridge_task') &&
        (typeof input.prompt !== 'string' || input.prompt.length === 0 || input.prompt.length > 100_000)) {
      throw new Error(`${input.kind} requires a JSON prompt (up to 100000 characters)`);
    }
    if (typeof input.source !== 'string' || input.source.length === 0) throw new Error('Source is required');
    if (input.kind === 'copy_file' && !input.destination) throw new Error('Copy requires destination');
    if (input.destination !== undefined && typeof input.destination !== 'string') throw new Error('Invalid destination');
    if (input.expectedSha256 !== undefined && typeof input.expectedSha256 !== 'string') throw new Error('Invalid SHA-256');
    if (input.expectedSha256 && !/^[a-fA-F0-9]{64}$/.test(input.expectedSha256)) throw new Error('Invalid SHA-256');
    if (input.kind === 'agent_task' && (!/^[a-z0-9_-]{1,40}$/.test(input.engine ?? '') ||
        typeof input.prompt !== 'string' || input.prompt.trim().length === 0 || input.prompt.length > 100_000)) {
      throw new Error('Agent task requires engine and prompt (up to 100000 characters)');
    }
    if (input.kind === 'browser_task') {
      const url = new URL(input.source);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Browser URL must be HTTP(S) without embedded credentials');
      if (input.prompt !== undefined && (typeof input.prompt !== 'string' || input.prompt.length > 100_000)) throw new Error('Invalid browser steps');
      if (input.destination && !/\.png$/i.test(input.destination)) throw new Error('Screenshot destination must be a .png file');
    }
    const origin: JobOrigin = input.origin ?? 'local';
    if (!['local', 'remote'].includes(origin)) throw new Error('Invalid job origin');
    const id = randomUUID();
    const at = now();
    this.db.prepare(`INSERT INTO jobs
      (id, kind, source, destination, expected_sha256, engine, prompt, origin, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`).run(
      id, input.kind, input.source, input.destination ?? null, input.expectedSha256?.toLowerCase() ?? null,
      input.engine ?? null, input.prompt ?? null, origin, at, at,
    );
    this.audit(id, 'submitted', `${input.kind} (${origin})`);
    return id;
  }

  get(id: string): Job | null {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.map(row) : null;
  }

  list(origin?: JobOrigin): Job[] {
    const rows = (origin
      ? this.db.prepare('SELECT * FROM jobs WHERE origin = ? ORDER BY created_at DESC LIMIT 100').all(origin)
      : this.db.prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT 100').all()) as Record<string, unknown>[];
    return rows.map((row) => this.map(row));
  }

  private map(row: Record<string, unknown>): Job {
    return {
      id: row.id as string, kind: row.kind as Job['kind'], source: row.source as string,
      destination: row.destination as string | undefined, expectedSha256: row.expected_sha256 as string | undefined,
      engine: row.engine as Job['engine'], prompt: row.prompt as string | undefined,
      origin: (row.origin as JobOrigin | undefined) ?? 'local',
      status: row.status as JobStatus, createdAt: row.created_at as string, updatedAt: row.updated_at as string,
      result: row.result as string | null, error: row.error as string | null,
      cancelRequested: Boolean(row.cancel_requested), attempts: row.attempts as number,
    };
  }

  /** After an unclean stop: every job left running is cancelled, returned to the queue, or failed at the retry limit. */
  recover(): void {
    const rows = this.db.prepare("SELECT id FROM jobs WHERE status = 'running'").all() as { id: string }[];
    for (const row of rows) this.release(row.id, 'recovered', 'Interrupted by an unclean stop');
  }

  /** A running job that was interrupted by halt or shutdown goes back to the queue instead of being lost. */
  requeue(id: string, reason: string): JobStatus | null {
    return this.release(id, 'requeued', reason);
  }

  private release(id: string, event: string, reason: string): JobStatus | null {
    const job = this.get(id);
    if (!job || job.status !== 'running') return null;
    const status: JobStatus = job.cancelRequested ? 'cancelled' : job.attempts >= this.maxAttempts ? 'failed' : 'queued';
    const error = status === 'cancelled' ? 'Cancelled' : status === 'failed' ? `Retry limit reached after ${job.attempts} attempts` : null;
    this.db.prepare('UPDATE jobs SET status = ?, error = ?, updated_at = ? WHERE id = ?').run(status, error, now(), id);
    this.audit(id, event, `${reason}: ${status}${error ? ` (${error})` : ''}`);
    return status;
  }

  claim(): Job | null {
    if (this.halted()) return null;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare("SELECT id FROM jobs WHERE status = 'queued' ORDER BY created_at, rowid LIMIT 1")
        .get() as { id: string } | undefined;
      if (!row) { this.db.exec('COMMIT'); return null; }
      this.db.prepare("UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = ? WHERE id = ?")
        .run(now(), row.id);
      this.audit(row.id, 'started', '');
      this.db.exec('COMMIT');
      return this.get(row.id);
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  finish(id: string, status: Extract<JobStatus, 'succeeded' | 'failed' | 'cancelled'>, result: string | null, error: string | null): void {
    const current = this.get(id);
    if (!current || current.status !== 'running') throw new Error('Job is not running');
    this.db.prepare('UPDATE jobs SET status = ?, result = ?, error = ?, updated_at = ? WHERE id = ?')
      .run(status, result, error, now(), id);
    // Results can hold page or agent text; the audit trail keeps only their size.
    this.audit(id, status, error ?? (result ? `result ${result.length} chars` : ''));
  }

  counts(origin?: JobOrigin): Record<string, number> {
    const rows = (origin
      ? this.db.prepare('SELECT status, COUNT(*) AS n FROM jobs WHERE origin = ? GROUP BY status').all(origin)
      : this.db.prepare('SELECT status, COUNT(*) AS n FROM jobs GROUP BY status').all()) as { status: string; n: number }[];
    return Object.fromEntries(rows.map((row) => [row.status, row.n]));
  }

  attemptLimit(): number { return this.maxAttempts; }

  cancel(id: string): boolean {
    const job = this.get(id);
    if (!job || !['queued', 'running'].includes(job.status)) return false;
    this.db.prepare(`UPDATE jobs SET cancel_requested = 1,
      status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END, updated_at = ? WHERE id = ?`)
      .run(now(), id);
    this.audit(id, 'cancel_requested', '');
    return true;
  }

  halted(): boolean {
    return (this.db.prepare("SELECT value FROM settings WHERE key = 'halted'").get() as { value: string }).value === '1';
  }

  setHalted(halted: boolean): void {
    this.db.prepare("UPDATE settings SET value = ? WHERE key = 'halted'").run(halted ? '1' : '0');
    this.audit(null, halted ? 'halted' : 'resumed', '');
  }

  events(id?: string): Record<string, unknown>[] {
    return (id ? this.db.prepare('SELECT * FROM audit WHERE job_id = ? ORDER BY id').all(id)
      : this.db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 100').all()) as Record<string, unknown>[];
  }
}
