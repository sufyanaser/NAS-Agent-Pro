import type { MessageKey } from '../i18n';

// Human names for the daemon's identifiers (task kinds, transports, status words). A word the daemon adds later is shown as it is,
// never as a missing translation; the raw identifier stays available where it is useful (the task detail shows it next to the name).

type T = (key: MessageKey, params?: Record<string, string | number>) => string;

export const TASK_KINDS = ['verify_file', 'copy_file', 'agent_task', 'browser_task', 'command_task', 'code_task', 'git_task', 'bridge_task', 'computer_task'] as const;
const KINDS = new Set<string>(TASK_KINDS);
export const kindName = (t: T, kind: string): string => (KINDS.has(kind) ? t(`kind.${kind as (typeof TASK_KINDS)[number]}`) : kind);

const TRANSPORTS = new Set(['stdio', 'http', 'sse', 'streamable-http']);
export const transportName = (t: T, transport: string): string => (TRANSPORTS.has(transport) ? t(`transport.${transport as 'stdio'}`) : transport);

/** "needs_human: sign-in page" (the bridge stopping at a sign-in or verification challenge) reads as a sentence. */
export function humanError(t: T, text: string): string {
  const match = /^needs_human\b:?\s*/.exec(text);
  return match ? `${t('bridge.needsHuman')}${text.length > match[0].length ? `: ${text.slice(match[0].length)}` : ''}` : text;
}

/** A conversation or hand-off status word as a phrase; unknown words as they are. */
const BRIDGE_STATUSES = new Set(['queued', 'sending', 'completed', 'timeout', 'needs_human', 'failed', 'active', 'archived']);
export const bridgeStatusName = (t: T, status: string): string => (BRIDGE_STATUSES.has(status) ? t(`bridge.state.${status as 'queued'}`) : status);

/** The picture limit is a count of base64 characters; people think of it as the size of the picture (3 bytes per 4 characters). */
export const pictureKilobytes = (chars: number): number => Math.round((chars * 3) / 4 / 1024);
