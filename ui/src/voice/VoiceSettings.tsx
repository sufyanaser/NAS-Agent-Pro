import { useState, type ReactNode } from 'react';
import { DEFAULT_VOICE, RATE_MAX, RATE_MIN, VOICE_LANGS, type VoiceLang, type VoiceSettings as Settings } from '../../shared/voice';
import type { MessageKey } from '../i18n';
import { useApp } from '../state/app-state';
import { ListeningIndicator, MicIcon, langName, outcomeText } from './PushToTalk';
import { BROWSER_ID } from './browser-provider';
import { useListening } from './useListening';
import { useVoice } from './useVoice';
import './voice.css';

const PROVIDER_LABEL: Record<string, MessageKey> = { [BROWSER_ID]: 'voice.provider.browser', windows: 'voice.provider.windows' };

/** Settings, Voice: a voice per language, the rate, a speech test, a listening test, and what each provider is and where it runs. */
export function VoiceSettings(): ReactNode {
  const { settings: ui, setSettings, bridge, t, num } = useApp();
  const voice = useVoice({ windows: true });
  const listening = useListening(voice);
  const [spoken, setSpoken] = useState<Partial<Record<VoiceLang, string>>>({});
  const current = ui.voice ?? DEFAULT_VOICE;
  const save = (patch: Partial<Settings>): void => setSettings({ ...ui, voice: { ...current, ...patch } });
  const registry = voice.registry;
  const companion = ui.companion;
  // What can be spoken here, from the same registry that speaks: no second way of counting voices.
  const voiceCount = registry ? VOICE_LANGS.reduce((sum, lang) => sum + registry.voices(lang).length, 0) : 0;

  const test = async (lang: VoiceLang): Promise<void> => {
    const choice = registry?.pickVoice(lang, current.voice[lang]);
    const ok = await voice.say(t('voice.testSentence'), lang);
    setSpoken((before) => ({ ...before, [lang]: ok && choice ? t('voice.testSpoken', { voice: choice.voice.name }) : t('voice.testSilent', { language: langName(t, lang) }) }));
  };

  return (
    <section className="card voice-settings" aria-labelledby="set-voice">
      <h2 id="set-voice">{t('voice.title')}</h2>
      <p className="muted">{t('voice.intro')}</p>
      {!registry ? <p className="muted" role="status">{t('voice.checking')}</p> : (
        <div className="stack">
          <label className="switch-row"><input type="checkbox" checked={companion.speak} onChange={(event) => setSettings({ ...ui, companion: { ...companion, speak: event.target.checked } })} />{t('settings.companionSpeak')}</label>
          <p className="muted">{voiceCount > 0 ? t('settings.voiceState', { n: num(voiceCount), arabic: t(registry.summary('ar').speak ? 'common.yes' : 'common.no') }) : t('settings.voiceNone')}</p>
          <h3>{t('voice.output')}</h3>
          {VOICE_LANGS.map((lang) => {
            const voices = registry.voices(lang);
            const id = `voice-${lang}`;
            return (
              <div key={lang} className="stack">
                {voices.length === 0 ? (
                  <>
                    <p className="voice-note">{t('voice.noVoice', { language: langName(t, lang) })}</p>
                    {lang === 'ar' ? <p className="voice-note">{t('voice.addArabicVoice')}</p> : null}
                  </>
                ) : (
                  <div className="row">
                    <label htmlFor={id}>{t('voice.voiceFor', { language: langName(t, lang) })}</label>
                    <select id={id} className="input" value={current.voice[lang] ?? ''} onChange={(event) => save({ voice: { ...current.voice, [lang]: event.target.value || null } })}>
                      <option value="">{t('voice.automatic')}</option>
                      {voices.map((entry) => <option key={entry.id} value={entry.id}>{`${entry.name} (${entry.culture}) · ${t(PROVIDER_LABEL[entry.provider] ?? 'voice.provider.windows')}`}</option>)}
                    </select>
                    <button type="button" className="btn" onClick={() => void test(lang)}>{t('voice.testSpeak', { language: langName(t, lang) })}</button>
                  </div>
                )}
                {spoken[lang] ? <p className="voice-outcome" role="status">{spoken[lang]}</p> : null}
              </div>
            );
          })}
          <div className="row">
            <label htmlFor="voice-rate">{t('voice.rate')}</label>
            <input id="voice-rate" type="range" min={RATE_MIN} max={RATE_MAX} step={0.1} value={current.rate}
              onChange={(event) => save({ rate: Number(event.target.value) })} aria-valuetext={`${num(current.rate)}×`} />
            <output htmlFor="voice-rate" className="ltr">{`${num(current.rate)}×`}</output>
          </div>

          <h3>{t('voice.input')}</h3>
          {VOICE_LANGS.map((lang) => {
            const choice = registry.pickRecognizer(lang);
            return (
              <div key={lang} className="stack">
                {choice ? (
                  <div className="row">
                    <span>{t('voice.recognizer', { language: langName(t, lang), name: choice.recognizer.name, culture: choice.recognizer.culture })}</span>
                    {bridge?.voice ? (
                      <button type="button" className="btn voice-button" aria-pressed={listening.active} data-active={listening.active}
                        onClick={() => (listening.active ? listening.stop() : listening.start(lang))}>
                        <MicIcon /><span>{listening.active ? t('voice.ptt.stop') : t('voice.testListen', { language: langName(t, lang) })}</span>
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <>
                    <p className="voice-note">{t('voice.noRecognizer', { language: langName(t, lang) })}</p>
                    {lang === 'ar' ? <p className="voice-note">{t('voice.addArabicInput')}</p> : null}
                  </>
                )}
              </div>
            );
          })}
          {listening.active ? <ListeningIndicator partial={listening.partial} /> : listening.outcome ? <p className="voice-outcome" role="status">{outcomeText(listening.outcome, t, true)}</p> : null}
          {bridge?.voice && (!registry.summary('ar').speak || !registry.summary('ar').listen) ? (
            <div className="row">
              <button type="button" className="btn" onClick={() => void bridge.voice?.request({ op: 'open-settings', page: 'speech' })}>{t('voice.openWindowsSpeech')}</button>
              <button type="button" className="btn" onClick={() => void bridge.voice?.request({ op: 'open-settings', page: 'language' })}>{t('voice.openWindowsLanguage')}</button>
            </div>
          ) : null}

          <h3>{t('voice.providers')}</h3>
          <ul className="stack">
            {registry.snapshots.map((entry) => (
              <li key={entry.provider.id} className="voice-provider">
                <strong>{t(PROVIDER_LABEL[entry.provider.id] ?? 'voice.provider.windows')}</strong>
                <span className="muted">{t(entry.provider.privacy.onDevice && !entry.provider.privacy.sendsAudio ? 'voice.onDevice' : 'voice.online')}</span>
                {entry.caps.unavailable ? <span className="muted">{t('voice.providerUnavailable', { reason: entry.caps.unavailable })}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
