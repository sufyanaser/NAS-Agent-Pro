import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { Config, Job } from './types.js';
import { Ledger } from './ledger.js';
import { ExecutionPolicy, remotePolicy } from './policy.js';
import { execute } from './operations.js';
import { startLocalMcpHttp } from './mcp-http.js';
import { startRelayClient, type RelayClient } from './relay-client.js';

function acquireLock(stateDir: string): () => void {
  const path = join(stateDir, 'daemon.lock');
  if (existsSync(path)) {
    const pid = Number(readFileSync(path, 'utf8'));
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
      try { process.kill(pid, 0); throw new Error(`Daemon already running (${pid})`); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
    }
    unlinkSync(path);
  }
  writeFileSync(path, String(process.pid), { flag: 'wx', mode: 0o600 });
  return () => { try { if (readFileSync(path, 'utf8') === String(process.pid)) unlinkSync(path); } catch { return; } };
}

type Executor = (job: Job, policy: ExecutionPolicy, signal: AbortSignal, config: Config) => Promise<string>;
export interface DaemonOptions { execute?: Executor; handleSignals?: boolean; relay?: boolean; log?: (message: string) => void }

const SIGNALS: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'];

export class Daemon {
  private readonly ledger: Ledger;
  private readonly policy: ExecutionPolicy;
  private readonly remote?: ExecutionPolicy;
  private readonly config: Config;
  private readonly executor: Executor;
  private readonly options: DaemonOptions;
  private stopping = false;
  private active?: AbortController;
  private releaseLock?: () => void;
  private http?: Server;
  private relay?: RelayClient;

  constructor(config: Config, options: DaemonOptions = {}) {
    this.config = config;
    this.options = options;
    this.executor = options.execute ?? execute;
    this.ledger = new Ledger(config.stateDir, { maxAttempts: config.maxAttempts });
    this.policy = new ExecutionPolicy(config);
    this.remote = config.remote ? remotePolicy(config) : undefined;
  }

  /** Graceful stop: the running job is aborted and returned to the queue, then the loop exits. */
  stop(): void { this.stopping = true; this.active?.abort(); }

  private async runJob(job: Job): Promise<void> {
    const controller = new AbortController();
    this.active = controller;
    if (this.stopping) controller.abort();
    let interruption: 'cancel' | 'halt' | undefined;
    const watch = setInterval(() => {
      if (this.ledger.get(job.id)?.cancelRequested) { interruption = 'cancel'; controller.abort(); }
      else if (this.ledger.halted()) { interruption ??= 'halt'; controller.abort(); }
    }, Math.min(this.config.pollMs, 250));
    try {
      const policy = job.origin === 'remote' ? this.remote : this.policy;
      if (!policy) throw new Error('Remote control is not configured');
      const result = await this.executor(job, policy, controller.signal, this.config);
      this.ledger.finish(job.id, 'succeeded', result, null);
    } catch (error) {
      if (this.ledger.get(job.id)?.cancelRequested || interruption === 'cancel') this.ledger.finish(job.id, 'cancelled', null, 'Cancelled');
      else if (controller.signal.aborted) this.ledger.requeue(job.id, this.stopping ? 'Daemon stopping' : 'Halt switch set');
      else this.ledger.finish(job.id, 'failed', null, error instanceof Error ? error.message : String(error));
    } finally { clearInterval(watch); this.active = undefined; }
  }

  async run(): Promise<void> {
    const onSignal = (): void => this.stop();
    const handleSignals = this.options.handleSignals ?? true;
    try {
      this.releaseLock = acquireLock(this.config.stateDir);
      this.ledger.recover();
      if (this.config.mcpHttpPort) this.http = await startLocalMcpHttp(this.config, this.ledger, this.policy);
      if (this.remote && this.options.relay !== false) this.relay = startRelayClient(this.config, this.ledger, this.remote, this.options.log);
      if (handleSignals) for (const signal of SIGNALS) process.once(signal, onSignal);
      while (!this.stopping) {
        let job: Job | null = null;
        try { job = this.ledger.claim(); }
        catch (error) { this.options.log?.(`claim failed: ${error instanceof Error ? error.message : String(error)}`); }
        if (!job) { await new Promise((resolve) => setTimeout(resolve, this.config.pollMs)); continue; }
        try { await this.runJob(job); }
        catch (error) {
          // A ledger write failed; the job stays running in the ledger and startup recovery will release it.
          this.options.log?.(`job ${job.id} bookkeeping failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } finally {
      if (handleSignals) for (const signal of SIGNALS) process.removeListener(signal, onSignal);
      if (this.relay) await this.relay.close().catch(() => undefined);
      if (this.http) await new Promise<void>((resolve) => this.http!.close(() => resolve()));
      this.releaseLock?.();
      this.ledger.close();
    }
  }
}
