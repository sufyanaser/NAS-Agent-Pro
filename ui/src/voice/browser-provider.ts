import { langOfCulture, type ProviderCapabilities, type SpeakOptions, type VoiceInfo, type VoiceProvider } from '../../shared/voice';

// Speech output through the renderer's speechSynthesis: Chromium speaks with the voices Windows has installed. Only voices that run on
// this PC (localService) are offered, so nothing is sent anywhere. This provider has no speech input: Chromium's recognition sends audio
// to Google's servers and needs API keys Electron does not have, so it is deliberately not used.

type Synth = Pick<SpeechSynthesis, 'getVoices' | 'speak' | 'cancel'>;
type UtteranceCtor = new (text: string) => SpeechSynthesisUtterance;

export const BROWSER_ID = 'browser';

const synthOf = (): Synth | undefined => (typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : undefined);
const utteranceOf = (): UtteranceCtor | undefined => (typeof SpeechSynthesisUtterance === 'undefined' ? undefined : SpeechSynthesisUtterance);

export function browserVoices(synth: Synth | undefined): VoiceInfo[] {
  if (!synth) return [];
  return synth.getVoices().flatMap((voice) => {
    const lang = langOfCulture(voice.lang);
    return lang && voice.localService ? [{ id: `${BROWSER_ID}:${voice.name}`, provider: BROWSER_ID, name: voice.name, culture: voice.lang, lang }] : [];
  });
}

export function browserProvider(synth: () => Synth | undefined = synthOf, Utterance: () => UtteranceCtor | undefined = utteranceOf): VoiceProvider {
  return {
    id: BROWSER_ID,
    privacy: { onDevice: true, sendsAudio: false, storesAudio: false },
    capabilities: async (): Promise<ProviderCapabilities> => {
      const engine = synth();
      return engine ? { voices: browserVoices(engine), recognizers: [] } : { voices: [], recognizers: [], unavailable: 'speechSynthesis is not available.' };
    },
    speak: async (text: string, options: SpeakOptions): Promise<boolean> => {
      const engine = synth(); const Ctor = Utterance();
      if (!engine || !Ctor || !text.trim()) return false;
      const name = options.voiceId?.startsWith(`${BROWSER_ID}:`) ? options.voiceId.slice(BROWSER_ID.length + 1) : undefined;
      const voice = engine.getVoices().find((entry) => entry.name === name && entry.localService);
      if (!voice) return false;
      const utterance = new Ctor(text);
      utterance.voice = voice; utterance.lang = voice.lang; utterance.rate = options.rate;
      engine.cancel();
      engine.speak(utterance);
      return true;
    },
    stopSpeaking: () => synth()?.cancel(),
  };
}
