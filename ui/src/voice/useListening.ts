import { useCallback, useEffect, useRef, useState } from 'react';
import type { ListenEnd, VoiceLang } from '../../shared/voice';
import type { VoiceApi } from './useVoice';

export type ListenOutcome =
  | { kind: 'command'; text: string; command: string }
  | { kind: 'other'; text: string }
  | { kind: 'end'; reason: ListenEnd; detail?: string };

export interface Listening {
  active: boolean;
  partial: string;
  outcome: ListenOutcome | null;
  start(lang: VoiceLang): void;
  stop(): void;
}

/**
 * One push-to-talk session at a time: start opens the microphone (in the Windows helper) for one command, stop or the end of the
 * utterance closes it. Unmounting the component (closing the panel, leaving Settings) stops it too, so nothing listens in the background.
 */
export function useListening(voice: VoiceApi, onCommand?: (command: string) => void): Listening {
  const [active, setActive] = useState(false);
  const [partial, setPartial] = useState('');
  const [outcome, setOutcome] = useState<ListenOutcome | null>(null);
  const activeRef = useRef(false);
  const heard = useRef(false);
  const commandRef = useRef(onCommand);
  useEffect(() => { commandRef.current = onCommand; }, [onCommand]);

  const { listen, stopListening } = voice;
  const stop = useCallback(() => { if (activeRef.current) stopListening(); }, [stopListening]);

  const start = useCallback((lang: VoiceLang) => {
    if (activeRef.current) return;
    activeRef.current = true; heard.current = false;
    setActive(true); setPartial(''); setOutcome(null);
    void listen(lang, {
      onPartial: (text) => setPartial(text),
      onFinal: (text, command) => {
        heard.current = true;
        setPartial('');
        if (command) { setOutcome({ kind: 'command', text, command }); commandRef.current?.(command); }
        else setOutcome({ kind: 'other', text });
      },
      onEnd: (reason, detail) => {
        activeRef.current = false;
        setActive(false); setPartial('');
        // After a recognised phrase the end itself is not news; otherwise it says why listening stopped.
        if (!(heard.current && reason === 'done')) setOutcome({ kind: 'end', reason, ...(detail ? { detail } : {}) });
      },
    });
  }, [listen]);

  useEffect(() => () => { if (activeRef.current) stopListening(); }, [stopListening]);

  return { active, partial, outcome, start, stop };
}
