import type { DatabaseSync } from 'node:sqlite';

/** Coalesces only last-read timestamps. Authorization, journals, decisions and run records stay synchronous. */
export class SessionReadActivity {
  private readonly pending = new Map<string, { origin: string; at: string }>();
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(private readonly db: DatabaseSync, private readonly delayMs = 1000) {}

  record(id: string, origin: string, at: string): void {
    if (this.closed) throw new Error('Session read activity is closed');
    const previous = this.pending.get(id);
    if (!previous || previous.at < at) this.pending.set(id, { origin, at });
    this.schedule();
  }

  latest(id: string, stored: string): string {
    const pending = this.pending.get(id)?.at;
    return pending && pending > stored ? pending : stored;
  }

  forget(id: string): void {
    this.pending.delete(id);
    if (!this.pending.size && this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private schedule(): void {
    if (this.closed || this.timer || !this.pending.size) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      try { this.flush(); }
      catch (error) {
        // Retain the unflushed metadata for a later attempt; do not hide the failure.
        console.warn('Session read activity flush failed:', error instanceof Error ? error.message : String(error));
        this.schedule();
      }
    }, this.delayMs);
    this.timer.unref();
  }

  /** Do not overwrite a newer durable update or resurrect a closed session. */
  flush(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    if (!this.pending.size) return;
    const update = this.db.prepare("UPDATE sessions SET updated_at = ? WHERE id = ? AND origin = ? AND status = 'open' AND updated_at < ?");
    for (const [id, entry] of this.pending) {
      update.run(entry.at, id, entry.origin, entry.at);
      this.pending.delete(id);
    }
  }

  /** Workbench owns the database lifecycle and flushes before closing it. */
  close(): void {
    this.closed = true;
    this.flush();
  }
}
