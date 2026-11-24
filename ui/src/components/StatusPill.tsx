import { useRef, type ReactNode } from 'react';
import { usePulse } from '../motion/transitions';
import { useApp } from '../state/app-state';
import type { Tone } from '../state/mascot-state';

export function pillOf(link: string, halted: boolean | undefined, relay: string): { tone: Tone; text: 'link.online' | 'link.connecting' | 'link.offline' | 'link.unauthorized' | 'link.unconfigured' | 'halt.on' | 'relay.disconnected' } {
  if (link === 'online') {
    if (halted) return { tone: 'warn', text: 'halt.on' };
    if (relay === 'disconnected') return { tone: 'warn', text: 'relay.disconnected' };
    return { tone: 'ok', text: 'link.online' };
  }
  if (link === 'connecting') return { tone: 'idle', text: 'link.connecting' };
  if (link === 'unauthorized') return { tone: 'bad', text: 'link.unauthorized' };
  if (link === 'unconfigured') return { tone: 'idle', text: 'link.unconfigured' };
  return { tone: 'bad', text: 'link.offline' };
}

/** One honest summary of the daemon link; spoken by screen readers when it changes. */
export function StatusPill(): ReactNode {
  const { state, t } = useApp();
  const ring = useRef<HTMLSpanElement>(null);
  const { tone, text } = pillOf(state.link, state.halted, state.relay);
  usePulse(ring, state.lastEventAt);
  return (
    <span className="pill" data-tone={tone} role="status" aria-live="polite">
      <span className="dot" aria-hidden="true"><span className="ring" ref={ring} /></span>
      <span className="pill-label pill-text">{t(text)}</span>
    </span>
  );
}
