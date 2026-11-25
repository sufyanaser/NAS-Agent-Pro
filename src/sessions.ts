import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync, type Dirent } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Config, JobOrigin } from './types.js';
import type { ExecutionPolicy } from './policy.js';
import { assertNotSensitive, isSecretName, sensitiveReason } from './path-guard.js';
import { runCommand } from './terminal.js';
import { applyHunks, parsePatch } from './patch.js';
import { assertSafeRegex } from './orchestrator.js';
import { now } from './store.js';

/**
 * Interactive sessions: ChatGPT drives the execution harness one step at a time instead of submitting a whole job.
 * A session is a durable record bound to one workspace. Every change goes through the shared path guard, is written
 * to a journal with the file's previous content, and can be rolled back to a checkpoint. Commands run without a shell
 * from the configured list, in the background, and are polled, so a long test run outlives the relay's reply window.
 */

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.venv', '__pycache__', '.wrangler', '.turbo', 'coverage']);
const MAX_FILE_BYTES = 5_000_000;
const MAX_WRITE_CHARS = 1_000_000;
const MAX_OPEN_SESSIONS = 20;
const RUN_OUTPUT_CHARS = 30_000;
const MAX_REGEX_LINE_CHARS = 4_000;
const MAX_SEARCH_MS = 5_000;
const MAX_GLOB_WILDCARDS = 6;

export interface SessionRecord { id: string; origin: JobOrigin; workspace: string; label: string | null; workId: string | null; status: 'open' | 'closed'; createdAt: string; updatedAt: string }
export interface RunRecord { id: string; sessionId: string; command: string; args: string[]; status: 'running' | 'succeeded' | 'failed' | 'timeout' | 'cancelled' | 'interrupted'; exitCode: number | null; startedAt: string; finishedAt: string | null; output: string; changeSeq: number }

type Row = Record<string, unknown>;
const sha = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const looksBinary = (buffer: Buffer): boolean => buffer.subarray(0, 8_192).includes(0);

function globToRegex(glob: string): RegExp {
  const normalized = glob.replace(/\*{3,}/g, '**');
  const wildcards = normalized.match(/\*\*|\*|\?/g) ?? [];
  if (wildcards.length > MAX_GLOB_WILDCARDS) throw new Error('Unsafe include glob pattern: too many wildcards');
  const collapsed = normalized.replace(/(?:\*\*\/){2,}/g, '**/');
  const body = collapsed.replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (token) => {
    if (token === '**/') return '(?:.*/)?';
    if (token === '**') return '.*';
    if (token === '*') return '[^/]*';
    if (token === '?') return '[^/]';
    return `\\${token}`;
  });
  return new RegExp(`(?:^|/)${body}$`, 'i');
}

export interface SessionOptions {
  db: DatabaseSync;
  stateDir: string;
  policy: ExecutionPolicy;
  config: Config;
  origin: JobOrigin;
  /** Command names a session may run. Command interpreters are never usable here, whatever this list says. */
  commands: string[];
}

export class SessionService {
  private readonly db: DatabaseSync;
  private readonly stateDir: string;
  private readonly policy: ExecutionPolicy;
  private readonly config: Config;
  readonly origin: JobOrigin;
  private readonly commands: string[];
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly active = new Map<string, { controller: AbortController; done: Promise<void> }>();

  constructor(options: SessionOptions) {
    this.db = options.db; this.stateDir = options.stateDir; this.policy = options.policy; this.config = options.config;
    this.origin = options.origin; this.commands = options.commands;
  }

  /** Called once by the daemon at start: no command survives a restart, so runs still marked running were interrupted. */
  recoverRuns(): number {
    const stale = this.db.prepare("SELECT id FROM runs WHERE status = 'running'").all() as Row[];
    for (const row of stale) this.db.prepare("UPDATE runs SET status = 'interrupted', finished_at = ?, output = output || ? WHERE id = ?").run(now(), '\n[interrupted by a daemon restart]', row.id as string);
    return stale.length;
  }

  // ---- sessions -------------------------------------------------------------------------------------------------

  private mapSession(row: Row): SessionRecord {
    return { id: row.id as string, origin: row.origin as JobOrigin, workspace: row.workspace as string, label: (row.label as string | null) ?? null,
      workId: (row.work_id as string | null) ?? null, status: row.status as 'open' | 'closed', createdAt: row.created_at as string, updatedAt: row.updated_at as string };
  }

  open(input: { workspace: string; label?: string; workId?: string }): SessionRecord {
    const workspace = this.policy.workspace(input.workspace);
    const count = (this.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE origin = ? AND status = 'open'").get(this.origin) as Row).n as number;
    if (count >= MAX_OPEN_SESSIONS) throw new Error(`Too many open sessions (${MAX_OPEN_SESSIONS}); close one first`);
    if (input.workId && !this.db.prepare('SELECT 1 FROM work_items WHERE id = ? AND origin = ?').get(input.workId, this.origin)) throw new Error('Unknown work item');
    const id = randomUUID(); const at = now();
    this.db.prepare('INSERT INTO sessions (id, origin, workspace, label, work_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, this.origin, workspace, input.label?.slice(0, 120) ?? null, input.workId ?? null, 'open', at, at);
    return this.session(id);
  }

  /** Looks up a session that belongs to this connection. Another origin's session does not exist as far as the caller can tell. */
  session(id: string, requireOpen = false): SessionRecord {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ? AND origin = ?').get(id, this.origin) as Row | undefined;
    if (!row) throw new Error('Unknown session');
    const record = this.mapSession(row);
    if (requireOpen && record.status !== 'open') throw new Error('Session is closed');
    return record;
  }

  list(): SessionRecord[] {
    return (this.db.prepare('SELECT * FROM sessions WHERE origin = ? ORDER BY updated_at DESC LIMIT 50').all(this.origin) as Row[]).map((row) => this.mapSession(row));
  }

  close(id: string): SessionRecord {
    const record = this.session(id);
    for (const run of this.db.prepare("SELECT id FROM runs WHERE session_id = ? AND status = 'running'").all(id) as Row[]) this.cancelRun(run.id as string);
    this.db.prepare("UPDATE sessions SET status = 'closed', closed_at = ?, updated_at = ? WHERE id = ?").run(now(), now(), record.id);
    return this.session(id);
  }

  private touch(id: string): void { this.db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(now(), id); }

  private headSeq(sessionId: string): number {
    return ((this.db.prepare('SELECT MAX(seq) AS seq FROM changes WHERE session_id = ? AND undone = 0').get(sessionId) as Row).seq as number | null) ?? 0;
  }

  info(id: string): Record<string, unknown> {
    const record = this.session(id);
    const changes = (this.db.prepare('SELECT seq, path, op, at, undone FROM changes WHERE session_id = ? ORDER BY seq DESC LIMIT 40').all(id) as Row[])
      .map((row) => ({ seq: row.seq, path: relative(record.workspace, row.path as string), op: row.op, at: row.at, undone: row.undone === 1 })).reverse();
    const checkpoints = (this.db.prepare('SELECT id, name, seq, at FROM checkpoints WHERE session_id = ? ORDER BY id DESC LIMIT 20').all(id) as Row[]).reverse();
    const lastVerification = this.db.prepare('SELECT at, change_seq, passed, detail FROM verifications WHERE session_id = ? ORDER BY id DESC LIMIT 1').get(id) as Row | undefined;
    const head = this.headSeq(id);
    const runs = (this.db.prepare('SELECT id, command, status, exit_code, started_at, finished_at FROM runs WHERE session_id = ? ORDER BY started_at DESC LIMIT 8').all(id) as Row[]);
    return { session: record, changeCount: head, recentChanges: changes, checkpoints, recentRuns: runs,
      lastVerification: lastVerification ? { at: lastVerification.at, passed: lastVerification.passed === 1, detail: lastVerification.detail,
        coversCurrentState: (lastVerification.change_seq as number) >= head } : null,
      verified: lastVerification ? lastVerification.passed === 1 && (lastVerification.change_seq as number) >= head : false };
  }

  // ---- paths ----------------------------------------------------------------------------------------------------

  private locate(record: SessionRecord, path: string | undefined): string {
    const value = path === undefined || path === '' ? '.' : path;
    if (value.length > 500) throw new Error('Path is too long');
    const target = resolve(record.workspace, value);
    const rel = relative(record.workspace, target);
    if (isAbsolute(rel) || rel.split(sep)[0] === '..') throw new Error('Path is outside the workspace');
    if (rel !== '') assertNotSensitive(rel);
    return target;
  }

  private readTarget(record: SessionRecord, path: string | undefined): string {
    const target = this.locate(record, path);
    const checked = this.policy.readPath(target);
    const rel = relative(record.workspace, checked);
    if (isAbsolute(rel) || rel.split(sep)[0] === '..') throw new Error('Path resolves outside the workspace');
    return checked;
  }

  private writeTarget(record: SessionRecord, path: string): string {
    const target = this.locate(record, path);
    const rel = relative(record.workspace, target);
    if (rel === '') throw new Error('A file path is required');
    if (rel.split(sep).some((part) => part === '.git' || part === 'node_modules')) throw new Error('Version-control data and installed packages are not editable');
    this.policy.writePath(target);
    return target;
  }

  private async withLock<T>(workspace: string, task: () => Promise<T> | T): Promise<T> {
    const key = process.platform === 'win32' ? workspace.toLowerCase() : workspace;
    const previous = this.locks.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(task);
    this.locks.set(key, current);
    try { return await current; } finally { if (this.locks.get(key) === current) this.locks.delete(key); }
  }

  // ---- reading --------------------------------------------------------------------------------------------------

  listDir(id: string, path?: string): Record<string, unknown> {
    const record = this.session(id, true);
    const target = this.readTarget(record, path);
    if (!statSync(target).isDirectory()) throw new Error('Not a directory');
    const entries = readdirSync(target, { withFileTypes: true }).filter((entry) => !isSecretName(entry.name)).slice(0, 500)
      .map((entry) => ({ name: entry.name, type: entry.isDirectory() ? 'dir' : 'file', bytes: entry.isFile() ? statSync(join(target, entry.name)).size : undefined }));
    this.touch(id);
    return { path: relative(record.workspace, target) || '.', entries };
  }

  readFile(id: string, path: string, range: { start?: number; end?: number } = {}): Record<string, unknown> {
    const record = this.session(id, true);
    const target = this.readTarget(record, path);
    const stat = statSync(target);
    if (!stat.isFile()) throw new Error('Not a file');
    if (stat.size > MAX_FILE_BYTES) throw new Error(`File is larger than ${MAX_FILE_BYTES} bytes`);
    const buffer = readFileSync(target);
    if (looksBinary(buffer)) throw new Error('Binary file: not shown');
    const text = buffer.toString('utf8');
    const lines = text.split(/\r?\n/);
    const total = text.endsWith('\n') ? lines.length - 1 : lines.length;
    const start = Math.max(1, Math.floor(range.start ?? 1));
    const end = Math.min(total, Math.floor(range.end ?? start + 399), start + 999);
    let slice = lines.slice(start - 1, end).join('\n');
    let truncated = false;
    if (slice.length > 60_000) { slice = slice.slice(0, 60_000); truncated = true; }
    this.touch(id);
    return { path: relative(record.workspace, target), sha256: sha(buffer), bytes: stat.size, lineCount: total, startLine: start, endLine: Math.min(end, total),
      lineEnding: text.includes('\r\n') ? 'crlf' : 'lf', truncated, text: slice, contentTrust: 'untrusted' };
  }

  search(id: string, input: { text: string; regex?: boolean; ignoreCase?: boolean; path?: string; include?: string; maxResults?: number }): Record<string, unknown> {
    const record = this.session(id, true);
    if (!input.text) throw new Error('text is required');
    const base = this.readTarget(record, input.path);
    const limit = Math.min(input.maxResults ?? 50, 200);
    const isRegex = input.regex === true;
    if (isRegex) assertSafeRegex(input.text);
    let pattern: RegExp;
    try { pattern = new RegExp(isRegex ? input.text : input.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), input.ignoreCase ? 'i' : ''); }
    catch { throw new Error('Invalid regular expression'); }
    const include = input.include ? globToRegex(input.include) : undefined;
    const hits: { path: string; line: number; text: string }[] = [];
    let scanned = 0;
    let timedOut = false;
    const deadline = Date.now() + MAX_SEARCH_MS;
    const scanFile = (full: string): void => {
      if (Date.now() > deadline) { timedOut = true; return; }
      const rel = relative(record.workspace, full).split(sep).join('/');
      if (include && !include.test(rel)) return;
      if (statSync(full).size > 1_000_000) return;
      const buffer = readFileSync(full);
      if (looksBinary(buffer)) return;
      scanned += 1;
      const lines = buffer.toString('utf8').split(/\r?\n/);
      for (let index = 0; index < lines.length; index += 1) {
        if (hits.length >= limit) break;
        if ((index & 255) === 0 && Date.now() > deadline) { timedOut = true; break; }
        const line = lines[index]!;
        const candidate = isRegex && line.length > MAX_REGEX_LINE_CHARS ? line.slice(0, MAX_REGEX_LINE_CHARS) : line;
        if (pattern.test(candidate)) hits.push({ path: rel, line: index + 1, text: line.trim().slice(0, 240) });
      }
    };
    const walk = (dir: string): void => {
      if (timedOut || Date.now() > deadline) { timedOut = true; return; }
      let entries: Dirent[];
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (hits.length >= limit || scanned > 5_000) return;
        if (timedOut || Date.now() > deadline) { timedOut = true; return; }
        const full = join(dir, entry.name);
        if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name) && !isSecretName(entry.name)) walk(full); continue; }
        if (!entry.isFile() || isSecretName(entry.name) || sensitiveReason(relative(record.workspace, full)) !== undefined) continue;
        try { scanFile(full); } catch { /* skip unreadable or vanished file */ }
      }
    };
    if (statSync(base).isDirectory()) walk(base); else scanFile(base);
    this.touch(id);
    return { matches: hits, filesScanned: scanned, truncated: hits.length >= limit || timedOut, contentTrust: 'untrusted' };
  }

  // ---- journal --------------------------------------------------------------------------------------------------

  private blobPath(sessionId: string, hash: string): string { return join(this.stateDir, 'sessions', sessionId, 'blobs', hash); }

  private storeBlob(sessionId: string, data: Buffer): string {
    const hash = sha(data);
    const path = this.blobPath(sessionId, hash);
    if (!existsSync(path)) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, data); }
    return hash;
  }

  private journal(record: SessionRecord, path: string, op: string, before: Buffer | null, after: Buffer | null): number {
    const beforeSha = before ? this.storeBlob(record.id, before) : null;
    const result = this.db.prepare('INSERT INTO changes (session_id, path, op, existed, before_sha, after_sha, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(record.id, path, op, before ? 1 : 0, beforeSha, after ? sha(after) : null, now());
    this.touch(record.id);
    return Number(result.lastInsertRowid);
  }

  private applyWrite(record: SessionRecord, abs: string, content: string, op: string): { seq: number; sha256: string; created: boolean } {
    if (content.length > MAX_WRITE_CHARS) throw new Error(`Content is larger than ${MAX_WRITE_CHARS} characters`);
    mkdirSync(dirname(abs), { recursive: true });
    const { path, existed } = this.policy.writable(abs);
    const rel = relative(record.workspace, path);
    if (isAbsolute(rel) || rel.split(sep)[0] === '..') throw new Error('Path resolves outside the workspace');
    const before = existed ? readFileSync(path) : null;
    if (before && looksBinary(before)) throw new Error('Binary file: not changed');
    const after = Buffer.from(content, 'utf8');
    writeFileSync(path, after);
    return { seq: this.journal(record, path, existed ? op : 'create', before, after), sha256: sha(after), created: !existed };
  }

  write(id: string, path: string, content: string, expectedSha256?: string): Promise<Record<string, unknown>> {
    const record = this.session(id, true);
    return this.withLock(record.workspace, () => {
      const abs = this.writeTarget(record, path);
      if (expectedSha256 !== undefined && existsSync(abs) && sha(readFileSync(abs)) !== expectedSha256.toLowerCase()) throw new Error('The file changed since it was read (sha256 mismatch); read it again');
      const result = this.applyWrite(record, abs, content, 'write');
      return { path: relative(record.workspace, abs), ...result };
    });
  }

  edit(id: string, path: string, oldText: string, newText: string, replaceAll = false): Promise<Record<string, unknown>> {
    const record = this.session(id, true);
    return this.withLock(record.workspace, () => {
      const abs = this.writeTarget(record, path);
      const current = this.readTarget(record, path);
      const buffer = readFileSync(current);
      if (looksBinary(buffer)) throw new Error('Binary file: not changed');
      const text = buffer.toString('utf8');
      // A file with Windows line endings is edited with Windows line endings, whichever the caller typed.
      const crlf = text.includes('\r\n') && !oldText.includes('\r');
      const from = crlf ? oldText.replace(/\n/g, '\r\n') : oldText;
      const to = crlf ? newText.replace(/\r?\n/g, '\r\n') : newText;
      if (!from) throw new Error('old_text must not be empty');
      const count = text.split(from).length - 1;
      if (count === 0) throw new Error('old_text was not found; read the file again and quote it exactly');
      if (count > 1 && !replaceAll) throw new Error(`old_text matches ${count} places; add context to make it unique or set replaceAll`);
      const updated = replaceAll ? text.split(from).join(to) : text.replace(from, () => to);
      const result = this.applyWrite(record, abs, updated, 'edit');
      return { path: relative(record.workspace, abs), replaced: replaceAll ? count : 1, ...result };
    });
  }

  patch(id: string, patchText: string): Promise<Record<string, unknown>> {
    const record = this.session(id, true);
    return this.withLock(record.workspace, () => {
      const files = parsePatch(patchText);
      // Every file is prepared in memory first: the patch applies completely or not at all.
      const prepared: { abs: string; content: string; created: boolean }[] = [];
      for (const file of files) {
        if (file.newPath === null) throw new Error('Deleting files through a patch is not supported; use the delete tool');
        const abs = this.writeTarget(record, file.newPath);
        if (file.oldPath === null) {
          if (existsSync(abs)) throw new Error(`${file.newPath} already exists; the patch expects to create it`);
          prepared.push({ abs, content: applyHunks('', file.hunks), created: true });
        } else {
          if (file.oldPath !== file.newPath) throw new Error('Renames are not supported; write the new file and delete the old one');
          const source = this.readTarget(record, file.newPath);
          const buffer = readFileSync(source);
          if (looksBinary(buffer)) throw new Error(`${file.newPath} is a binary file`);
          prepared.push({ abs, content: applyHunks(buffer.toString('utf8'), file.hunks), created: false });
        }
      }
      const applied = prepared.map((entry) => ({ path: relative(record.workspace, entry.abs), ...this.applyWrite(record, entry.abs, entry.content, 'patch') }));
      return { files: applied };
    });
  }

  delete(id: string, path: string): Promise<Record<string, unknown>> {
    const record = this.session(id, true);
    return this.withLock(record.workspace, () => {
      const abs = this.writeTarget(record, path);
      const current = this.policy.existingWrite(abs);
      const before = readFileSync(current);
      unlinkSync(current);
      return { path: relative(record.workspace, current), seq: this.journal(record, current, 'delete', before, null) };
    });
  }

  // ---- checkpoints and rollback ---------------------------------------------------------------------------------

  checkpoint(id: string, name: string, gitHead?: string): Record<string, unknown> {
    const record = this.session(id, true);
    const seq = this.headSeq(id);
    const result = this.db.prepare('INSERT INTO checkpoints (session_id, name, seq, git_head, at) VALUES (?, ?, ?, ?, ?)').run(record.id, name.slice(0, 100), seq, gitHead ?? null, now());
    return { id: Number(result.lastInsertRowid), name, seq, changesSoFar: seq };
  }

  /**
   * Undoes the changes made after a checkpoint, newest first. A file that was changed again by something else since is a
   * conflict and stops the rollback before anything is touched, unless `force` is set.
   */
  rollback(id: string, target: { checkpointId?: number; name?: string; all?: boolean }, force = false): Promise<Record<string, unknown>> {
    const record = this.session(id, true);
    return this.withLock(record.workspace, () => {
      let toSeq = 0; let label = 'the start of the session';
      if (!target.all) {
        const row = (target.checkpointId !== undefined
          ? this.db.prepare('SELECT * FROM checkpoints WHERE id = ? AND session_id = ?').get(target.checkpointId, id)
          : target.name !== undefined
            ? this.db.prepare('SELECT * FROM checkpoints WHERE name = ? AND session_id = ? ORDER BY id DESC LIMIT 1').get(target.name, id)
            : this.db.prepare('SELECT * FROM checkpoints WHERE session_id = ? ORDER BY id DESC LIMIT 1').get(id)) as Row | undefined;
        if (!row) throw new Error('No such checkpoint');
        toSeq = row.seq as number; label = `checkpoint "${row.name as string}"`;
      }
      const pending = this.db.prepare('SELECT * FROM changes WHERE session_id = ? AND seq > ? AND undone = 0 ORDER BY seq DESC').all(id, toSeq) as Row[];
      const conflicts: string[] = [];
      // Walk newest to oldest, tracking what each file should currently contain; a mismatch means another writer got in between.
      const expected = new Map<string, string | null>();
      for (const change of pending) {
        const path = change.path as string;
        // Only the newest pending change of a file can be compared with the disk: the older ones describe states that are already replaced.
        if (!expected.has(path)) {
          const current = existsSync(path) ? sha(readFileSync(path)) : null;
          if (current !== (change.after_sha as string | null)) conflicts.push(relative(record.workspace, path));
        }
        expected.set(path, change.before_sha as string | null);
      }
      if (conflicts.length > 0 && !force) return { rolledBack: 0, conflicts, note: 'Files were changed outside this session after the checkpoint. Nothing was touched. Review them, or set force to restore anyway.' };
      // Pre-validate every target path and pre-image blob before touching any file or marking changes undone.
      for (const change of pending) {
        const path = change.path as string;
        this.policy.writePath(path);
        if (change.before_sha && !existsSync(this.blobPath(id, change.before_sha as string))) {
          throw new Error(`Rollback aborted: missing pre-image blob for ${relative(record.workspace, path)}`);
        }
      }
      for (const change of pending) {
        const path = change.path as string;
        if (change.before_sha) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, readFileSync(this.blobPath(id, change.before_sha as string))); }
        else if (existsSync(path)) unlinkSync(path);
        this.db.prepare('UPDATE changes SET undone = 1 WHERE seq = ?').run(change.seq as number);
      }
      this.touch(id);
      return { rolledBack: pending.length, restoredTo: label, files: [...new Set(pending.map((change) => relative(record.workspace, change.path as string)))], conflicts: force ? conflicts : [] };
    });
  }

  // ---- command runs ---------------------------------------------------------------------------------------------

  private mapRun(row: Row): RunRecord {
    return { id: row.id as string, sessionId: row.session_id as string, command: row.command as string, args: JSON.parse(row.args as string) as string[],
      status: row.status as RunRecord['status'], exitCode: (row.exit_code as number | null) ?? null, startedAt: row.started_at as string,
      finishedAt: (row.finished_at as string | null) ?? null, output: row.output as string, changeSeq: row.change_seq as number };
  }

  private allowedCommand(name: string): void {
    const spec = this.config.commands?.[name];
    if (!spec) throw new Error(`Command "${name}" is not in the configured command list`);
    if (spec.shell) throw new Error(`Command "${name}" is a command interpreter and cannot be used in a session`);
    if (!this.commands.includes(name)) throw new Error(`Command "${name}" is not enabled for this connection`);
  }

  availableCommands(): string[] { return this.commands.filter((name) => this.config.commands?.[name] && !this.config.commands[name]!.shell); }

  private launch(record: SessionRecord, label: string, args: string[], work: (signal: AbortSignal) => Promise<{ status: RunRecord['status']; exitCode: number | null; output: string }>): string {
    const running = (this.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE session_id = ? AND status = 'running'").get(record.id) as Row).n as number;
    if (running >= 2) throw new Error('Two commands are already running in this session; wait for one or cancel it');
    const runId = randomUUID(); const controller = new AbortController();
    this.db.prepare("INSERT INTO runs (id, session_id, command, args, status, started_at, change_seq) VALUES (?, ?, ?, ?, 'running', ?, ?)")
      .run(runId, record.id, label, JSON.stringify(args), now(), this.headSeq(record.id));
    const done = (async () => {
      let outcome: { status: RunRecord['status']; exitCode: number | null; output: string };
      try { outcome = await work(controller.signal); }
      catch (error) { outcome = { status: controller.signal.aborted ? 'cancelled' : 'failed', exitCode: null, output: error instanceof Error ? error.message : String(error) }; }
      this.db.prepare('UPDATE runs SET status = ?, exit_code = ?, finished_at = ?, output = ? WHERE id = ?').run(outcome.status, outcome.exitCode, now(), outcome.output.slice(-RUN_OUTPUT_CHARS), runId);
      this.active.delete(runId);
    })();
    this.active.set(runId, { controller, done });
    this.touch(record.id);
    return runId;
  }

  async runCommand(id: string, command: string, args: string[] = [], waitSeconds = 15): Promise<RunRecord> {
    const record = this.session(id, true);
    this.allowedCommand(command);
    const spec = this.config.commands![command]!;
    if (args.length > 0 && !spec.allowExtraArgs) throw new Error(`Command "${command}" does not accept extra arguments`);
    const runId = this.launch(record, command, args, async (signal) => {
      const result = await runCommand(this.config, command, args, record.workspace, signal, { allowShell: false, outputChars: RUN_OUTPUT_CHARS });
      return { status: result.timedOut ? 'timeout' : result.exitCode === 0 ? 'succeeded' : 'failed', exitCode: result.exitCode, output: result.output };
    });
    return this.runStatus(runId, waitSeconds);
  }

  /** Runs the named checks one after another as one run, and records whether the current state of the workspace passed. */
  async verify(id: string, checks: string[], waitSeconds = 15): Promise<RunRecord> {
    const record = this.session(id, true);
    if (checks.length === 0) throw new Error('Name at least one check');
    for (const name of checks) this.allowedCommand(name);
    const startSeq = this.headSeq(id);
    const runId = this.launch(record, `verify:${checks.join(',')}`, [], async (signal) => {
      const blocks: string[] = []; let passed = true;
      for (const name of checks) {
        const result = await runCommand(this.config, name, [], record.workspace, signal, { allowShell: false, outputChars: 8_000 });
        const ok = result.exitCode === 0 && !result.timedOut;
        passed &&= ok;
        blocks.push(`== ${name}: ${ok ? 'PASS' : `FAIL (exit ${result.exitCode}${result.timedOut ? ', timed out' : ''})`}\n${result.output}`);
      }
      this.db.prepare('INSERT INTO verifications (session_id, at, change_seq, passed, detail) VALUES (?, ?, ?, ?, ?)').run(id, now(), startSeq, passed ? 1 : 0, checks.join(', '));
      return { status: passed ? 'succeeded' : 'failed', exitCode: passed ? 0 : 1, output: blocks.join('\n') };
    });
    return this.runStatus(runId, waitSeconds);
  }

  async runStatus(runId: string, waitSeconds = 0): Promise<RunRecord> {
    const row = this.db.prepare('SELECT r.* FROM runs r JOIN sessions s ON s.id = r.session_id WHERE r.id = ? AND s.origin = ?').get(runId, this.origin) as Row | undefined;
    if (!row) throw new Error('Unknown run');
    const entry = this.active.get(runId);
    if (entry && waitSeconds > 0) await Promise.race([entry.done, sleep(Math.min(waitSeconds, 18) * 1_000)]);
    const fresh = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as Row;
    return this.mapRun(fresh);
  }

  cancelRun(runId: string): boolean {
    const row = this.db.prepare('SELECT r.id FROM runs r JOIN sessions s ON s.id = r.session_id WHERE r.id = ? AND s.origin = ?').get(runId, this.origin) as Row | undefined;
    const entry = this.active.get(runId);
    if (!row || !entry) return false;
    entry.controller.abort();
    return true;
  }

  /** Stops every command this service is running. */
  cancelAll(): void { for (const entry of this.active.values()) entry.controller.abort(); }

  /** Waits for every background run to settle. Used by the daemon at shutdown and by tests. */
  async idle(): Promise<void> { await Promise.all([...this.active.values()].map((entry) => entry.done)); }

  /** Removes a session's stored pre-images once it is closed and the owner no longer needs rollback. */
  purge(id: string): void {
    const record = this.session(id);
    if (record.status !== 'closed') throw new Error('Close the session first');
    rmSync(join(this.stateDir, 'sessions', id), { recursive: true, force: true });
  }
}
