import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { Config, Job } from './types.js';
import { Ledger } from './ledger.js';
import { ExecutionPolicy, remotePolicy } from './policy.js';
import { execute, type JobServices } from './operations.js';
import { startLocalMcpHttp } from './mcp-http.js';
import { startRelayClient, type RelayClient } from './relay-client.js';
import { enrollUntilAccepted, ensureEnrollment, probeDevice, readLink, registerUntilAccepted, remoteMode } from './enroll.js';
import { RESET_HINT, identityStamp, loadOrCreateIdentity, type DeviceIdentity, type KeyProtector } from './device-identity.js';
import { McpHub } from './mcp-hub.js';
import { AgentEvents, sessionFeed } from './events.js';
import { ActivityLog } from './activity-log.js';
import { startGuardProxy, type GuardProxy } from './guard-proxy.js';
import { createWorkbenches, type Workbenches } from './workbench.js';
import { readStop } from './desktop-guard.js';
import type { InstanceHandle } from './instance.js';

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

type Executor = (job: Job, policy: ExecutionPolicy, signal: AbortSignal, config: Config, services?: JobServices) => Promise<string>;
/** activityLogDir: where the activity log (src/activity-log.ts) is written; without it nothing is logged, so tests leave no files behind. */
/** instance: the machine-wide lock the caller took before starting (src/instance.ts); the daemon publishes its port on it and answers GET /health with it. The caller releases it. */
/** keyProtector: how the device key is wrapped at rest; the default is Windows DPAPI for the current user. Tests pass their own. */
/** remoteTiming: how often the link switch is reread and a closed tunnel is probed; tests shorten both. */
export interface DaemonOptions { execute?: Executor; handleSignals?: boolean; relay?: boolean; log?: (message: string) => void; activityLogDir?: string; instance?: InstanceHandle; keyProtector?: KeyProtector; remoteTiming?: { checkMs?: number; probeMs?: number } }

const SIGNALS: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'];

/** How often the daemon rereads the owner's remote link switch. Turning it off takes effect within this time, with no restart. */
const LINK_CHECK_MS = 2_000;
/** While the tunnel stays closed, how often the daemon asks the relay whether it still knows this device. */
const PROBE_MS = 60_000;

export class Daemon {
  /** Opens (or makes, on the first start) this install's key pair. A key that cannot be opened never stops the daemon; the link stays off. */
  private openIdentity(): void {
    this.identity = undefined;
    try { this.identity = loadOrCreateIdentity(this.config.stateDir, this.options.keyProtector); }
    catch (error) { this.options.log?.(`device identity unavailable, the remote link stays off: ${error instanceof Error ? error.message : String(error)}`); }
    this.identityStamp = identityStamp(this.config.stateDir);
  }

  private dropRemote(): void {
    this.enrollment?.stop();
    this.enrollment = undefined;
    const relay = this.relay;
    this.relay = undefined;
    if (relay) void relay.close().catch(() => undefined);
  }

  private startRemote(identity: DeviceIdentity, remote: ExecutionPolicy): void {
    const connect = (): void => {
      this.enrollment = undefined;
      if (this.stopping || this.identity !== identity || !readLink(this.config.stateDir).enabled) return;
      this.lastProbe = Date.now();
      this.relay = startRelayClient(this.config, this.ledger, remote, this.options.log,
        (connected) => this.events.emit({ type: 'relay.changed', at: new Date().toISOString(), connected }), this.benches.remote, { identity });
    };
    // A rotated key cannot enroll again (the device id comes from the first key) and does not need to: the relay already holds it.
    if (identity.rotated) { this.options.log?.('remote link: on, connecting with the rotated key'); connect(); return; }
    this.options.log?.('remote link: on, enrolling this device on the relay');
    this.enrollment = enrollUntilAccepted(this.config, identity, (message) => this.options.log?.(message), connect);
  }

  /**
   * Follows the owner's link switch for an install with its own key pair: on means enroll (if needed) and connect, off means disconnect.
   * The switch is a file in the state directory that only the PC's own CLI and app write; no tool or connection can reach it.
   * It also picks up a key rotated or reset from the CLI, and re-enrolls when the relay stopped knowing this device.
   */
  private syncRemoteLink(): void {
    if (!this.keyMode || !this.remote) return;
    const now = Date.now();
    if (now - this.lastLinkCheck < (this.options.remoteTiming?.checkMs ?? LINK_CHECK_MS)) return;
    this.lastLinkCheck = now;
    if (identityStamp(this.config.stateDir) !== this.identityStamp) {
      this.options.log?.('device identity changed on disk (rotation or reset), reloading it');
      this.dropRemote();
      this.openIdentity();
      this.blockedUntil = 0;
    }
    const identity = this.identity;
    if (!identity) return;
    const wanted = readLink(this.config.stateDir).enabled;
    if (!wanted) {
      if (this.relay || this.enrollment) { this.options.log?.('remote link: off, disconnecting from the relay'); this.dropRemote(); }
      return;
    }
    if (!this.relay && !this.enrollment) { if (now >= this.blockedUntil) this.startRemote(identity, this.remote); return; }
    if (!this.relay || this.relay.connected() || this.probing || now - this.lastProbe < (this.options.remoteTiming?.probeMs ?? PROBE_MS)) return;
    // The tunnel has been closed for a while: find out whether the relay is unreachable or no longer knows this device.
    this.lastProbe = now;
    this.probing = true;
    void probeDevice(this.config, identity).then((probe) => {
      this.probing = false;
      if (probe.state !== 'unknown' || this.identity !== identity || !this.relay) return;
      this.dropRemote();
      if (/clock_skew/.test(probe.detail ?? '')) {
        this.options.log?.("relay refused this PC's requests because its clock differs from the relay's by more than two minutes; set the Windows clock, the daemon tries again in ten minutes");
        this.blockedUntil = Date.now() + 600_000;
      } else if (identity.rotated) {
        this.options.log?.(`relay no longer knows this device (${probe.detail ?? ''}). ${RESET_HINT}`);
        this.blockedUntil = Date.now() + 3_600_000;
      } else this.options.log?.(`relay no longer knows this device (${probe.detail ?? ''}), enrolling again`);
    }).catch(() => { this.probing = false; });
  }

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
  private enrollment?: { stop(): void };
  /** This install's own key pair; absent for a legacy install, which still proves itself with its device token. */
  private identity?: DeviceIdentity;
  /** True for an install that proves itself with its own key pair (every install that carries no token from an earlier version). */
  private keyMode = false;
  private identityStamp = 'none';
  private lastLinkCheck = 0;
  private lastProbe = 0;
  private probing = false;
  /** After a refusal the daemon cannot fix by itself (a wrong clock, a rotated key the relay dropped) it waits until this time. */
  private blockedUntil = 0;
  private guardProxy?: GuardProxy;
  private lastHalted?: boolean;
  private activity?: ActivityLog;
  private readonly hub: McpHub;
  private readonly benches: Workbenches;
  /** Live feed for a desktop UI or monitor. Nothing in the daemon depends on a listener being present. */
  readonly events = new AgentEvents();

  constructor(config: Config, options: DaemonOptions = {}) {
    this.config = config;
    this.options = options;
    this.executor = options.execute ?? execute;
    this.ledger = new Ledger(config.stateDir, { maxAttempts: config.maxAttempts });
    this.policy = new ExecutionPolicy(config);
    this.remote = config.remote ? remotePolicy(config) : undefined;
    // Every hosted MCP tool call passes the same path policy as a job does.
    this.hub = new McpHub(config.mcpServers, { policy: this.policy });
    this.benches = createWorkbenches(config, this.policy, this.remote, undefined, this.hub, { isHalted: () => this.ledger.halted() });
  }

  /** Graceful stop: the running job is aborted and returned to the queue, then the loop exits. */
  stop(): void { this.stopping = true; this.active?.abort(); }

  private async runJob(job: Job): Promise<void> {
    const controller = new AbortController();
    this.active = controller;
    if (this.stopping) controller.abort();
    let interruption: 'cancel' | 'halt' | 'desktop-stop' | undefined;
    let completedResult: string | undefined;
    const checkStop = (): void => {
      if (this.ledger.get(job.id)?.cancelRequested) { interruption = 'cancel'; controller.abort(); }
      else if (readStop(this.config.stateDir).stopped) { interruption = 'desktop-stop'; controller.abort(); }
      else if (this.ledger.halted()) { interruption ??= 'halt'; controller.abort(); }
    };
    const watch = setInterval(checkStop, Math.min(this.config.pollMs, 250));
    try {
      checkStop();
      controller.signal.throwIfAborted();
      const policy = job.origin === 'remote' ? this.remote : this.policy;
      if (!policy) throw new Error('Remote control is not configured');
      this.events.emit({ type: 'task.started', at: new Date().toISOString(), id: job.id, kind: job.kind, origin: job.origin ?? 'local', attempt: job.attempts });
      const result = await this.executor(job, policy, controller.signal, this.config,
        { bridge: (job.origin === 'remote' ? this.benches.remote : this.benches.local)?.bridge, computer: this.benches.computerDriver });
      completedResult = result;
      checkStop();
      // A completed external action cannot be rolled back by cancellation.
      // Never report a job as successful once the emergency stop was observed.
      controller.signal.throwIfAborted();
      this.ledger.finish(job.id, 'succeeded', result, null);
    } catch (error) {
      if (this.ledger.get(job.id)?.cancelRequested || interruption === 'cancel') this.ledger.finish(job.id, 'cancelled', null, 'Cancelled');
      else if (interruption === 'desktop-stop') this.ledger.finish(job.id, 'cancelled', null, 'Cancelled by desktop emergency stop; inspect any external side effects before retrying');
      else if (controller.signal.aborted && completedResult !== undefined) {
        const reason = this.stopping ? 'Daemon stopping' : 'Halt switch set';
        this.ledger.finish(job.id, 'cancelled', completedResult, `${reason} after executor completion; inspect any external side effects; no automatic retry`);
      }
      else if (controller.signal.aborted) {
        const reason = this.stopping ? 'Daemon stopping' : 'Halt switch set';
        const status = this.ledger.requeue(job.id, reason);
        if (status) this.events.emit({ type: 'task.requeued', at: new Date().toISOString(), id: job.id, kind: job.kind, status, reason });
      }
      else this.ledger.finish(job.id, 'failed', null, error instanceof Error ? error.message : String(error));
    } finally {
      clearInterval(watch); this.active = undefined;
      const final = this.ledger.get(job.id);
      if (final && !['queued', 'running'].includes(final.status)) this.events.emit({ type: 'task.finished', at: new Date().toISOString(), id: job.id, kind: job.kind, status: final.status });
    }
  }

  async run(): Promise<void> {
    const onSignal = (): void => this.stop();
    const handleSignals = this.options.handleSignals ?? true;
    try {
      this.releaseLock = acquireLock(this.config.stateDir);
      this.ledger.recover();
      // No command survives a restart: runs still marked as running belong to the previous process.
      for (const bench of [this.benches.local, this.benches.remote]) bench?.sessions?.recoverRuns();
      // The activity log follows the same two feeds as the desktop UI (the daemon's events and the session runs); it never affects a run.
      if (this.options.activityLogDir) { this.activity = new ActivityLog(this.options.activityLogDir, this.options.log); this.activity.attach(this.events, sessionFeed); }
      this.benches.monitor?.start(); // read-only following of watched conversations
      if (this.config.mcpHttpPort) this.http = await startLocalMcpHttp(this.config, this.ledger, this.policy, this.hub, this.events, this.benches.local,
        { onerror: (error) => this.options.log?.(`mcp-http error: ${error.message}`), identity: this.options.instance ? () => this.options.instance?.record : undefined });
      const address = this.http?.address();
      if (address && typeof address === 'object') this.options.instance?.setPort(address.port);
      // Shared guard proxy for hosted browser servers (Playwright MCP): public addresses only, no exceptions.
      if (this.config.guardProxyPort) this.guardProxy = await startGuardProxy({ allowPrivate: false, allowedHosts: [] }, this.config.guardProxyPort);
      if (this.remote && this.options.relay !== false) {
        if (remoteMode(this.config.stateDir) === 'legacy') {
          // A device token from an earlier version, or the owner's own relay configuration: it connects as it always did.
          if (this.config.remote?.enrollKey && ensureEnrollment(this.config)) {
            this.enrollment = registerUntilAccepted(this.config, (message) => this.options.log?.(message));
          }
          this.relay = startRelayClient(this.config, this.ledger, this.remote, this.options.log,
            (connected) => this.events.emit({ type: 'relay.changed', at: new Date().toISOString(), connected }), this.benches.remote);
        } else {
          // Every other install has its own key pair, made here on the first start. Making it uses no network; the relay hears of this
          // PC only when the owner turns the remote link on (syncRemoteLink below). A key that cannot be opened never stops the daemon.
          this.keyMode = true;
          this.openIdentity();
        }
      }
      if (handleSignals) for (const signal of SIGNALS) process.once(signal, onSignal);
      this.events.emit({ type: 'daemon.started', at: new Date().toISOString(), pid: process.pid });
      while (!this.stopping) {
        this.syncRemoteLink();
        const halted = this.ledger.halted();
        if (halted !== this.lastHalted) {
          if (halted) {
            for (const bench of [this.benches.local, this.benches.remote]) {
              bench?.sessions?.cancelAll();
              bench?.orchestrator?.cancelActive();
            }
          }
          if (this.lastHalted !== undefined) this.events.emit({ type: 'halt.changed', at: new Date().toISOString(), halted });
          this.lastHalted = halted;
        }
        let job: Job | null = null;
        try { if (!readStop(this.config.stateDir).stopped) job = this.ledger.claim(); }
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
      this.events.emit({ type: 'daemon.stopping', at: new Date().toISOString() });
      this.activity?.close();
      await this.hub.close().catch(() => undefined);
      if (this.guardProxy) await this.guardProxy.close().catch(() => undefined);
      this.enrollment?.stop();
      if (this.relay) await this.relay.close().catch(() => undefined);
      if (this.http) await new Promise<void>((resolve) => this.http!.close(() => resolve()));
      await this.benches.close().catch(() => undefined);
      this.releaseLock?.();
      this.ledger.close();
    }
  }
}
