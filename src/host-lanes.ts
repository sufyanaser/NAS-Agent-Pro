import { DesktopHost, defaultHostSpec, type HostLike, type HostSpec, type HostTelemetry } from './desktop-host.js';
import { CircuitBreakers, Failure, type BreakerOptions } from './resilience.js';

/**
 * Two independent desktop workers instead of one, and a circuit breaker per application on each.
 *
 * Why: scripts/desktop-host.ps1 is single-threaded and a UI Automation call to a provider that stopped answering cannot be interrupted from inside
 * it. With one worker, that one hang stalled every other call (pictures, key presses, window listing) until the time limit, after which the
 * whole worker, and the element ids it held, was thrown away. Now:
 *  - lane `uia`: uia_find, uia_act and input that names an element (the element ids live in this worker), the only calls that walk another
 *    application's automation tree;
 *  - lane `io`: everything else (windows, launch, pictures, coordinate input, closing). A hung UI Automation call replaces only the `uia` worker, and
 *    pictures and coordinate input keep working, which is the permitted way to go on (see FALLBACK);
 *  - a breaker per lane and application: after a hang, calls to that application on that lane fail at once with `target_unresponsive` and a
 *    retry time, instead of each costing a full time limit, and one probe call is let through after a cooldown.
 * Both workers run the same script with the same permission checks; nothing here widens what a call may do.
 */

export type Lane = 'uia' | 'io';

export const FALLBACK = 'desktop_capture or computer_screenshot still show the window (observe); desktop_input with x and y still acts on it (interact, same approval rules). No engine is switched automatically.';

export function laneOf(action: string, args: Record<string, unknown> = {}): Lane {
  if (action === 'uia_find' || action === 'uia_act') return 'uia';
  if (action === 'input' && (args.element !== undefined || args.toElement !== undefined)) return 'uia';
  return 'io';
}

const asApp = (value: unknown): string | undefined => (typeof value === 'string' && value.length > 0 ? value.toLowerCase() : undefined);

export class RoutedDesktopHost implements HostLike {
  private readonly lanes: Record<Lane, DesktopHost>;
  private readonly breakers: CircuitBreakers;
  /** Window handle to application, learned from what the workers report, so one breaker covers all windows of an application. */
  private readonly appOf = new Map<number, string>();

  constructor(spec: HostSpec = defaultHostSpec(), options: ConstructorParameters<typeof DesktopHost>[1] = {}, breaker: BreakerOptions = {}) {
    this.lanes = { uia: new DesktopHost(spec, options), io: new DesktopHost(spec, options) };
    this.breakers = new CircuitBreakers(breaker);
  }

  get elevated(): boolean | undefined { return this.lanes.io.elevated ?? this.lanes.uia.elevated; }

  private keyOf(args: Record<string, unknown>): string {
    const app = asApp(args.app);
    if (app) return `app:${app}`;
    if (typeof args.window === 'number') return `app:${this.appOf.get(args.window) ?? `window-${args.window}`}`;
    return '*';
  }

  private learn(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    const note = (item: unknown): void => {
      if (!item || typeof item !== 'object') return;
      const { handle, app } = item as Record<string, unknown>;
      if (typeof handle === 'number' && typeof app === 'string' && app.length > 0) this.appOf.set(handle, app.toLowerCase());
    };
    if (Array.isArray(record.windows)) record.windows.forEach(note); else note(record);
    if (this.appOf.size > 500) this.appOf.delete(this.appOf.keys().next().value as number);
  }

  async request<T = Record<string, unknown>>(action: string, args: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
    const lane = laneOf(action, args);
    const key = `${lane}:${this.keyOf(args)}`;
    const verdict = this.breakers.check(key);
    if (!verdict.allowed) {
      throw new Failure('target_unresponsive', `The application did not answer ${lane === 'uia' ? 'UI Automation' : 'desktop'} calls and is paused for ${Math.ceil(verdict.retryAfterMs / 1_000)} s`,
        { retryAfterMs: verdict.retryAfterMs, fallback: FALLBACK, dispatched: false });
    }
    try {
      const value = await this.lanes[lane].request<T>(action, args, timeoutMs);
      this.breakers.success(key); // an answer, even an error answer, shows the target responds
      this.learn(value);
      return value;
    } catch (error) {
      if (error instanceof Failure && error.code === 'target_unresponsive') {
        this.breakers.failure(key);
        throw new Failure('target_unresponsive', error.message, { retryAfterMs: this.breakers.snapshot()[key]?.retryAfterMs ?? 10_000, fallback: FALLBACK, cause: error,
          ...(error.dispatched !== undefined ? { dispatched: error.dispatched } : {}) });
      }
      if (error instanceof Failure) this.breakers.release(key); // no evidence about the target: a stop, a budget, a worker that is restarting
      else this.breakers.success(key); // the worker answered with an error of its own
      throw error;
    }
  }

  telemetry(): HostTelemetry {
    const lanes = { uia: this.lanes.uia.telemetry(), io: this.lanes.io.telemetry() };
    const actions: HostTelemetry['actions'] = {};
    for (const lane of [lanes.io, lanes.uia]) for (const [name, stats] of Object.entries(lane.actions)) if ((actions[name]?.count ?? 0) <= stats.count) actions[name] = stats;
    const elevated = this.elevated;
    const errors = [lanes.io.lastError, lanes.uia.lastError].filter((item): item is string => item !== undefined);
    return { running: lanes.io.running || lanes.uia.running, ...(lanes.io.running ? { pid: lanes.io.pid } : lanes.uia.running ? { pid: lanes.uia.pid } : {}),
      ...(elevated !== undefined ? { elevated } : {}), starts: lanes.io.starts + lanes.uia.starts, restarts: lanes.io.restarts + lanes.uia.restarts,
      ...(lanes.io.lastStartupMs !== undefined ? { lastStartupMs: lanes.io.lastStartupMs } : {}), ...(errors[0] ? { lastError: errors[0] } : {}), actions, lanes, breakers: this.breakers.snapshot() };
  }

  stop(permanent = false): void {
    this.lanes.uia.stop(permanent);
    this.lanes.io.stop(permanent);
  }
}

/** The host the daemon uses: two workers behind one interface. */
export function createDesktopHost(spec?: HostSpec, options?: ConstructorParameters<typeof DesktopHost>[1], breaker?: BreakerOptions): RoutedDesktopHost {
  return new RoutedDesktopHost(spec, options, breaker);
}
