// Voice: a provider-independent contract for speech output (TTS) and speech input (STT) in Arabic and English.
// Shared by the Electron main process and the renderer. Every value that crosses a process boundary is re-validated here.
//
// Rules this file encodes:
// - Providers declare their privacy honestly (on this PC or online, whether audio leaves the PC, whether it is stored).
// - Only on-device providers are chosen automatically; nothing here sends audio anywhere.
// - Recognised speech is turned into the text of an existing compact command and put in the command box. It never runs by itself.

export const VOICE_LANGS = ['ar', 'en'] as const;
export type VoiceLang = (typeof VOICE_LANGS)[number];

export interface VoicePrivacy {
  /** Audio is processed on this PC only. */
  onDevice: boolean;
  /** Audio or text leaves the PC. No provider in this package does this. */
  sendsAudio: boolean;
  /** Audio is written somewhere. No provider in this package does this. */
  storesAudio: boolean;
}

export interface VoiceInfo {
  /** Stable id: "<provider>:<voice name>". */
  id: string;
  provider: string;
  name: string;
  /** BCP 47 tag as the engine reports it, for example en-US or ar-SA. */
  culture: string;
  lang: VoiceLang;
}

export interface RecognizerInfo { provider: string; name: string; culture: string; lang: VoiceLang }

export interface ProviderCapabilities {
  /** Languages this provider can speak, with the voices it has for them. */
  voices: VoiceInfo[];
  /** Languages this provider can recognise. */
  recognizers: RecognizerInfo[];
  /** Why the provider cannot work at all, if it cannot. */
  unavailable?: string;
}

export type ListenEnd = 'done' | 'silence' | 'unrecognized' | 'stopped' | 'timeout' | 'busy' | 'unavailable' | 'no-microphone' | 'error';

export interface ListenHandlers {
  onPartial(text: string): void;
  /** text is what the engine heard; command is the compact command it maps to, or null. */
  onFinal(text: string, command: string | null, confidence: number): void;
  onEnd(reason: ListenEnd, detail?: string): void;
}

export interface SpeakOptions { lang: VoiceLang; voiceId?: string | null; rate: number }

/**
 * One speech provider. A provider may offer output, input or both; the registry asks each one what it can do per language and
 * chooses. Implementations: the renderer's speechSynthesis (Windows voices through Chromium), and the Windows speech helper in the
 * main process (System.Speech, on-device).
 */
export interface VoiceProvider {
  readonly id: string;
  readonly privacy: VoicePrivacy;
  /** Re-reads what is installed. */
  capabilities(): Promise<ProviderCapabilities>;
  speak?(text: string, options: SpeakOptions): Promise<boolean>;
  stopSpeaking?(): void;
  startListening?(lang: VoiceLang, handlers: ListenHandlers): Promise<void>;
  stopListening?(): void;
}

export const langOfCulture = (culture: string): VoiceLang | null => {
  const prefix = culture.toLowerCase().split(/[-_]/)[0];
  return prefix === 'ar' ? 'ar' : prefix === 'en' ? 'en' : null;
};

// ---------------------------------------------------------------------------------------------------------------------------------
// Settings (kept in the UI's own settings file, nothing else)

export const RATE_MIN = 0.5;
export const RATE_MAX = 2;
export interface VoiceSettings { voice: Record<VoiceLang, string | null>; rate: number }
export const DEFAULT_VOICE: VoiceSettings = { voice: { ar: null, en: null }, rate: 1 };

const hasControl = (text: string): boolean => [...text].some((char) => char.charCodeAt(0) < 32);
const voiceId = (value: unknown): string | null => (typeof value === 'string' && value.length <= 210 && /^[a-z]+:.+$/.test(value) && !hasControl(value) ? value : null);

export function parseVoiceSettings(value: unknown): VoiceSettings {
  const raw = value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const voices = raw.voice !== null && typeof raw.voice === 'object' ? (raw.voice as Record<string, unknown>) : {};
  const rate = typeof raw.rate === 'number' && Number.isFinite(raw.rate) ? Math.round(Math.min(RATE_MAX, Math.max(RATE_MIN, raw.rate)) * 10) / 10 : DEFAULT_VOICE.rate;
  return { voice: { ar: voiceId(voices.ar), en: voiceId(voices.en) }, rate };
}

/** SAPI rates run from -10 (about a third of normal speed) to 10 (about three times). */
export const sapiRate = (rate: number): number => Math.max(-10, Math.min(10, Math.round((10 * Math.log(rate)) / Math.log(3))));

// ---------------------------------------------------------------------------------------------------------------------------------
// Spoken commands: what a recogniser may hear, and the compact command each phrase becomes. Only commands the companion already
// understands (src/companion/commands.ts). /cancel needs a task id, which nobody can say reliably, so the phrase only starts it.

const SCREENS_EN: Record<string, string> = {
  overview: 'overview', workspace: 'workspace', tasks: 'tasks', 'm c p': 'mcp', 'm c p servers': 'mcp', servers: 'mcp', bridge: 'bridge',
  computer: 'computer', 'computer control': 'computer', skills: 'skills', memory: 'memory', activity: 'activity', settings: 'settings',
};
const SCREENS_AR: Record<string, string> = {
  'النظرة العامة': 'overview', 'مساحة العمل': 'workspace', 'المهام': 'tasks', 'الخوادم': 'mcp', 'الجسر': 'bridge', 'التحكم بالحاسوب': 'computer',
  'المهارات': 'skills', 'الذاكرة': 'memory', 'النشاط': 'activity', 'الإعدادات': 'settings',
};

function table(lang: VoiceLang): Record<string, string> {
  if (lang === 'en') {
    const entries: Record<string, string> = {
      status: '/status', 'show status': '/status', tasks: '/tasks', 'show tasks': '/tasks', 'all tasks': '/tasks all', 'tasks all': '/tasks all',
      help: '/help', halt: '/halt', resume: '/resume', cancel: '/cancel ', 'cancel task': '/cancel ', 'open app': '/open', 'open the app': '/open',
    };
    for (const [spoken, id] of Object.entries(SCREENS_EN)) { entries[`open ${spoken}`] = `/open ${id}`; entries[`show ${spoken}`] = `/open ${id}`; }
    entries['show tasks'] = '/tasks';
    return entries;
  }
  const entries: Record<string, string> = {
    'الحالة': '/status', 'ما الحالة': '/status', 'المهام': '/tasks', 'كل المهام': '/tasks all', 'مساعدة': '/help', 'أوقف': '/halt', 'إيقاف': '/halt',
    'استئناف': '/resume', 'تابع': '/resume', 'ألغ مهمة': '/cancel ', 'افتح التطبيق': '/open',
  };
  for (const [spoken, id] of Object.entries(SCREENS_AR)) entries[`افتح ${spoken}`] = `/open ${id}`;
  return entries;
}

/** The phrases a command grammar is built from, for one language. */
export const phrasesFor = (lang: VoiceLang): string[] => Object.keys(table(lang));

const normalise = (text: string): string => text.toLowerCase().replace(/[.,!?؟،]/g, ' ').replace(/\s+/g, ' ').trim();

/** The compact command for what was heard, or null when it is not one of the phrases. */
export function commandFor(lang: VoiceLang, heard: string): string | null {
  return table(lang)[normalise(heard)] ?? null;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// IPC between the renderer and the main process (the Windows speech helper lives in the main process).

export const VOICE_IPC = { request: 'nas:voice', event: 'nas:voice-event' } as const;

export type WindowsSettingsPage = 'speech' | 'language';
export type VoiceRequest =
  | { op: 'status' }
  | { op: 'speak'; text: string; voice: string; rate: number }
  | { op: 'stop-speaking' }
  | { op: 'listen'; lang: VoiceLang }
  | { op: 'stop-listening' }
  | { op: 'open-settings'; page: WindowsSettingsPage };

export const MAX_SPEAK_CHARS = 500;
const isLang = (value: unknown): value is VoiceLang => (VOICE_LANGS as readonly unknown[]).includes(value);

/** Accepts exactly the six requests above, with bounded values; anything else is null and is refused without touching the helper. */
export function parseVoiceRequest(value: unknown): VoiceRequest | null {
  if (value === null || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  switch (raw.op) {
    case 'status': case 'stop-speaking': case 'stop-listening': return { op: raw.op };
    case 'speak':
      if (typeof raw.text !== 'string' || raw.text.trim() === '' || raw.text.length > MAX_SPEAK_CHARS) return null;
      if (typeof raw.voice !== 'string' || raw.voice.length === 0 || raw.voice.length > 200 || hasControl(raw.voice)) return null;
      if (typeof raw.rate !== 'number' || !Number.isFinite(raw.rate) || raw.rate < RATE_MIN || raw.rate > RATE_MAX) return null;
      return { op: 'speak', text: raw.text, voice: raw.voice, rate: raw.rate };
    case 'listen': return isLang(raw.lang) ? { op: 'listen', lang: raw.lang } : null;
    case 'open-settings': return raw.page === 'speech' || raw.page === 'language' ? { op: 'open-settings', page: raw.page } : null;
    default: return null;
  }
}

/** What the main process reports about Windows speech. */
export interface WindowsVoiceStatus {
  available: boolean;
  /** Why not, when not available. */
  detail?: string;
  voices: { name: string; culture: string }[];
  recognizers: { name: string; culture: string }[];
}

export type VoiceEvent =
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string; command: string | null; confidence: number }
  | { type: 'end'; reason: ListenEnd; detail?: string }
  | { type: 'speak-end' };

const LISTEN_ENDS: readonly ListenEnd[] = ['done', 'silence', 'unrecognized', 'stopped', 'timeout', 'busy', 'unavailable', 'no-microphone', 'error'];
const shortText = (value: unknown): value is string => typeof value === 'string' && value.length <= 500;

export function parseVoiceEvent(value: unknown): VoiceEvent | null {
  if (value === null || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  switch (raw.type) {
    case 'partial': return shortText(raw.text) ? { type: 'partial', text: raw.text } : null;
    case 'final':
      return shortText(raw.text) && (raw.command === null || shortText(raw.command)) && typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)
        ? { type: 'final', text: raw.text, command: raw.command as string | null, confidence: raw.confidence } : null;
    case 'end':
      return (LISTEN_ENDS as readonly unknown[]).includes(raw.reason)
        ? { type: 'end', reason: raw.reason as ListenEnd, ...(shortText(raw.detail) && raw.detail ? { detail: raw.detail } : {}) } : null;
    case 'speak-end': return { type: 'speak-end' };
    default: return null;
  }
}

export type VoiceReply<T> = { ok: true; value: T } | { ok: false; error: string };

/** Exposed by the preload as window.nas.voice. */
export interface VoiceBridge {
  request(request: VoiceRequest): Promise<VoiceReply<unknown>>;
  onEvent(listener: (event: VoiceEvent) => void): () => void;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Microphone permission in the renderer.

export interface MicContext {
  permission: string;
  /** Electron's details.mediaTypes for a media request. */
  mediaTypes: readonly string[] | undefined;
  /** Whether the asking page is one of the app's own two windows. */
  ownWindow: boolean;
  /** Whether that same window started the listening session that is running now. */
  ownsActiveSession: boolean;
  /** Whether the active provider captures audio in the renderer. The Windows helper captures in its own process, so this is false. */
  rendererCapture: boolean;
}

/**
 * The only case in which a renderer may get the microphone: audio only (never the camera), from the app's own window, while that window's
 * push-to-talk session is running, and only for a provider that records in the renderer. Every other permission stays refused.
 */
export function micPermitted(context: MicContext): boolean {
  if (context.permission !== 'media') return false;
  const types = context.mediaTypes ?? [];
  if (types.length === 0 || types.some((type) => type !== 'audio')) return false;
  return context.ownWindow && context.ownsActiveSession && context.rendererCapture;
}
