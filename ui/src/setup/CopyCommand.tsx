import { useRef, useState, type ReactNode } from 'react';
import { useApp } from '../state/app-state';

/** Puts text on the clipboard: the async clipboard first, then a selected text field and the copy command. False if neither worked. */
export async function copyText(text: string, field?: HTMLElement | null): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* the window refuses clipboard permission requests; fall back below */ }
  if (!field) return false;
  const range = document.createRange();
  range.selectNodeContents(field);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  try { return document.execCommand('copy'); } catch { return false; }
}

/** A command for the owner to run themselves. The window never runs it; it can only be read, selected and copied. */
export function CopyCommand({ command, label }: { command: string; label: string }): ReactNode {
  const { t } = useApp();
  const code = useRef<HTMLElement>(null);
  const [state, setState] = useState<'idle' | 'copied' | 'manual'>('idle');
  return (
    <div className="command-row">
      <code ref={code} className="command-text ltr mono" aria-label={label}>{command}</code>
      <button type="button" className="btn" aria-label={`${t('wizard.copy')}: ${label}`}
        onClick={() => { void copyText(command, code.current).then((ok) => setState(ok ? 'copied' : 'manual')); }}>{t('wizard.copy')}</button>
      <span className="muted" role="status">{state === 'copied' ? t('wizard.copied') : state === 'manual' ? t('wizard.copyManual') : ''}</span>
    </div>
  );
}
