import { EventEmitter } from 'node:events';
import type { JobKind, JobOrigin, JobStatus } from './types.js';

/** Everything a desktop UI, a character animation or a monitor needs to follow the daemon. Version the union, never repurpose a member. */
export type AgentEvent =
  | { type: 'daemon.started'; at: string; pid: number }
  | { type: 'daemon.stopping'; at: string }
  | { type: 'task.started'; at: string; id: string; kind: JobKind; origin: JobOrigin; attempt: number }
  | { type: 'task.finished'; at: string; id: string; kind: JobKind; status: JobStatus }
  | { type: 'task.requeued'; at: string; id: string; kind: JobKind; status: JobStatus; reason: string }
  | { type: 'halt.changed'; at: string; halted: boolean }
  | { type: 'relay.changed'; at: string; connected: boolean };

export const AGENT_EVENT_VERSION = 1;

export class AgentEvents {
  private readonly emitter = new EventEmitter();
  emit(event: AgentEvent): void { this.emitter.emit('event', event); }
  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.emitter.on('event', listener);
    return () => { this.emitter.off('event', listener); };
  }
}
