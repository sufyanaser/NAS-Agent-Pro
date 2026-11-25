import type { HubServerState } from './mcp-hub.js';

/**
 * Health of the MCP servers the hub hosts: per server, whether a tools/list round trip succeeds, how many tools it advertises and
 * how many of the permitted ones are among them, how long the round trip took, the last error and when it was checked.
 *
 * A check goes through the hub's normal path (`advertisedTools`, which uses the same connection and the same one-reconnect rule as
 * every call), so it measures what a real call would meet and changes nothing about how calls are made. A server that is not
 * connected yet is connected by the check; for a stdio server that means its process is started. Results are kept for a short time
 * so a client asking repeatedly does not keep reconnecting.
 */

/** What the health check needs from the hub; `McpHub` provides it, tests use a fake. */
export interface HubProbeTarget {
  names(): string[];
  describe(): HubServerState[];
  advertisedTools(name: string): Promise<string[]>;
}

export interface HubServerHealth {
  name: string;
  transport: 'stdio' | 'http';
  reachable: boolean;
  /** Tools the server advertises (all of them, permitted or not). */
  toolCount?: number;
  /** Permitted tools (from the config) the server actually advertises. */
  permittedAdvertised?: number;
  /** Permitted tools the server does not advertise: a misconfiguration or a changed server. */
  missingTools?: string[];
  /** Milliseconds for the tools/list round trip, including the connection when one had to be opened. */
  latencyMs?: number;
  /** The server was not connected before this check, so the latency includes starting or connecting to it. */
  coldStart?: boolean;
  lastError?: string;
  checkedAt: string;
  /** Last time this hub instance saw the server healthy. */
  lastHealthyAt?: string;
}

export interface HubHealthReport {
  servers: HubServerHealth[];
  checkedAt: string;
  /** The report came from the cache; pass refresh to check again. */
  cached: boolean;
  cacheSeconds: number;
  notes: string[];
}

export interface HubHealthOptions {
  /** How long a report is reused. Default 30 s. */
  cacheMs?: number;
  /** A server that has not answered within this time is reported unreachable. Default 15 s. */
  timeoutMs?: number;
  now?: () => number;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 300);

export class HubHealth {
  private report?: { at: number; value: HubHealthReport };
  private pending?: Promise<HubHealthReport>;
  private runSeq = 0;
  private readonly healthyAt = new Map<string, string>();
  private readonly cacheMs: number;
  private readonly timeoutMs: number;
  private readonly now: () => number;

  constructor(private readonly hub: HubProbeTarget, options: HubHealthOptions = {}) {
    this.cacheMs = options.cacheMs ?? 30_000;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.now = options.now ?? Date.now;
  }

  /** The last report, if any, without checking anything. */
  cachedReport(): HubHealthReport | undefined {
    return this.report ? { ...this.report.value, cached: true } : undefined;
  }

  async check(refresh = false): Promise<HubHealthReport> {
    if (!refresh && this.report && this.now() - this.report.at < this.cacheMs) return { ...this.report.value, cached: true };
    // Concurrent non-refresh callers share an in-flight check; refresh=true forces a new check.
    if (!refresh && this.pending) return this.pending;
    const seq = ++this.runSeq;
    const current = this.run(seq).finally(() => { if (this.pending === current) this.pending = undefined; });
    this.pending = current;
    return current;
  }

  private async run(seq: number): Promise<HubHealthReport> {
    const states = new Map(this.hub.describe().map((state) => [state.name, state]));
    const servers = await Promise.all(this.hub.names().map((name) => this.one(name, states.get(name))));
    const value: HubHealthReport = {
      servers, checkedAt: new Date(this.now()).toISOString(), cached: false, cacheSeconds: Math.round(this.cacheMs / 1000),
      notes: [
        'A check lists the tools of each hosted server through the same connection the calls use; a server that was not connected is connected (a stdio server is started).',
        'Calls are made exactly as before; this report does not change them.',
      ],
    };
    if (seq === this.runSeq) this.report = { at: this.now(), value };
    return value;
  }

  private async one(name: string, state: HubServerState | undefined): Promise<HubServerHealth> {
    const started = this.now();
    const coldStart = !(state?.connected ?? false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`No answer within ${Math.round(this.timeoutMs / 1000)} s`)), this.timeoutMs);
      timer.unref?.();
    });
    const probe = this.hub.advertisedTools(name);
    // Attach a noop rejection handler so a probe settling after timeout never triggers UnhandledPromiseRejection.
    probe.catch(() => undefined);
    try {
      const advertised = await Promise.race([probe, timeout]);
      const checkedAt = new Date(this.now()).toISOString();
      const permitted = state?.allowedTools ?? [];
      const missing = permitted.filter((tool) => !advertised.includes(tool));
      this.healthyAt.set(name, checkedAt);
      return { name, transport: state?.transport ?? 'stdio', reachable: true, toolCount: advertised.length, permittedAdvertised: permitted.length - missing.length,
        ...(missing.length ? { missingTools: missing } : {}), latencyMs: this.now() - started, coldStart, checkedAt, lastHealthyAt: checkedAt };
    } catch (error) {
      return { name, transport: state?.transport ?? 'stdio', reachable: false, latencyMs: this.now() - started, coldStart, lastError: message(error),
        checkedAt: new Date(this.now()).toISOString(), ...(this.healthyAt.has(name) ? { lastHealthyAt: this.healthyAt.get(name) } : {}) };
    } finally { if (timer) clearTimeout(timer); }
  }
}
