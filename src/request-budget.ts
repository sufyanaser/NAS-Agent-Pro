import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * One time budget for the outermost request, so every layer below it can see how long it may still take. The relay forwards a call over one
 * WebSocket and the daemon answers it within `rpcTimeoutMs`; a desktop step started inside that call used to carry its own, longer limit
 * (20 to 60 s), so the outer abort won first, the MCP SDK answered HTTP 499 with an empty body and the work went on unobserved. Layers below
 * now read the remaining budget and give up (or hand back a task id) before the outer limit is reached. Nothing here raises a timeout.
 */
const store = new AsyncLocalStorage<{ deadline: number }>();

/** Runs `work` with `budgetMs` as the budget of everything it awaits. */
export function withBudget<T>(budgetMs: number, work: () => Promise<T>): Promise<T> {
  return store.run({ deadline: Date.now() + Math.max(0, budgetMs) }, work);
}

/** Runs `work` outside any budget: background work (a task started by a call) outlives the call that started it. */
export function withoutBudget<T>(work: () => T): T {
  return store.exit(work);
}

/** The absolute deadline (epoch ms) of the current request, or undefined when it has none. */
export function budgetDeadline(): number | undefined {
  return store.getStore()?.deadline;
}

export function remainingBudgetMs(now = Date.now()): number | undefined {
  const deadline = budgetDeadline();
  return deadline === undefined ? undefined : deadline - now;
}
