import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Client for scripts/desktop-host.ps1, the long-running Windows host. Starting PowerShell and compiling its helpers costs about half a second,
 * so the host is started once, on first use, and reused; a host that dies or hangs is replaced on the next call (auto reconnect). Every call is
 * timed, so the latency of each action can be reported.
 */

export interface HostSpec { command: string; args: string[] }

export function defaultHostSpec(): HostSpec {
  const script = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'desktop-host.ps1');
  return {
    command: join(process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
  };
}

export interface ActionStats { count: number; errors: number; lastMs: number; p50Ms: number; p95Ms: number; maxMs: number }
export interface HostTelemetry { running: boolean; pid?: number; elevated?: boolean; starts: number; restarts: number; lastStartupMs?: number; lastError?: string; actions: Record<string, ActionStats> }

interface Pending { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }

const SAMPLES = 200;

export class DesktopHost {
  private child?: ChildProcessWithoutNullStreams;
  private starting?: Promise<void>;
  private buffer = '';
  private nextRid = 1;
  private readonly pending = new Map<number, Pending>();
  private queue: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private starts = 0;
  private lastStartupMs?: number;
  private lastError?: string;
  private readonly samples = new Map<string, { count: number; errors: number; ms: number[]; last: number }>();

  constructor(private readonly spec: HostSpec = defaultHostSpec(), private readonly options: { startTimeoutMs?: number; defaultTimeoutMs?: number; allowElevated?: boolean } = {}) {}

  /** Whether the running host has Administrator rights (it inherits the daemon's token); known after the first start. */
  elevated?: boolean;

  /** One request at a time, in order: the host is single-threaded and two captures must not interleave with a fit. */
  request<T = Record<string, unknown>>(action: string, args: Record<string, unknown> = {}, timeoutMs = this.options.defaultTimeoutMs ?? 30_000): Promise<T> {
    const run = this.queue.then(() => this.send<T>(action, args, timeoutMs));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async send<T>(action: string, args: Record<string, unknown>, timeoutMs: number): Promise<T> {
    if (this.stopped) throw new Error('The desktop host has been stopped');
    await this.ensureStarted();
    const started = Date.now();
    try {
      const value = await this.exchange<T>(action, args, timeoutMs);
      this.record(action, Date.now() - started, false);
      return value;
    } catch (error) {
      this.record(action, Date.now() - started, true);
      throw error;
    }
  }

  private exchange<T>(action: string, args: Record<string, unknown>, timeoutMs: number): Promise<T> {
    const child = this.child;
    if (!child || child.killed || child.exitCode !== null || child.stdin.destroyed) return Promise.reject(new Error('The desktop host is not running'));
    const rid = this.nextRid++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(rid);
        // A host that does not answer in time is replaced: whatever it was doing cannot be trusted to finish cleanly.
        this.kill(`The desktop host did not answer ${action} within ${timeoutMs} ms`);
        reject(new Error(`The desktop host did not answer ${action} within ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(rid, { resolve: resolve as (value: unknown) => void, reject, timer });
      try {
        child.stdin.write(`${JSON.stringify({ rid, action, args })}\n`);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(rid);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private ensureStarted(): Promise<void> {
    if (this.child && this.child.exitCode === null && !this.child.killed) return Promise.resolve();
    this.starting ??= this.start().finally(() => { this.starting = undefined; });
    return this.starting;
  }

  private async start(): Promise<void> {
    const begun = Date.now();
    const child = spawn(this.spec.command, this.spec.args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    this.starts += 1;
    this.buffer = '';
    child.stdin.on('error', (error) => { this.lastError = error.message; });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.onData(chunk));
    child.stderr.on('data', (chunk: string) => { this.lastError = chunk.trim().slice(0, 300) || this.lastError; });
    child.once('exit', (code) => {
      // A host that was already replaced (killed after a timeout) exits late: its calls were failed by kill(), and what is pending now
      // belongs to the new host, so only the current host's exit may fail them.
      if (this.child !== child) return;
      this.child = undefined;
      this.failAll(`The desktop host stopped (exit code ${code ?? 'none'})`);
    });
    child.once('error', (error) => {
      this.lastError = error.message;
      if (this.child !== child) return;
      this.child = undefined;
      this.failAll(`The desktop host failed to start (${error.message})`);
    });
    try {
      const pong = await this.exchange<{ elevated?: boolean }>('ping', {}, this.options.startTimeoutMs ?? 20_000);
      this.elevated = pong?.elevated === true;
      this.lastStartupMs = Date.now() - begun;
      // No Administrator by default: an elevated host could drive elevated windows, which the permission checks were not designed for.
      if (this.elevated && this.options.allowElevated !== true) {
        this.kill('The desktop host runs as Administrator; it is refused unless computerUse.allowElevated is set');
        throw new Error('runs as Administrator; run the daemon without elevation or set computerUse.allowElevated');
      }
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      throw new Error(`The desktop host could not start: ${this.lastError}`);
    }
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let newline: number;
    while ((newline = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      let message: { rid?: unknown; ok?: unknown; result?: unknown; error?: unknown };
      try { message = JSON.parse(line) as typeof message; } catch { continue; } // only protocol lines are ever written, but never let noise break the stream
      const waiting = typeof message.rid === 'number' ? this.pending.get(message.rid) : undefined;
      if (!waiting) continue;
      this.pending.delete(message.rid as number);
      clearTimeout(waiting.timer);
      if (message.ok === true) waiting.resolve(message.result);
      else waiting.reject(new Error(typeof message.error === 'string' ? message.error : 'The desktop host reported an error'));
    }
  }

  private failAll(reason: string): void {
    for (const [rid, waiting] of this.pending) { clearTimeout(waiting.timer); waiting.reject(new Error(reason)); this.pending.delete(rid); }
  }

  private kill(reason: string): void {
    this.lastError = reason;
    const child = this.child;
    this.child = undefined;
    if (child && child.exitCode === null) child.kill();
    this.failAll(reason);
  }

  private record(action: string, ms: number, failed: boolean): void {
    const entry = this.samples.get(action) ?? { count: 0, errors: 0, ms: [], last: 0 };
    entry.count += 1; if (failed) entry.errors += 1; entry.last = ms;
    entry.ms.push(ms); if (entry.ms.length > SAMPLES) entry.ms.shift();
    this.samples.set(action, entry);
  }

  telemetry(): HostTelemetry {
    const actions: Record<string, ActionStats> = {};
    for (const [action, entry] of this.samples) {
      const sorted = [...entry.ms].sort((a, b) => a - b);
      const at = (q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
      actions[action] = { count: entry.count, errors: entry.errors, lastMs: entry.last, p50Ms: at(0.5), p95Ms: at(0.95), maxMs: sorted[sorted.length - 1] ?? 0 };
    }
    const running = this.child !== undefined && this.child.exitCode === null;
    return { running, ...(running ? { pid: this.child?.pid } : {}), ...(this.elevated !== undefined ? { elevated: this.elevated } : {}), starts: this.starts, restarts: Math.max(0, this.starts - 1),
      ...(this.lastStartupMs !== undefined ? { lastStartupMs: this.lastStartupMs } : {}), ...(this.lastError ? { lastError: this.lastError } : {}), actions };
  }

  /** Ends the host (emergency stop, shutdown). A later request starts a new one unless stop(true) made it permanent. */
  stop(permanent = false): void {
    if (permanent) this.stopped = true;
    this.kill('The desktop host was stopped');
  }
}
