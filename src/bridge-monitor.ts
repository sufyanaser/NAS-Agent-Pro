import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { JobOrigin } from './types.js';
import { looksLikeSecret } from './memory.js';
import { now } from './store.js';
import { claudeStoreRoot, readAppended, readTail, transcriptPath, type Cursor, type TranscriptEvent } from './claude-transcripts.js';

/**
 * Live, read-only monitoring of bridge conversations. A monitor follows one registry conversation and turns what happens in it into a
 * state (running, waiting, completed, failed, interrupted, stalled) and a numbered stream of events that MCP clients and the Conversation
 * Bridge screen read incrementally. Sources:
 *  - `claude-code`: the session's own transcript in the Claude Code store, read as it grows (see claude-transcripts.ts);
 *  - `connector`: a ChatGPT or Claude conversation that reports about itself through the MCP connector (bridge_checkin, bridge_report);
 *  - `web`: what a bridge_extract task finds on the page, compared with the previous extraction.
 * The monitor has no way to write into a conversation: it never sends a message, presses a control or touches a session file.
 * Monitors, events and messages are partitioned by origin like the rest of the bridge.
 */

type Row = Record<string, unknown>;
export type MonitorState = 'idle' | 'running' | 'waiting' | 'waiting_approval' | 'completed' | 'failed' | 'interrupted' | 'stalled';
export const MONITOR_STATES: readonly MonitorState[] = ['idle', 'running', 'waiting', 'waiting_approval', 'completed', 'failed', 'interrupted', 'stalled'];
export type EventType = 'watch' | 'message' | 'progress' | 'state' | 'error' | 'handoff';
export type MonitorSource = 'claude-code' | 'connector' | 'web';

export interface MonitorInfo {
  conversationId: string; source: MonitorSource; active: boolean; state: MonitorState; detail: string | null;
  pendingTool: string | null; pendingSince: string | null; startedAt: string; updatedAt: string; lastActivityAt: string | null; lastEventSeq: number | null;
}
export interface MonitorEvent { seq: number; conversationId: string; type: EventType; state: MonitorState | null; summary: string; messageId: number | null; at: string }

export interface Progress { state: MonitorState; detail: string | null; pendingTool: string | null; pendingSince: string | null }

export const REDACTED_SECRET = '[withheld: the text looks like it contains a credential or token]';
export const redactSecretText = (text: string): string => (looksLikeSecret(text) ? REDACTED_SECRET : text);

/** How one transcript event changes what is known about the conversation. Pure, so every transition can be tested. */
export function reduce(current: Progress, event: TranscriptEvent): Progress {
  switch (event.kind) {
    case 'user': return { state: 'running', detail: 'A new request was sent', pendingTool: null, pendingSince: null };
    case 'assistant': return { ...current, state: current.state === 'waiting' || current.state === 'stalled' || current.state === 'idle' ? 'running' : current.state, detail: 'The assistant is answering' };
    case 'tool_use': return { state: 'running', detail: `Using the tool ${event.tool}`, pendingTool: event.tool, pendingSince: event.at };
    case 'tool_result': return { state: 'running', detail: event.error ? `The tool ${current.pendingTool ?? ''} reported an error; the assistant continues`.replace('  ', ' ') : 'A tool finished', pendingTool: null, pendingSince: null };
    case 'turn_end': return { state: 'completed', detail: 'The assistant finished its answer', pendingTool: null, pendingSince: null };
    case 'interrupted': return { state: 'interrupted', detail: 'The request was interrupted by the user', pendingTool: null, pendingSince: null };
    case 'error': return { state: 'failed', detail: redactSecretText(event.text).slice(0, 300), pendingTool: null, pendingSince: null };
    default: return current;
  }
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const short = (text: string, length = 200): string => { const flat = text.replace(/\s+/g, ' ').trim(); return flat.length > length ? `${flat.slice(0, length)}…` : flat; };

export interface MonitorOptions {
  /** Claude Code store root; tests point it at a temporary folder. */
  store?: string;
  pollMs?: number;
  /** A tool call pending this long without output is reported as waiting (it runs long, or it waits for the owner's approval). */
  pendingHintMs?: number;
  /** A running conversation silent this long, with no tool pending, is reported as stalled (possibly interrupted). */
  stallMs?: number;
  /** A monitor with no activity this long stops by itself. */
  idleStopMs?: number;
}

export class BridgeMonitor {
  private timer?: NodeJS.Timeout;
  private readonly store: string;
  private readonly pollMs: number;
  private readonly pendingHintMs: number;
  private readonly stallMs: number;
  private readonly idleStopMs: number;

  constructor(private readonly db: DatabaseSync, options: MonitorOptions = {}) {
    this.store = options.store ?? claudeStoreRoot();
    this.pollMs = options.pollMs ?? 2_000;
    this.pendingHintMs = options.pendingHintMs ?? 30_000;
    this.stallMs = options.stallMs ?? 5 * 60_000;
    this.idleStopMs = options.idleStopMs ?? 6 * 60 * 60_000;
    db.exec(`
      CREATE TABLE IF NOT EXISTS bridge_monitors (
        conversation_id TEXT PRIMARY KEY, origin TEXT NOT NULL, source TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
        offset INTEGER NOT NULL DEFAULT 0, skip INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'idle', detail TEXT,
        pending_tool TEXT, pending_since TEXT, hinted INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_activity_at TEXT
      );
      CREATE TABLE IF NOT EXISTS bridge_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL, origin TEXT NOT NULL, type TEXT NOT NULL, state TEXT,
        summary TEXT NOT NULL, message_id INTEGER, at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS bridge_events_origin ON bridge_events (origin, seq);
    `);
  }

  // ---- reading --------------------------------------------------------------------------------------------------

  private info(row: Row): MonitorInfo {
    const last = this.db.prepare('SELECT MAX(seq) AS seq FROM bridge_events WHERE conversation_id = ?').get(row.conversation_id as string) as { seq: number | null };
    return { conversationId: row.conversation_id as string, source: row.source as MonitorSource, active: row.active === 1, state: row.state as MonitorState,
      detail: (row.detail as string | null) ?? null, pendingTool: (row.pending_tool as string | null) ?? null, pendingSince: (row.pending_since as string | null) ?? null,
      startedAt: row.started_at as string, updatedAt: row.updated_at as string, lastActivityAt: (row.last_activity_at as string | null) ?? null, lastEventSeq: last.seq };
  }

  monitors(origin: JobOrigin, conversationId?: string): MonitorInfo[] {
    const rows = conversationId
      ? this.db.prepare('SELECT * FROM bridge_monitors WHERE origin = ? AND conversation_id = ?').all(origin, conversationId)
      : this.db.prepare('SELECT * FROM bridge_monitors WHERE origin = ? ORDER BY active DESC, updated_at DESC LIMIT 100').all(origin);
    return (rows as Row[]).map((row) => this.info(row));
  }

  /** Events after a sequence number, oldest first, with the number to pass next time. */
  events(origin: JobOrigin, filter: { after?: number; conversationId?: string; limit?: number } = {}): { events: MonitorEvent[]; cursor: number } {
    const where = ['origin = ?', 'seq > ?']; const params: (string | number)[] = [origin, filter.after ?? 0];
    if (filter.conversationId) { where.push('conversation_id = ?'); params.push(filter.conversationId); }
    const rows = this.db.prepare(`SELECT * FROM bridge_events WHERE ${where.join(' AND ')} ORDER BY seq LIMIT ?`).all(...params, Math.min(filter.limit ?? 50, 200)) as Row[];
    const events = rows.map((row) => ({ seq: row.seq as number, conversationId: row.conversation_id as string, type: row.type as EventType, state: (row.state as MonitorState | null) ?? null,
      summary: row.summary as string, messageId: (row.message_id as number | null) ?? null, at: row.at as string }));
    return { events, cursor: events.at(-1)?.seq ?? filter.after ?? this.latest(origin) };
  }

  latest(origin: JobOrigin): number {
    return (this.db.prepare('SELECT MAX(seq) AS seq FROM bridge_events WHERE origin = ?').get(origin) as { seq: number | null }).seq ?? 0;
  }

  /** Waits until an event after the cursor exists or the time is up. Polls the database, so it also works from a second process. */
  async wait(origin: JobOrigin, after: number, conversationId: string | undefined, ms: number): Promise<void> {
    const end = Date.now() + Math.min(Math.max(ms, 0), 18_000);
    while (Date.now() < end) {
      if (this.events(origin, { after, conversationId, limit: 1 }).events.length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }

  // ---- recording ------------------------------------------------------------------------------------------------

  record(origin: JobOrigin, conversationId: string, type: EventType, summary: string, extra: { state?: MonitorState; messageId?: number; at?: string } = {}): number {
    const safeSummary = redactSecretText(summary);
    const result = this.db.prepare('INSERT INTO bridge_events (conversation_id, origin, type, state, summary, message_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(conversationId, origin, type, extra.state ?? null, safeSummary.slice(0, 400), extra.messageId ?? null, extra.at ?? now());
    return Number(result.lastInsertRowid);
  }

  /**
   * Stores a message seen in the conversation and says whether it was new. A transcript line is read exactly once, so a repeated sentence is a
   * new message; only what the bridge itself just sent or received (the same text within the last 35 minutes) is not stored a second time.
   * With once, any earlier copy of the same text counts (a backfill or a report repeated by its sender).
   */
  observe(conversationId: string, role: string, text: string, options: { direction?: string; once?: boolean } = {}): { id: number; created: boolean } {
    const safeText = redactSecretText(text);
    const digest = sha(safeText); const direction = options.direction ?? 'observed';
    const existing = (options.once
      ? this.db.prepare('SELECT id FROM bridge_messages WHERE conversation_id = ? AND sha256 = ? AND role = ? ORDER BY id DESC LIMIT 1').get(conversationId, digest, role)
      : this.db.prepare("SELECT id FROM bridge_messages WHERE conversation_id = ? AND sha256 = ? AND direction IN ('sent', 'received') AND at >= ? ORDER BY id DESC LIMIT 1")
        .get(conversationId, digest, new Date(Date.now() - 35 * 60_000).toISOString())) as { id: number } | undefined;
    if (existing) return { id: existing.id, created: false };
    const result = this.db.prepare('INSERT INTO bridge_messages (conversation_id, direction, role, text, sha256, handoff_id, at) VALUES (?, ?, ?, ?, ?, NULL, ?)')
      .run(conversationId, direction, role, safeText.slice(0, 100_000), digest, now());
    this.db.prepare('UPDATE conversations SET message_count = message_count + 1, updated_at = ?, last_seen_at = ? WHERE id = ?').run(now(), now(), conversationId);
    return { id: Number(result.lastInsertRowid), created: true };
  }

  private setProgress(conversationId: string, progress: Progress, activity: boolean, hinted = false): void {
    this.db.prepare(`UPDATE bridge_monitors SET state = ?, detail = ?, pending_tool = ?, pending_since = ?, hinted = ?, updated_at = ?${activity ? ', last_activity_at = ?' : ''} WHERE conversation_id = ?`)
      .run(...[progress.state, progress.detail, progress.pendingTool, progress.pendingSince, hinted ? 1 : 0, now(), ...(activity ? [now()] : []), conversationId]);
  }

  // ---- watching -------------------------------------------------------------------------------------------------

  /** Starts (or restarts) following a conversation. Read-only: for a Claude Code session it begins at the end of its transcript. */
  watch(origin: JobOrigin, conversation: { id: string; channel: string; workspace: string | null; externalId: string }, options: { backfill?: number } = {}): MonitorInfo {
    const source: MonitorSource = conversation.channel === 'claude-code' ? 'claude-code' : conversation.channel === 'connector' ? 'connector' : 'web';
    let offset = 0; let progress: Progress = { state: 'idle', detail: null, pendingTool: null, pendingSince: null };
    if (source === 'claude-code') {
      const file = conversation.workspace ? transcriptPath(conversation.workspace, conversation.externalId, this.store) : undefined;
      if (!file) throw new Error('This Claude Code conversation has no workspace or a malformed session id, so its transcript cannot be found');
      const tail = readTail(file);
      offset = tail.size;
      // The current state comes from the end of the transcript; nothing before this moment is replayed as events.
      for (const event of tail.events) progress = reduce(progress, event);
      const title = [...tail.events].reverse().find((event) => event.kind === 'title');
      if (title) this.db.prepare('UPDATE conversations SET title = COALESCE(title, ?) WHERE id = ?').run(redactSecretText(title.text), conversation.id);
      const wanted = Math.min(Math.max(options.backfill ?? 0, 0), 50);
      if (wanted > 0) {
        const spoken = tail.events.filter((event): event is Extract<TranscriptEvent, { kind: 'user' | 'assistant' }> => event.kind === 'user' || event.kind === 'assistant').slice(-wanted);
        for (const event of spoken) this.observe(conversation.id, event.kind, event.text, { once: true });
      }
      if (tail.size === 0) progress = { ...progress, detail: 'No transcript exists yet; it is followed as soon as the session writes one' };
    } else if (source === 'connector') {
      progress = { ...progress, detail: 'The conversation reports about itself with bridge_report' };
    } else {
      progress = { ...progress, detail: 'Updated each time a bridge_extract task reads the page' };
    }
    const at = now();
    this.db.prepare(`INSERT INTO bridge_monitors (conversation_id, origin, source, active, offset, skip, state, detail, pending_tool, pending_since, hinted, started_at, updated_at, last_activity_at)
      VALUES (?, ?, ?, 1, ?, 0, ?, ?, ?, ?, 0, ?, ?, ?)
      ON CONFLICT (conversation_id) DO UPDATE SET active = 1, source = excluded.source, offset = excluded.offset, skip = 0, state = excluded.state, detail = excluded.detail,
        pending_tool = excluded.pending_tool, pending_since = excluded.pending_since, hinted = 0, updated_at = excluded.updated_at, last_activity_at = excluded.last_activity_at`)
      .run(conversation.id, origin, source, offset, progress.state, progress.detail, progress.pendingTool, progress.pendingSince, at, at, at);
    this.record(origin, conversation.id, 'watch', `Monitoring started (${source}, read-only)`, { state: progress.state });
    return this.monitors(origin, conversation.id)[0]!;
  }

  unwatch(origin: JobOrigin, conversationId: string): MonitorInfo {
    const changed = this.db.prepare('UPDATE bridge_monitors SET active = 0, updated_at = ? WHERE conversation_id = ? AND origin = ?').run(now(), conversationId, origin);
    if (Number(changed.changes) !== 1) throw new Error('This conversation is not being monitored');
    this.record(origin, conversationId, 'watch', 'Monitoring stopped');
    return this.monitors(origin, conversationId)[0]!;
  }

  isWatched(conversationId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM bridge_monitors WHERE conversation_id = ? AND active = 1').get(conversationId));
  }

  /** A state the conversation (or the bridge, for a hand-off) reports itself. */
  setState(origin: JobOrigin, conversationId: string, state: MonitorState, detail: string): void {
    const row = this.db.prepare('SELECT state, detail FROM bridge_monitors WHERE conversation_id = ? AND origin = ? AND active = 1').get(conversationId, origin) as Row | undefined;
    if (!row) return;
    const safeDetail = redactSecretText(detail);
    this.setProgress(conversationId, { state, detail: safeDetail.slice(0, 300), pendingTool: null, pendingSince: null }, true);
    if (row.state !== state) this.record(origin, conversationId, state === 'failed' ? 'error' : 'state', safeDetail, { state });
  }

  // ---- following Claude Code transcripts ------------------------------------------------------------------------

  /** One pass over every active Claude Code monitor: read what was appended, record it, and notice long silences. */
  tick(nowMs = Date.now()): void {
    const rows = this.db.prepare("SELECT m.*, c.workspace, c.external_id FROM bridge_monitors m JOIN conversations c ON c.id = m.conversation_id WHERE m.active = 1 AND m.source = 'claude-code'").all() as Row[];
    for (const row of rows) {
      try { this.follow(row, nowMs); } catch { /* one unreadable transcript must not stop the others */ }
    }
  }

  private follow(row: Row, nowMs: number): void {
    const id = row.conversation_id as string; const origin = row.origin as JobOrigin;
    const file = transcriptPath(String(row.workspace ?? ''), String(row.external_id), this.store);
    if (!file) return;
    let cursor: Cursor = { offset: Number(row.offset), skip: row.skip === 1 };
    let progress: Progress = { state: row.state as MonitorState, detail: (row.detail as string | null) ?? null, pendingTool: (row.pending_tool as string | null) ?? null, pendingSince: (row.pending_since as string | null) ?? null };
    let grew = false;
    // Several reads per pass, so a burst of output is caught up without waiting for the next pass.
    for (let pass = 0; pass < 8; pass += 1) {
      const read = readAppended(file, cursor);
      if (read.cursor.offset === cursor.offset && read.cursor.skip === cursor.skip) break;
      // Another process following the same store must not record the same lines twice: the cursor moves only from where this pass found it.
      const moved = this.db.prepare('UPDATE bridge_monitors SET offset = ?, skip = ? WHERE conversation_id = ? AND offset = ? AND active = 1').run(read.cursor.offset, read.cursor.skip ? 1 : 0, id, cursor.offset);
      if (Number(moved.changes) !== 1) return;
      cursor = read.cursor; grew = true;
      for (const event of read.events) {
        const before = progress.state;
        progress = reduce(progress, event);
        if (event.kind === 'title') { this.db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(redactSecretText(event.text), id); continue; }
        if (event.kind === 'user' || event.kind === 'assistant') {
          const safeText = redactSecretText(event.text);
          const message = this.observe(id, event.kind, safeText);
          this.record(origin, id, 'message', `${event.kind}: ${short(safeText)}`, { state: progress.state, messageId: message.id, at: event.at });
        } else if (event.kind === 'tool_use') this.record(origin, id, 'progress', `Tool call: ${event.tool}`, { state: progress.state, at: event.at });
        else if (event.kind === 'tool_result' && event.error) this.record(origin, id, 'progress', 'A tool call reported an error; the assistant continues', { state: progress.state, at: event.at });
        else if (event.kind === 'error') this.record(origin, id, 'error', redactSecretText(event.text), { state: 'failed', at: event.at });
        if (progress.state !== before && event.kind !== 'error') this.record(origin, id, 'state', progress.detail ?? progress.state, { state: progress.state, at: event.at });
      }
    }
    if (grew) { this.setProgress(id, progress, true); return; }
    const silentMs = nowMs - Date.parse(String(row.last_activity_at ?? row.updated_at));
    if (progress.pendingTool && progress.state === 'running' && row.hinted !== 1 && nowMs - Date.parse(progress.pendingSince ?? String(row.updated_at)) >= this.pendingHintMs) {
      const detail = `The tool ${progress.pendingTool} has been pending for ${Math.round(this.pendingHintMs / 1000)} s or more: it is still running, or it waits for the owner's approval`;
      this.setProgress(id, { ...progress, state: 'waiting', detail }, false, true);
      this.record(origin, id, 'state', detail, { state: 'waiting' });
    } else if (progress.state === 'running' && !progress.pendingTool && silentMs >= this.stallMs) {
      const detail = `No output for ${Math.round(this.stallMs / 60_000)} minutes while a request was in progress; it may have been interrupted`;
      this.setProgress(id, { ...progress, state: 'stalled', detail }, false);
      this.record(origin, id, 'state', detail, { state: 'stalled' });
    } else if (silentMs >= this.idleStopMs) {
      this.db.prepare('UPDATE bridge_monitors SET active = 0, updated_at = ? WHERE conversation_id = ?').run(now(), id);
      this.record(origin, id, 'watch', 'Monitoring stopped by itself after a long silence');
    }
  }

  /** Called by the daemon only: one process follows the transcripts, every process can read the result. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { try { this.tick(); } catch { /* the next pass tries again */ } }, this.pollMs);
    this.timer.unref();
  }

  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
}
