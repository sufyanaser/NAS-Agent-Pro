import type { ReactNode } from 'react';
import type { ApiReply } from '../../shared/api';
import { useApp } from '../state/app-state';
import { stripAnsi } from '../state/text';

/** What the daemon answered to a change: its answer verbatim, or its refusal verbatim. */
export function Outcome({ reply, title }: { reply: ApiReply<unknown> | null; title?: string }): ReactNode {
  const { t } = useApp();
  if (!reply) return null;
  if (!reply.ok) return <div className="notice" role="alert"><strong>{t('ws.refused')}</strong> <span className="ltr">{reply.error}</span></div>;
  const value = reply.value as { answer?: unknown } | null;
  const shown = value && typeof value === 'object' && 'answer' in value ? value.answer : reply.value;
  return (
    <div className="stack" role="status">
      <h4>{title ?? t('ws.answer')}</h4>
      <pre className="code ltr">{stripAnsi(JSON.stringify(shown, null, 2) ?? '')}</pre>
    </div>
  );
}


/** Text that came from files, programs or Git: plain text, terminal colours removed, with the notice that nothing in it is acted on. */
export function Untrusted({ text, label }: { text: string; label: string }): ReactNode {
  const { t } = useApp();
  return (
    <>
      <p className="notice" role="note">{t('ws.untrusted')}</p>
      <pre className="code ltr" aria-label={label} tabIndex={0}>{stripAnsi(text)}</pre>
    </>
  );
}
