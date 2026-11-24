import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Durable state of the interactive tools: sessions and their change journal, checkpoints, command runs, verification
 * records, task memory and the conversation registry. It lives in its own SQLite file in the state directory, next to
 * the job ledger, so interactive work survives a daemon restart and a new conversation can pick it up.
 */
export const STORE_FILE = 'workbench.db';

export function now(): string { return new Date().toISOString(); }

/** Accountability for interactive browser, desktop and bridge actions: what was done and by whom, never typed text or page content. */
export function recordAudit(db: DatabaseSync, origin: string, tool: string, detail: string): void {
  db.prepare('INSERT INTO interactive_audit (at, origin, tool, detail) VALUES (?, ?, ?, ?)').run(now(), origin, tool, detail.slice(0, 300));
}

export function openStore(stateDir: string): DatabaseSync {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(stateDir, STORE_FILE));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = OFF;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, origin TEXT NOT NULL, workspace TEXT NOT NULL, label TEXT, work_id TEXT,
      status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, closed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS changes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, path TEXT NOT NULL, op TEXT NOT NULL,
      existed INTEGER NOT NULL, before_sha TEXT, after_sha TEXT, at TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS changes_session ON changes (session_id, seq);
    CREATE TABLE IF NOT EXISTS checkpoints (
      id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, name TEXT NOT NULL, seq INTEGER NOT NULL,
      git_head TEXT, at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, command TEXT NOT NULL, args TEXT NOT NULL, status TEXT NOT NULL,
      exit_code INTEGER, started_at TEXT NOT NULL, finished_at TEXT, output TEXT NOT NULL DEFAULT '', change_seq INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS verifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, at TEXT NOT NULL, change_seq INTEGER NOT NULL,
      passed INTEGER NOT NULL, detail TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS work_items (
      id TEXT PRIMARY KEY, origin TEXT NOT NULL, title TEXT NOT NULL, goal TEXT NOT NULL, workspace TEXT,
      status TEXT NOT NULL DEFAULT 'open', plan TEXT NOT NULL DEFAULT '[]', summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY, origin TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '[]',
      workspace TEXT, work_id TEXT, session_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY, origin TEXT NOT NULL, platform TEXT NOT NULL, channel TEXT NOT NULL, external_id TEXT NOT NULL,
      url TEXT, title TEXT, project TEXT, work_id TEXT, workspace TEXT, status TEXT NOT NULL DEFAULT 'active',
      message_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_seen_at TEXT,
      UNIQUE (origin, platform, channel, external_id)
    );
    CREATE TABLE IF NOT EXISTS bridge_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL, direction TEXT NOT NULL, role TEXT NOT NULL,
      text TEXT NOT NULL, sha256 TEXT NOT NULL, handoff_id TEXT, at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS bridge_messages_conversation ON bridge_messages (conversation_id, id);
    CREATE TABLE IF NOT EXISTS interactive_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, origin TEXT NOT NULL, tool TEXT NOT NULL, detail TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS handoffs (
      id TEXT PRIMARY KEY, origin TEXT NOT NULL, conversation_id TEXT, source_conversation_id TEXT, work_id TEXT,
      instruction TEXT NOT NULL, status TEXT NOT NULL, job_id TEXT, response_message_id INTEGER, error TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
  `);
  return db;
}
