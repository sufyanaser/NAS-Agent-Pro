import {
  langOfCulture, type ListenEnd, type ListenHandlers, type ProviderCapabilities, type SpeakOptions, type VoiceBridge, type VoiceInfo, type VoiceLang,
  type VoiceProvider, type WindowsVoiceStatus,
} from '../../shared/voice';

// Windows speech in the main process (electron/voice-helper.ps1, System.Speech): SAPI desktop voices for output and the on-device SAPI
// recognizer for push-to-talk input. Audio is captured by that helper process, never by this page, and is not kept or sent.

export const WINDOWS_ID = 'windows';

const KNOWN_ENDS: readonly ListenEnd[] = ['busy', 'unavailable', 'no-microphone'];

export function windowsCapabilities(status: WindowsVoiceStatus): ProviderCapabilities {
  if (!status.available) return { voices: [], recognizers: [], unavailable: status.detail ?? 'Windows speech is not available.' };
  const voices: VoiceInfo[] = status.voices.flatMap((voice) => {
    const lang = langOfCulture(voice.culture);
    return lang ? [{ id: `${WINDOWS_ID}:${voice.name}`, provider: WINDOWS_ID, name: voice.name, culture: voice.culture, lang }] : [];
  });
  const recognizers = status.recognizers.flatMap((entry) => {
    const lang = langOfCulture(entry.culture);
    return lang ? [{ provider: WINDOWS_ID, name: entry.name, culture: entry.culture, lang }] : [];
  });
  return { voices, recognizers };
}

const isStatus = (value: unknown): value is WindowsVoiceStatus =>
  value !== null && typeof value === 'object' && typeof (value as WindowsVoiceStatus).available === 'boolean'
  && Array.isArray((value as WindowsVoiceStatus).voices) && Array.isArray((value as WindowsVoiceStatus).recognizers);

export function windowsProvider(bridge: VoiceBridge): VoiceProvider {
  let off: (() => void) | undefined;
  const release = (): void => { off?.(); off = undefined; };
  return {
    id: WINDOWS_ID,
    privacy: { onDevice: true, sendsAudio: false, storesAudio: false },
    capabilities: async () => {
      const reply = await bridge.request({ op: 'status' });
      if (!reply.ok) return { voices: [], recognizers: [], unavailable: reply.error };
      return isStatus(reply.value) ? windowsCapabilities(reply.value) : { voices: [], recognizers: [], unavailable: 'Unexpected answer from the main process.' };
    },
    speak: async (text: string, options: SpeakOptions) => {
      if (!options.voiceId?.startsWith(`${WINDOWS_ID}:`)) return false;
      const reply = await bridge.request({ op: 'speak', text, voice: options.voiceId.slice(WINDOWS_ID.length + 1), rate: options.rate });
      return reply.ok;
    },
    stopSpeaking: () => { void bridge.request({ op: 'stop-speaking' }); },
    startListening: async (lang: VoiceLang, handlers: ListenHandlers) => {
      release();
      off = bridge.onEvent((event) => {
        if (event.type === 'partial') handlers.onPartial(event.text);
        else if (event.type === 'final') handlers.onFinal(event.text, event.command, event.confidence);
        else if (event.type === 'end') { release(); handlers.onEnd(event.reason, event.detail); }
      });
      const reply = await bridge.request({ op: 'listen', lang });
      if (!reply.ok) {
        release();
        const known = KNOWN_ENDS.find((reason) => reason === reply.error);
        handlers.onEnd(known ?? 'error', known ? undefined : reply.error);
      }
    },
    stopListening: () => { void bridge.request({ op: 'stop-listening' }); },
  };
}
