import type { AgentEvent } from '../../shared/contracts';
import type { Lang, MessageKey } from '../i18n';
import { translate } from '../i18n';
import { kindName } from './labels';

export type FeedGroup = 'tasks' | 'system';
export interface Described { group: FeedGroup; tone: 'ok' | 'bad' | 'warn' | 'idle'; text: string; id?: string }

/** Turns one daemon event into a line of text in the chosen language; task kinds are named in words (an unknown kind as the daemon reports it). */
export function describeEvent(lang: Lang, event: AgentEvent): Described {
  const t = (key: MessageKey, params?: Record<string, string | number>): string => translate(lang, key, params);
  switch (event.type) {
    case 'daemon.started': return { group: 'system', tone: 'ok', text: t('event.daemon.started', { pid: event.pid }) };
    case 'daemon.stopping': return { group: 'system', tone: 'warn', text: t('event.daemon.stopping') };
    case 'task.started': return { group: 'tasks', tone: 'idle', id: event.id, text: t('event.task.started', { kind: kindName(t, event.kind), origin: t(event.origin === 'local' ? 'origin.local' : 'origin.remote'), attempt: event.attempt }) };
    case 'task.finished': {
      const tone = event.status === 'succeeded' ? 'ok' : event.status === 'failed' ? 'bad' : 'idle';
      return { group: 'tasks', tone, id: event.id, text: t('event.task.finished', { kind: kindName(t, event.kind), status: t(`status.${event.status}` as MessageKey) }) };
    }
    case 'task.requeued': return { group: 'tasks', tone: 'warn', id: event.id, text: t('event.task.requeued', { kind: kindName(t, event.kind), reason: event.reason }) };
    case 'halt.changed': return { group: 'system', tone: event.halted ? 'warn' : 'ok', text: t(event.halted ? 'event.halt.on' : 'event.halt.off') };
    case 'relay.changed': return { group: 'system', tone: event.connected ? 'ok' : 'warn', text: t(event.connected ? 'event.relay.up' : 'event.relay.down') };
    case 'permissions.changed': {
      const tone = event.source === 'lockdown' || event.lockdown ? 'bad' : event.source === 'approved' ? 'ok' : 'warn';
      const key = event.source === 'lockdown' || event.lockdown ? 'event.permissions.lockdown' : event.source === 'approved' ? 'event.permissions.approved' : 'event.permissions.config';
      return { group: 'system', tone, text: t(key) };
    }
    case 'run.started': return { group: 'tasks', tone: 'idle', id: event.id, text: t('event.run.started', { command: event.command, origin: t(event.origin === 'local' ? 'origin.local' : 'origin.remote') }) };
    case 'run.output': return { group: 'tasks', tone: 'idle', id: event.id, text: t('event.run.output') };
    case 'run.finished': return { group: 'tasks', tone: event.status === 'succeeded' ? 'ok' : event.status === 'cancelled' ? 'idle' : 'bad', id: event.id, text: t('event.run.finished', { status: t(`monitor.status.${event.status}`) }) };
    case 'approval.requested': return { group: 'tasks', tone: 'warn', id: event.id, text: t('event.approval.requested', { action: event.action }) };
  }
}
