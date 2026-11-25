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
const BRIDGE_STATUSES = new Set(['queued', 'sending', 'completed', 'timeout', 'needs_human', 'failed', 'active', 'archived', 'waiting_pickup', 'delivered']);
export const bridgeStatusName = (t: T, status: string): string => (BRIDGE_STATUSES.has(status) ? t(`bridge.state.${status as 'queued'}`) : status);

/** Platforms are product names, the same in both languages; channels are words. Unknown ones are shown as they are. */
export const platformName = (platform: string): string => (platform === 'chatgpt' ? 'ChatGPT' : platform === 'claude' ? 'Claude' : platform);
const BRIDGE_CHANNELS = new Set(['claude-code', 'connector', 'web']);
export const channelName = (t: T, channel: string): string => (BRIDGE_CHANNELS.has(channel) ? t(`bridge.channel.${channel as 'web'}`) : channel);
/** "Claude · Claude Code session": where a conversation lives, in words. Empty when the daemon reported neither. */
export const platformChannel = (t: T, platform: string | null, channel: string | null): string =>
  [platform ? platformName(platform) : '', channel ? channelName(t, channel) : ''].filter(Boolean).join(' · ');

/** The state of a monitored conversation and the type of a monitoring event, in words. */
const MONITOR_STATE_WORDS = new Set(['idle', 'running', 'waiting', 'waiting_approval', 'completed', 'failed', 'interrupted', 'stalled']);
export const monitorStateName = (t: T, state: string): string => (MONITOR_STATE_WORDS.has(state) ? t(`bridge.monState.${state as 'idle'}`) : state);
const MONITOR_EVENT_WORDS = new Set(['watch', 'message', 'progress', 'state', 'error', 'handoff']);
export const monitorEventName = (t: T, type: string): string => (MONITOR_EVENT_WORDS.has(type) ? t(`bridge.event.${type as 'watch'}`) : type);

/**
 * A name from outside (a conversation title) put inside a sentence of the page's language: wrapped in first-strong isolates, so an
 * English title in an Arabic sentence, or the reverse, keeps its own direction and does not reorder the words around it.
 */
const FSI = String.fromCharCode(0x2068); const PDI = String.fromCharCode(0x2069);
export const isolate = (text: string): string => `${FSI}${text}${PDI}`;

/** A title the registry accepts: control characters become spaces, at most 200 characters; undefined when nothing is left. */
export function registrableTitle(title: string | null): string | undefined {
  if (!title) return undefined;
  const clean = [...title].map((char) => { const code = char.charCodeAt(0); return code < 32 || code === 127 ? ' ' : char; }).join('').trim().slice(0, 200).trim();
  return clean || undefined;
}

/** A file size in words: bytes below 1 KB, then whole kilobytes, then megabytes with one decimal below 10 MB. */
export function fileSize(t: T, num: (value: number) => string, bytes: number): string {
  if (bytes < 1024) return t('bridge.size.bytes', { n: num(bytes) });
  if (bytes < 1024 * 1024) return t('bridge.size.kb', { n: num(Math.round(bytes / 1024)) });
  const megabytes = bytes / (1024 * 1024);
  return t('bridge.size.mb', { n: num(megabytes < 10 ? Math.round(megabytes * 10) / 10 : Math.round(megabytes)) });
}

/** The picture limit is a count of base64 characters; people think of it as the size of the picture (3 bytes per 4 characters). */
export const pictureKilobytes = (chars: number): number => Math.round((chars * 3) / 4 / 1024);
