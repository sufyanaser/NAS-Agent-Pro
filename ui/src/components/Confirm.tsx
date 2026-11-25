import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { useApp } from '../state/app-state';

export interface ConfirmProps {
  /** The accessible name of the question box. */
  label: string;
  /** The question, in full: what happens, and what cannot be undone. */
  text: ReactNode;
  /** The answer that does it. Omit only when `actions` replaces the buttons. */
  yes?: string;
  /** The safe answer (it keeps things as they are). Defaults to "Keep as it is". */
  no?: string;
  onYes?: () => void;
  /** The safe answer, also taken on Escape. */
  onNo: () => void;
  busy?: boolean;
  /** The "yes" button is drawn as dangerous (default) or as a plain button. */
  danger?: boolean;
  /** Anything the question needs between the text and the buttons (an optional reason, a list of files). */
  children?: ReactNode;
  /** Buttons that replace yes and no (for questions with three answers). Mark the safe one with data-safe so it gets the focus. */
  actions?: ReactNode;
  /** Where the focus goes when the question closes, when the control that opened it is no longer there. */
  restoreFocus?: RefObject<HTMLElement | null>;
}

/**
 * The one confirmation of the window, shown in place next to what it is about. The focus moves into it, onto the safe answer; Escape
 * takes the safe answer; when it closes the focus returns to the control that opened it. Nothing changes until the owner says yes.
 */
export function Confirm({ label, text, yes, no, onYes, onNo, busy = false, danger = true, children, actions, restoreFocus }: ConfirmProps): ReactNode {
  const { t } = useApp();
  const box = useRef<HTMLDivElement>(null);
  const textId = useId();

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element = box.current;
    (element?.querySelector<HTMLElement>('[data-safe]') ?? element?.querySelector<HTMLElement>('button'))?.focus();
    return () => {
      // Only when the focus was inside the question (it is gone with it); a focus the owner moved elsewhere stays where it is.
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      // The current value on purpose: the control that opened the question is often drawn again only as it closes.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      const target = restoreFocus?.current ?? (opener?.isConnected ? opener : null);
      target?.focus();
    };
    // Focus is moved in once, when the question opens.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || busy) return;
    event.stopPropagation();
    onNo();
  };

  return (
    <div className="confirm" role="alertdialog" aria-label={label} aria-describedby={textId} ref={box} onKeyDown={onKey}>
      <p id={textId}>{text}</p>
      {children}
      <div className="row">
        {actions ?? (
          <>
            <button type="button" className={danger ? 'btn btn-danger' : 'btn btn-primary'} onClick={onYes} disabled={busy}>{yes}</button>
            <button type="button" className="btn" data-safe onClick={onNo} disabled={busy}>{no ?? t('common.keep')}</button>
          </>
        )}
      </div>
    </div>
  );
}

/** A button that asks first. After the question closes the focus is back on the button. */
export function ConfirmButton({ label, question, yes, onConfirm, busy, danger = true, className }: {
  label: string; question: string; yes: string; onConfirm: () => void; busy?: boolean; danger?: boolean; className?: string;
}): ReactNode {
  const [asking, setAsking] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (asking) {
    return <Confirm label={label} text={question} yes={yes} danger={danger} busy={busy} restoreFocus={trigger} onNo={() => setAsking(false)} onYes={() => { setAsking(false); onConfirm(); }} />;
  }
  return <button type="button" ref={trigger} className={className ?? (danger ? 'btn btn-danger' : 'btn')} disabled={busy} onClick={() => setAsking(true)}>{label}</button>;
}
