import type { ReactNode } from 'react';
import type { VoiceLang } from '../../shared/voice';
import type { MessageKey } from '../i18n';
import { useApp } from '../state/app-state';
import type { ListenOutcome } from './useListening';
import { useListening } from './useListening';
import { useVoice } from './useVoice';
import './voice.css';

type T = (key: MessageKey, params?: Record<string, string | number>) => string;

export const langName = (t: T, lang: VoiceLang): string => t(lang === 'ar' ? 'voice.lang.ar' : 'voice.lang.en');

/** The sentence for how a listening session ended. In the panel a command is "put in the box"; in the Settings test nothing is run. */
export function outcomeText(outcome: ListenOutcome, t: T, test: boolean): string {
  if (outcome.kind === 'command') return test ? t('voice.testHeard', { text: outcome.text, command: outcome.command.trim() }) : t('voice.placed', { command: outcome.command.trim() });
  if (outcome.kind === 'other') return test ? t('voice.testHeardOther', { text: outcome.text }) : t('voice.notUnderstood', { text: outcome.text });
  if (outcome.reason === 'error') return t('voice.end.error', { reason: outcome.detail ?? '' });
  return t(`voice.end.${outcome.reason}` as MessageKey);
}

export function MicIcon(): ReactNode {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0" /><path d="M12 18v3" />
    </svg>
  );
}

/** "Listening" with what is being heard; a live region so screen readers hear it too. */
export function ListeningIndicator({ partial }: { partial: string }): ReactNode {
  const { t } = useApp();
  return (
    <div className="voice-listening" role="status">
      <span className="voice-dot" aria-hidden="true" />
      <span>{t('voice.listening')}{partial ? <> <span className="voice-partial ltr">{t('voice.heardPartial', { text: partial })}</span></> : null}</span>
    </div>
  );
}

/**
 * Push-to-talk in the companion panel. One press listens for one command in the interface language (or English, said plainly, when this
 * PC has no recognizer for it); the recognised command goes into the command box and runs only when the owner presses Run.
 */
export function PushToTalk({ onCommand }: { onCommand: (command: string) => void }): ReactNode {
  const { bridge, lang, t } = useApp();
  const voice = useVoice({ windows: true });
  const listening = useListening(voice, onCommand);
  if (!bridge?.voice || !voice.registry) return null;
  const has = (code: VoiceLang): boolean => voice.registry?.pickRecognizer(code) !== undefined;
  const inputLang: VoiceLang | null = has(lang) ? lang : has('en') ? 'en' : null;
  const missing = inputLang !== lang;
  return (
    <div className="voice-ptt">
      {missing ? (
        <p className="voice-note">
          {t('voice.inputMissing', { language: langName(t, lang) })}{' '}
          <button type="button" className="btn btn-ghost voice-link" onClick={() => bridge.openApp('settings')}>{t('voice.openSettings')}</button>
        </p>
      ) : null}
      {inputLang ? (
        <div className="voice-row">
          <button type="button" className="btn voice-button" aria-pressed={listening.active} data-active={listening.active}
            onClick={() => (listening.active ? listening.stop() : listening.start(inputLang))}>
            <MicIcon />
            <span>{listening.active ? t('voice.ptt.stop') : missing ? t('voice.ptt.startIn', { language: langName(t, inputLang) }) : t('voice.ptt.start')}</span>
          </button>
        </div>
      ) : null}
      {listening.active ? <ListeningIndicator partial={listening.partial} /> : listening.outcome ? <p className="voice-outcome" role="status">{outcomeText(listening.outcome, t, false)}</p> : null}
    </div>
  );
}
