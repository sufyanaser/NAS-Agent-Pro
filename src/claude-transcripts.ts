import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { looksLikeSecret } from './memory.js';

/**
 * Read-only access to the Claude Code session store (the JSON-lines transcripts the official Claude CLI and desktop app keep under
 * `~/.claude/projects/<workspace slug>/<session id>.jsonl`). The bridge monitor follows a session by reading what was appended since its last
 * look. Nothing here writes, locks or renames a file, so a running Claude session is never disturbed; a line still being written is left for
 * the next read. Only user prompts and assistant text are kept as text. Tool calls are reduced to the tool name, and tool inputs and results
 * (file contents, command output) are never copied.
 */

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_TEXT = 20_000;
const CHUNK = 4 * 1024 * 1024;

export type TranscriptEvent =
  | { kind: 'user'; text: string; at: string }
  | { kind: 'assistant'; text: string; at: string }
  | { kind: 'tool_use'; tool: string; toolId: string; at: string }
  | { kind: 'tool_result'; toolId: string; error: boolean; at: string }
  | { kind: 'turn_end'; at: string }
  | { kind: 'interrupted'; at: string }
  | { kind: 'error'; text: string; at: string }
  | { kind: 'title'; text: string; at: string };

export function claudeStoreRoot(): string {
  return join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects');
}

/** The folder name Claude Code uses for a workspace: every character that is not a letter or digit becomes a dash. */
export function workspaceSlug(workspace: string): string {
  return resolve(workspace).replace(/[^a-zA-Z0-9]/g, '-');
}

/** The transcript file of one session, or undefined when the id is malformed or the path would leave the store. */
export function transcriptPath(workspace: string, sessionId: string, store = claudeStoreRoot()): string | undefined {
  if (!SESSION_ID.test(sessionId)) return undefined;
  const file = join(store, workspaceSlug(workspace), `${sessionId}.jsonl`);
  if (!existsSync(file)) return file;
  // A link inside the store must not lead the reader anywhere else.
  try { const real = realpathSync(file); const root = realpathSync(store); return real.startsWith(root + sep) ? real : undefined; } catch { return undefined; }
}

const clean = (text: string): string => {
  const cut = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n[truncated: ${text.length} characters]` : text;
  return looksLikeSecret(cut) ? '[withheld: the text looks like it contains a credential or token]' : cut;
};

const textOf = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((block): block is { type: 'text'; text: string } => Boolean(block) && (block as { type?: unknown }).type === 'text' && typeof (block as { text?: unknown }).text === 'string')
    .map((block) => block.text).join('\n');
};

/** What one transcript line means for someone following the conversation. Lines of sub-agents, hooks, caches and bookkeeping mean nothing here. */
export function interpretLine(line: string): TranscriptEvent[] {
  // Most lines are large bookkeeping records; only these four kinds matter, so the rest are not even parsed.
  if (!/"type":"(user|assistant|system|custom-title)"/.test(line)) return [];
  let entry: Record<string, unknown>;
  try { entry = JSON.parse(line) as Record<string, unknown>; } catch { return []; }
  const at = typeof entry.timestamp === 'string' ? entry.timestamp : new Date().toISOString();
  if (entry.type === 'custom-title') return typeof entry.customTitle === 'string' && entry.customTitle.trim() ? [{ kind: 'title', text: entry.customTitle.trim().slice(0, 200), at }] : [];
  if (entry.isSidechain === true || entry.isMeta === true || entry.isCompactSummary === true) return [];
  const message = (entry.message ?? {}) as { role?: unknown; content?: unknown; stop_reason?: unknown };
  if (entry.type === 'system') {
    return entry.level === 'error' ? [{ kind: 'error', text: clean(String(entry.content ?? entry.subtype ?? 'error')).slice(0, 500), at }] : [];
  }
  if (entry.type === 'assistant') {
    if (entry.isApiErrorMessage === true) return [{ kind: 'error', text: clean(textOf(message.content)).slice(0, 500) || 'The model request failed', at }];
    const events: TranscriptEvent[] = [];
    for (const block of Array.isArray(message.content) ? message.content as Record<string, unknown>[] : []) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) events.push({ kind: 'assistant', text: clean(block.text), at });
      else if (block?.type === 'tool_use' && typeof block.name === 'string') events.push({ kind: 'tool_use', tool: block.name.slice(0, 80), toolId: String(block.id ?? ''), at });
    }
    if (message.stop_reason === 'end_turn' || message.stop_reason === 'stop_sequence') events.push({ kind: 'turn_end', at });
    if (message.stop_reason === 'max_tokens' || message.stop_reason === 'refusal') events.push({ kind: 'error', text: `The answer stopped early (${message.stop_reason})`, at });
    return events;
  }
  if (entry.type !== 'user') return [];
  const events: TranscriptEvent[] = [];
  for (const block of Array.isArray(message.content) ? message.content as Record<string, unknown>[] : []) {
    if (block?.type === 'tool_result') events.push({ kind: 'tool_result', toolId: String(block.tool_use_id ?? ''), error: block.is_error === true, at });
  }
  const text = textOf(message.content).trim();
  if (text.startsWith('[Request interrupted by user')) events.push({ kind: 'interrupted', at });
  // Harness records typed into the same stream (slash commands, their output, reminders) are not something the person said.
  else if (text && !/^<(local-command-|command-|system-reminder|task-notification)/.test(text)) events.push({ kind: 'user', text: clean(text), at });
  return events;
}

export interface Cursor { offset: number; skip: boolean }

/**
 * Reads what was appended after the cursor, complete lines only. A line longer than one read (a huge tool result) is skipped rather than
 * buffered, since such lines never carry anything the monitor keeps. A file that became shorter is followed from its new end.
 */
export function readAppended(file: string, cursor: Cursor, maxBytes = CHUNK): { events: TranscriptEvent[]; cursor: Cursor; size: number } {
  let fd: number;
  try { fd = openSync(file, 'r'); } catch { return { events: [], cursor, size: 0 }; }
  try {
    const size = fstatSync(fd).size;
    if (size < cursor.offset) return { events: [], cursor: { offset: size, skip: false }, size };
    if (size === cursor.offset) return { events: [], cursor, size };
    const length = Math.min(size - cursor.offset, maxBytes);
    const buffer = Buffer.alloc(length);
    const read = readSync(fd, buffer, 0, length, cursor.offset);
    const chunk = buffer.subarray(0, read);
    const lastNewline = chunk.lastIndexOf(0x0a);
    if (lastNewline === -1) {
      // No line ended inside this read: either it is still being written (a short tail) or it is longer than a whole read.
      return read === maxBytes ? { events: [], cursor: { offset: cursor.offset + read, skip: true }, size } : { events: [], cursor, size };
    }
    let start = 0;
    if (cursor.skip) start = chunk.indexOf(0x0a) + 1; // the rest of the over-long line
    const events: TranscriptEvent[] = [];
    for (const line of chunk.subarray(start, lastNewline).toString('utf8').split('\n')) if (line.length > 2) events.push(...interpretLine(line));
    return { events, cursor: { offset: cursor.offset + lastNewline + 1, skip: false }, size };
  } finally { closeSync(fd); }
}

/** The end of a transcript: its size and the events of its last part, to learn the current state without replaying the whole file. */
export function readTail(file: string, bytes = 512 * 1024): { events: TranscriptEvent[]; size: number } {
  let size: number;
  try { size = statSync(file).size; } catch { return { events: [], size: 0 }; }
  const from = Math.max(0, size - bytes);
  // Starting in the middle of a line, so the first partial line is dropped like an over-long one.
  const result = readAppended(file, { offset: from, skip: from > 0 }, bytes);
  return { events: result.events, size: result.cursor.offset };
}

export interface SessionInfo { sessionId: string; title: string | null; modifiedAt: string; sizeBytes: number }

/** The sessions Claude Code keeps for one workspace, newest first. Titles are the session's own title, or the start of its first prompt. */
export function listSessions(workspace: string, limit = 30, store = claudeStoreRoot()): SessionInfo[] {
  const dir = join(store, workspaceSlug(workspace));
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  const files: { name: string; stat: { mtimeMs: number; size: number } }[] = [];
  for (const name of names) {
    if (!name.endsWith('.jsonl') || !SESSION_ID.test(name.slice(0, -6))) continue;
    try { const stat = statSync(join(dir, name)); files.push({ name, stat: { mtimeMs: stat.mtimeMs, size: stat.size } }); } catch { /* removed meanwhile */ }
  }
  files.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
  return files.slice(0, Math.min(limit, 100)).map(({ name, stat }) => {
    const file = join(dir, name);
    const tail = readTail(file, 256 * 1024).events;
    let title = [...tail].reverse().find((event) => event.kind === 'title')?.text ?? null;
    if (!title) {
      const head = readAppended(file, { offset: 0, skip: false }, 256 * 1024).events.find((event) => event.kind === 'user');
      title = head && head.kind === 'user' ? head.text.replace(/\s+/g, ' ').slice(0, 80) : null;
    }
    return { sessionId: name.slice(0, -6), title, modifiedAt: new Date(Number(stat.mtimeMs)).toISOString(), sizeBytes: Number(stat.size) };
  });
}
