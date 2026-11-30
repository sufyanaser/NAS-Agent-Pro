/**
 * Small, dependency-free building blocks for fault tolerance: classified failures that tell a caller whether and when to try again,
 * exponential backoff with jitter, per-target circuit breakers, and the effect class of a desktop tool (what a replay could do).
 */

export type FailureCode = 'target_unresponsive' | 'host_unavailable' | 'budget_exhausted' | 'transport_timeout' | 'cancelled' | 'failed';

export interface FailureOptions {
  recoverable?: boolean; retryAfterMs?: number; fallback?: string; cause?: unknown;
  /** false: certainly nothing reached the application, so repeating the call cannot do it twice. true: it was sent and its outcome is unknown. Absent: not known. */
  dispatched?: boolean;
}

/** An error a caller can act on: `recoverable` says a later attempt may succeed, `fallback` names a permitted way to get the same information. */
export class Failure extends Error {
  readonly code: FailureCode;
  readonly recoverable: boolean;
  readonly retryAfterMs?: number;
  readonly fallback?: string;
  readonly dispatched?: boolean;
  constructor(code: FailureCode, message: string, options: FailureOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'Failure';
    this.code = code;
    this.recoverable = options.recoverable ?? (code !== 'cancelled' && code !== 'failed');
    if (options.retryAfterMs !== undefined) this.retryAfterMs = Math.max(0, Math.round(options.retryAfterMs));
    if (options.fallback !== undefined) this.fallback = options.fallback;
    if (options.dispatched !== undefined) this.dispatched = options.dispatched;
  }
}

export interface FailureBody { error: string; code?: FailureCode; recoverable?: boolean; retryAfterMs?: number; fallback?: string; dispatched?: boolean; recovery?: string }

/** What the caller should do next after a recoverable failure; nothing to say about one that cannot be cured by trying again. */
function recoveryOf(failure: Failure): string | undefined {
  if (!failure.recoverable) return undefined;
  const wait = failure.retryAfterMs ? ` after about ${Math.max(1, Math.ceil(failure.retryAfterMs / 1_000))} s` : '';
  const instead = failure.fallback ? ` Meanwhile: ${failure.fallback}` : '';
  if (failure.dispatched === false) return `Nothing reached the application, so it is safe to retry${wait}.${instead}`;
  return `The call may have reached the application. A read-only call can be retried${wait}; for a call that changes something, check the application first `
    + `(desktop_capture or desktop_status) and retry only if the change is not there.${instead}`;
}

/** The JSON a tool reports for an error: the message always, and the classification when the error carries one. */
export function describeFailure(error: unknown): FailureBody {
  if (error instanceof Failure) {
    return { error: error.message, code: error.code, recoverable: error.recoverable,
      ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}), ...(error.fallback ? { fallback: error.fallback } : {}),
      ...(error.dispatched !== undefined ? { dispatched: error.dispatched } : {}), ...(recoveryOf(error) ? { recovery: recoveryOf(error) } : {}) };
  }
  return { error: error instanceof Error ? error.message : String(error) };
}

export interface BackoffOptions { baseMs?: number; capMs?: number; factor?: number; random?: () => number }

/**
 * Delay before attempt number `attempt` (0 for the first retry): exponential up to a cap, then "equal jitter" (half fixed, half random), so a
 * crowd of clients that lost the same relay does not come back at the same instant and the delay never collapses to zero.
 */
export function backoffDelay(attempt: number, options: BackoffOptions = {}): number {
  const { baseMs = 1_000, capMs = 30_000, factor = 2, random = Math.random } = options;
  const ceiling = Math.min(capMs, baseMs * factor ** Math.max(0, attempt));
  return Math.round(ceiling / 2 + random() * (ceiling / 2));
}

export type BreakerState = 'closed' | 'open' | 'half_open';
export interface BreakerOptions { threshold?: number; cooldownMs?: number; maxCooldownMs?: number; now?: () => number }
export type BreakerVerdict = { allowed: true; probe: boolean } | { allowed: false; retryAfterMs: number };

interface Cell { state: BreakerState; failures: number; trips: number; openedAt: number; probing: boolean }

/**
 * One breaker per key (a target application). Each hang counts; after `threshold` consecutive hangs the key opens and calls to it fail at once
 * for the cooldown, which doubles with every failed probe. After the cooldown exactly one call is let through as a probe: success closes the
 * key, another hang opens it for longer. Other keys are never affected.
 */
export class CircuitBreakers {
  private readonly cells = new Map<string, Cell>();
  private readonly threshold: number;
  private readonly cooldownMs: number;
  private readonly maxCooldownMs: number;
  private readonly now: () => number;

  constructor(options: BreakerOptions = {}) {
    this.threshold = options.threshold ?? 1;
    this.cooldownMs = options.cooldownMs ?? 10_000;
    this.maxCooldownMs = options.maxCooldownMs ?? 120_000;
    this.now = options.now ?? Date.now;
  }

  private cell(key: string): Cell {
    let cell = this.cells.get(key);
    if (!cell) { cell = { state: 'closed', failures: 0, trips: 0, openedAt: 0, probing: false }; this.cells.set(key, cell); }
    return cell;
  }

  private cooldownOf(cell: Cell): number {
    return Math.min(this.maxCooldownMs, this.cooldownMs * 2 ** Math.max(0, cell.trips - 1));
  }

  check(key: string): BreakerVerdict {
    const cell = this.cells.get(key);
    if (!cell || cell.state === 'closed') return { allowed: true, probe: false };
    const left = cell.openedAt + this.cooldownOf(cell) - this.now();
    if (cell.state === 'open' && left > 0) return { allowed: false, retryAfterMs: left };
    if (cell.probing) return { allowed: false, retryAfterMs: Math.min(1_000, this.cooldownOf(cell)) };
    cell.state = 'half_open'; cell.probing = true;
    return { allowed: true, probe: true };
  }

  success(key: string): void {
    const cell = this.cells.get(key);
    if (!cell) return;
    this.cells.delete(key);
  }

  /** A hang on `key`. */
  failure(key: string): void {
    const cell = this.cell(key);
    cell.failures += 1;
    if (cell.state === 'half_open' || cell.failures >= this.threshold) {
      cell.state = 'open'; cell.trips += 1; cell.openedAt = this.now(); cell.probing = false;
    }
  }

  /** A probe that ended without telling anything about the target (a stop, a cancellation): the next call may probe again. */
  release(key: string): void {
    const cell = this.cells.get(key);
    if (cell?.probing) { cell.probing = false; cell.state = 'open'; }
  }

  snapshot(): Record<string, { state: BreakerState; failures: number; trips: number; retryAfterMs: number }> {
    const out: Record<string, { state: BreakerState; failures: number; trips: number; retryAfterMs: number }> = {};
    for (const [key, cell] of this.cells) {
      out[key] = { state: cell.state, failures: cell.failures, trips: cell.trips, retryAfterMs: cell.state === 'closed' ? 0 : Math.max(0, cell.openedAt + this.cooldownOf(cell) - this.now()) };
    }
    return out;
  }
}

/** What a second run of an operation could do. Unknown tools count as state-changing: the safe side. */
export type Effect = 'read_only' | 'state_changing' | 'destructive';

const READ_ONLY_TOOLS = new Set(['desktop_apps', 'desktop_status', 'desktop_displays', 'desktop_find', 'desktop_capture', 'computer_windows', 'computer_tree', 'computer_screenshot', 'vision_view']);
const READ_ONLY_STEPS = new Set(['list_windows', 'tree', 'read_text', 'screenshot']);

export function effectOf(tool: string, args: Record<string, unknown> = {}): Effect {
  if (READ_ONLY_TOOLS.has(tool)) return 'read_only';
  if (tool === 'desktop_close_app') return 'destructive';
  if (tool === 'desktop_element') return args.op === 'read' ? 'read_only' : 'state_changing';
  if (tool === 'computer_act') {
    const inner = args.step && typeof args.step === 'object' ? (args.step as Record<string, unknown>).action : undefined;
    const action = typeof inner === 'string' ? inner : typeof args.action === 'string' ? args.action : '';
    if (action === 'close_window') return 'destructive';
    return READ_ONLY_STEPS.has(action) ? 'read_only' : 'state_changing';
  }
  return 'state_changing';
}
