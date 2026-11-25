import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import type { ListenEnd } from '../shared/voice.js';

// The Windows speech helper (electron/voice-helper.ps1) as one persistent child process. This file has no Electron import so it can be
// tested and exercised with plain Node. The helper is started on first use, never from the renderer's text, and stopped with the app.

export type HelperMessage =
  | { type: 'ready' }
  | { type: 'reply'; id: number; ok: true; value: unknown }
  | { type: 'reply'; id: number; ok: false; error: string }
  | { type: 'partial'; session: number; text: string }
  | { type: 'final'; session: number; text: string; confidence: number }
  | { type: 'end'; session: number; reason: ListenEnd; detail?: string }
  | { type: 'speak-end'; id: number | null };

const ENDS: readonly ListenEnd[] = ['done', 'silence', 'unrecognized', 'stopped', 'timeout', 'no-microphone', 'error'];
const int = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);
const text = (value: unknown, max = 2_000): value is string => typeof value === 'string' && value.length <= max;

/** One line of helper output, validated. Anything else (a PowerShell warning, a malformed line) is null and ignored. */
export function parseHelperLine(line: string): HelperMessage | null {
  let raw: unknown;
  try { raw = JSON.parse(line); } catch { return null; }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const m = raw as Record<string, unknown>;
  switch (m.type) {
    case 'ready': return { type: 'ready' };
    case 'reply':
      if (!int(m.id)) return null;
      if (m.ok === true) return { type: 'reply', id: m.id, ok: true, value: m.value ?? null };
      return m.ok === false && text(m.error) ? { type: 'reply', id: m.id, ok: false, error: m.error } : null;
    case 'partial': return int(m.session) && text(m.text, 500) ? { type: 'partial', session: m.session, text: m.text } : null;
    case 'final':
      return int(m.session) && text(m.text, 500) && typeof m.confidence === 'number' && Number.isFinite(m.confidence)
        ? { type: 'final', session: m.session, text: m.text, confidence: m.confidence } : null;
    case 'end':
      return int(m.session) && (ENDS as readonly unknown[]).includes(m.reason)
        ? { type: 'end', session: m.session, reason: m.reason as ListenEnd, ...(text(m.detail, 500) && m.detail ? { detail: m.detail } : {}) } : null;
    case 'speak-end': return { type: 'speak-end', id: int(m.id) ? m.id : null };
    default: return null;
  }
}

/** What the helper reports on hello, validated. */
export interface HelperInventory { voices: { name: string; culture: string }[]; recognizers: { name: string; culture: string }[] }

export function parseInventory(value: unknown): HelperInventory | null {
  if (value === null || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const list = (item: unknown): { name: string; culture: string }[] | null => {
    if (!Array.isArray(item)) return null;
    return item.flatMap((entry) => {
      const e = entry as Record<string, unknown> | null;
      return e && text(e.name, 200) && e.name && text(e.culture, 20) && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(e.culture) ? [{ name: e.name, culture: e.culture }] : [];
    });
  };
  const voices = list(raw.voices); const recognizers = list(raw.recognizers);
  return voices && recognizers ? { voices, recognizers } : null;
}

/** Non-ASCII written as \\u escapes, so the pipe's code page can never change a character. */
export const encodeRequest = (message: Record<string, unknown>): string =>
  `${JSON.stringify(message).replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`;

export interface HelperSpec { command: string; args: string[]; env: NodeJS.ProcessEnv }

/** Windows PowerShell 5.1 (it has System.Speech; PowerShell 7 does not), the fixed script, and a reduced environment. */
export function helperSpec(script: string, env: NodeJS.ProcessEnv = process.env): HelperSpec {
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows';
  const keep = ['SystemRoot', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'PATH', 'PATHEXT', 'COMSPEC', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'USERNAME', 'USERDOMAIN', 'HOMEDRIVE', 'HOMEPATH'];
  const reduced: NodeJS.ProcessEnv = {};
  for (const key of keep) { const value = env[key] ?? env[key.toUpperCase()]; if (value !== undefined) reduced[key] = value; }
  return { command: join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], env: reduced };
}

type Spawn = (spec: HelperSpec) => ChildProcessWithoutNullStreams;
const defaultSpawn: Spawn = (spec) => spawn(spec.command, spec.args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: spec.env });

interface Pending { resolve: (value: { ok: true; value: unknown } | { ok: false; error: string }) => void; timer: NodeJS.Timeout }

/**
 * Talks to the helper. Events: 'partial', 'final', 'end' (with the session id = the id of the listen request), 'speak-end', 'exit'.
 * A crashed helper is started again on the next request; pending requests fail with a clear message instead of hanging.
 */
export class VoiceHost extends EventEmitter {
  private child?: ChildProcessWithoutNullStreams;
  private ready?: Promise<void>;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private buffer = '';
  private stopped = false;

  constructor(private readonly spec: HelperSpec, private readonly spawnFn: Spawn = defaultSpawn, private readonly startTimeoutMs = 30_000) { super(); }

  private start(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      let child: ChildProcessWithoutNullStreams;
      try { child = this.spawnFn(this.spec); } catch (error) { this.ready = undefined; reject(error instanceof Error ? error : new Error(String(error))); return; }
      this.child = child;
      const timer = setTimeout(() => { reject(new Error('The Windows speech helper did not start in time.')); this.kill(); this.child = undefined; this.ready = undefined; }, this.startTimeoutMs);
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-600); });
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        this.buffer += chunk;
        let index: number;
        while ((index = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, index).trim();
          this.buffer = this.buffer.slice(index + 1);
          const message = line ? parseHelperLine(line) : null;
          if (!message) continue;
          if (message.type === 'ready') { clearTimeout(timer); resolve(); continue; }
          this.dispatch(message);
        }
        if (this.buffer.length > 64_000) this.buffer = '';
      });
      child.on('error', (error) => { clearTimeout(timer); reject(error); });
      child.on('exit', (code) => {
        clearTimeout(timer);
        const reason = stderr.trim() ? stderr.trim().split(/\r?\n/).slice(-2).join(' ') : `exit code ${String(code)}`;
        reject(new Error(`The Windows speech helper stopped: ${reason}`));
        this.child = undefined; this.ready = undefined; this.buffer = '';
        for (const [id, pending] of this.pending) { clearTimeout(pending.timer); pending.resolve({ ok: false, error: `The Windows speech helper stopped (${reason}).` }); this.pending.delete(id); }
        this.emit('exit', reason);
      });
    });
    return this.ready;
  }

  private dispatch(message: Exclude<HelperMessage, { type: 'ready' }>): void {
    if (message.type === 'reply') {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer); this.pending.delete(message.id);
      pending.resolve(message.ok ? { ok: true, value: message.value } : { ok: false, error: message.error });
      return;
    }
    this.emit(message.type, message);
  }

  /** Sends one fixed operation. Resolves with the helper's reply; never rejects. */
  async call(op: 'hello' | 'speak' | 'stop-speaking' | 'listen' | 'stop-listening', payload: Record<string, unknown> = {}, timeoutMs = 10_000, onId?: (id: number) => void): Promise<{ ok: true; value: unknown; id: number } | { ok: false; error: string; id: number }> {
    const id = this.nextId++;
    // The caller learns the id (a listen request's id is its session id) before any event of that session can arrive.
    onId?.(id);
    if (this.stopped) return { ok: false, error: 'The voice service has stopped.', id };
    try { await this.start(); } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error), id }; }
    const child = this.child;
    if (!child) return { ok: false, error: 'The Windows speech helper is not running.', id };
    const reply = await new Promise<{ ok: true; value: unknown } | { ok: false; error: string }>((resolve) => {
      const timer = setTimeout(() => { this.pending.delete(id); resolve({ ok: false, error: 'The Windows speech helper did not answer.' }); }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      child.stdin.write(encodeRequest({ ...payload, id, op }));
    });
    return { ...reply, id };
  }

  get running(): boolean { return this.child !== undefined; }

  private kill(): void { try { this.child?.stdin.end(); this.child?.kill(); } catch { /* already gone */ } }

  stop(): void { this.stopped = true; this.kill(); }
}
