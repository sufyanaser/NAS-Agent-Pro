import { useEffect, useRef, useState } from 'react';
import type { Lang, MessageKey } from '../i18n';
import type { MascotView } from '../state/mascot-state';

// Spoken status uses the voices Windows already has, through the browser engine's speechSynthesis. Nothing is sent anywhere and no engine is added.
// Voice input and the choice of voice and rate live in src/voice (provider registry); spoken status can use them through the say parameter.

export interface SpeechSupport { available: boolean; voices: number; arabic: boolean }

type Synth = Pick<SpeechSynthesis, 'getVoices' | 'speak' | 'cancel'> & Partial<Pick<SpeechSynthesis, 'addEventListener' | 'removeEventListener'>>;
type UtteranceCtor = new (text: string) => SpeechSynthesisUtterance;

const synthOf = (): Synth | undefined => (typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : undefined);

export function speechSupport(synth: Synth | undefined = synthOf()): SpeechSupport {
  if (!synth) return { available: false, voices: 0, arabic: false };
  const voices = synth.getVoices();
  return { available: voices.length > 0, voices: voices.length, arabic: voices.some((voice) => voice.lang.toLowerCase().startsWith('ar')) };
}

/** The voice for a language: an exact language match first, then the same language family. Never a voice of another language. */
export function pickVoice(voices: SpeechSynthesisVoice[], lang: Lang): SpeechSynthesisVoice | undefined {
  const wanted = lang === 'ar' ? 'ar' : 'en';
  return voices.find((voice) => voice.lang.toLowerCase() === (lang === 'ar' ? 'ar-sa' : 'en-us')) ?? voices.find((voice) => voice.lang.toLowerCase().startsWith(wanted));
}

/** Says the text in the language's voice. Returns false (and says nothing) when no voice of that language is installed. */
export function speak(text: string, lang: Lang, synth: Synth | undefined = synthOf(), Utterance: UtteranceCtor | undefined = typeof SpeechSynthesisUtterance === 'undefined' ? undefined : SpeechSynthesisUtterance): boolean {
  if (!synth || !Utterance || !text.trim()) return false;
  const voice = pickVoice(synth.getVoices(), lang);
  if (!voice) return false;
  const utterance = new Utterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  synth.cancel();
  synth.speak(utterance);
  return true;
}

/** Voices load after the page starts; this follows them so the settings line and the speaker stay accurate. */
export function useSpeechSupport(): SpeechSupport {
  const [support, setSupport] = useState<SpeechSupport>(() => speechSupport());
  useEffect(() => {
    const synth = synthOf();
    if (!synth?.addEventListener) return;
    const refresh = (): void => setSupport(speechSupport(synth));
    synth.addEventListener('voiceschanged', refresh);
    return () => synth.removeEventListener?.('voiceschanged', refresh);
  }, []);
  return support;
}

/** Only these changes are worth interrupting someone for; routine work (idle, queued, running) stays silent. */
export const SPOKEN: ReadonlySet<MessageKey> = new Set<MessageKey>(['hero.success', 'hero.failed', 'hero.halted', 'hero.relayDown', 'hero.offline', 'hero.recovered']);

/** Speaks the character's status when it changes to one of the important ones. Never on first display, never when switched off. */
export function useAnnouncements(view: MascotView, enabled: boolean, lang: Lang, t: (key: MessageKey) => string, say: (text: string, lang: Lang) => unknown = speak): void {
  const previous = useRef<MessageKey | undefined>(undefined);
  useEffect(() => {
    const before = previous.current;
    previous.current = view.heading;
    if (!enabled || before === undefined || before === view.heading || !SPOKEN.has(view.heading)) return;
    say(`${t(view.heading)}. ${t(view.text)}`, lang);
  }, [view.heading, view.text, enabled, lang, t, say]);
}
