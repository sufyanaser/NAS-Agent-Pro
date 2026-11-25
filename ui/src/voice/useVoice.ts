import { useCallback, useEffect, useMemo, useState } from 'react';
import { DEFAULT_VOICE, type ListenHandlers, type VoiceLang, type VoiceProvider, type VoiceSettings } from '../../shared/voice';
import { useApp } from '../state/app-state';
import { browserProvider } from './browser-provider';
import { VoiceRegistry, type ProviderSnapshot } from './registry';
import { WINDOWS_ID, windowsProvider } from './windows-provider';

export interface VoiceApi {
  /** null while the providers are being asked what they have. */
  registry: VoiceRegistry | null;
  settings: VoiceSettings;
  refresh(): void;
  /** Speaks in the language's chosen (or best) voice at the chosen rate. False, and silence, when there is no voice of that language. */
  say(text: string, lang: VoiceLang): Promise<boolean>;
  listen(lang: VoiceLang, handlers: ListenHandlers): Promise<boolean>;
  stopListening(): void;
}

/**
 * The voice providers of this window. The Windows helper is asked only when `windows` is true (the push-to-talk panel, Settings, or a
 * Windows voice chosen for spoken status), so opening the app does not start a speech process by itself.
 */
export function useVoice(options: { windows: boolean }): VoiceApi {
  const { bridge, settings: ui } = useApp();
  const settings = ui.voice ?? DEFAULT_VOICE;
  const voiceBridge = options.windows ? bridge?.voice : undefined;
  const providers = useMemo<VoiceProvider[]>(() => [browserProvider(), ...(voiceBridge ? [windowsProvider(voiceBridge)] : [])], [voiceBridge]);
  const [snapshots, setSnapshots] = useState<ProviderSnapshot[] | null>(null);
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    let live = true;
    void Promise.all(providers.map(async (provider): Promise<ProviderSnapshot> => {
      try { return { provider, caps: await provider.capabilities() }; }
      catch (error) { return { provider, caps: { voices: [], recognizers: [], unavailable: error instanceof Error ? error.message : String(error) } }; }
    })).then((next) => { if (live) setSnapshots(next); });
    return () => { live = false; };
  }, [providers, generation]);

  // Chromium loads its voice list after the page starts.
  useEffect(() => {
    const synth = typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : undefined;
    if (!synth?.addEventListener) return;
    const again = (): void => setGeneration((value) => value + 1);
    synth.addEventListener('voiceschanged', again);
    return () => synth.removeEventListener?.('voiceschanged', again);
  }, []);

  const registry = useMemo(() => (snapshots ? new VoiceRegistry(snapshots) : null), [snapshots]);
  const refresh = useCallback(() => setGeneration((value) => value + 1), []);

  const say = useCallback(async (text: string, lang: VoiceLang): Promise<boolean> => {
    const choice = registry?.pickVoice(lang, settings.voice[lang]);
    if (!choice?.provider.speak) return false;
    return choice.provider.speak(text, { lang, voiceId: choice.voice.id, rate: settings.rate });
  }, [registry, settings]);

  const listen = useCallback(async (lang: VoiceLang, handlers: ListenHandlers): Promise<boolean> => {
    const choice = registry?.pickRecognizer(lang);
    if (!choice?.provider.startListening) { handlers.onEnd('unavailable'); return false; }
    await choice.provider.startListening(lang, handlers);
    return true;
  }, [registry]);

  const stopListening = useCallback(() => { for (const provider of providers) provider.stopListening?.(); }, [providers]);

  return { registry, settings, refresh, say, listen, stopListening };
}

/** Whether spoken status needs the Windows helper: only when the owner picked one of its voices. */
export const needsWindowsVoice = (settings: VoiceSettings | undefined): boolean =>
  Object.values(settings?.voice ?? {}).some((id) => typeof id === 'string' && id.startsWith(`${WINDOWS_ID}:`));
