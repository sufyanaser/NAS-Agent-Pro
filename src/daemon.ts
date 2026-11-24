import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './types.js';
import { Ledger } from './ledger.js';
import { ExecutionPolicy } from './policy.js';
import { execute } from './operations.js';
import { startLocalMcpHttp } from './mcp-http.js';
import type { Server } from 'node:http';

function acquireLock(stateDir: string): () => void {
  const path = join(stateDir, 'daemon.lock');
  if (existsSync(path)) {
    const pid = Number(readFileSync(path, 'utf8'));
    if (Number.isInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); throw new Error(`Daemon already running (${pid})`); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
    }
    unlinkSync(path);
  }
  writeFileSync(path, String(process.pid), { flag: 'wx', mode: 0o600 });
  return () => { try { if (readFileSync(path, 'utf8') === String(process.pid)) unlinkSync(path); } catch { return; } };
}

export class Daemon {
  private readonly ledger: Ledger;
  private readonly policy: ExecutionPolicy;
  private readonly config: Config;
  private stopping = false;
  private active?: AbortController;
  private releaseLock?: () => void;
  private http?: Server;

  constructor(config: Config) {
    this.config = config;
    this.ledger = new Ledger(config.stateDir);
    this.policy = new ExecutionPolicy(config);
  }

  async run(): Promise<void> {
    const shutdown = (): void => { this.stopping = true; this.active?.abort(); };
    try {
      this.releaseLock = acquireLock(this.config.stateDir);
      this.ledger.recover();
      if (this.config.mcpHttpPort) this.http = await startLocalMcpHttp(this.config, this.ledger, this.policy);
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
      while (!this.stopping) {
        const job = this.ledger.claim();
        if (!job) { await new Promise((resolve) => setTimeout(resolve, this.config.pollMs)); continue; }
        this.active = new AbortController();
        const watch = setInterval(() => {
          if (this.ledger.halted() || this.ledger.get(job.id)?.cancelRequested) this.active?.abort();
        }, Math.min(this.config.pollMs, 250));
        try {
          const result = await execute(job, this.policy, this.active.signal, this.config);
          this.ledger.finish(job.id, 'succeeded', result, null);
        } catch (error) {
          const cancelled = this.active.signal.aborted || this.ledger.get(job.id)?.cancelRequested;
          this.ledger.finish(job.id, cancelled ? 'cancelled' : 'failed', null,
            cancelled ? 'Cancelled' : error instanceof Error ? error.message : String(error));
        } finally { clearInterval(watch); this.active = undefined; }
      }
    } finally {
      process.removeListener('SIGINT', shutdown);
      process.removeListener('SIGTERM', shutdown);
      if (this.http) await new Promise<void>((resolve) => this.http!.close(() => resolve()));
      this.releaseLock?.();
      this.ledger.close();
    }
  }
}
