import type { ReactNode } from 'react';
import type { BridgeMessage } from '../../shared/desktop-api';
import { Badge } from '../components/Badge';
import { Empty } from '../components/Empty';
import { ErrorNotice } from '../components/ErrorNotice';
import type { MessageKey } from '../i18n';
import { useApp } from '../state/app-state';
import { bridgeStatusName, platformChannel } from '../state/labels';
import { useRemote } from '../state/remote';

// The parts both sections of the Conversation bridge screen show: a moment the daemon reported, a conversation's name, and the recorded
// messages of one conversation (the one messages view, opened from the registry list and from a message event of the live monitoring).

const DIRECTIONS = new Set(['sent', 'received', 'extracted', 'observed', 'reported']);

/**
 * A moment the daemon reported, in the page's format; a dash when it sent none or something that is not a date. With `today` (a moment
 * of the current day), a time of that same day is shown as the clock time alone, like the Activity screen, and the full date is its title.
 */
export function When({ iso, today = null }: { iso: string | null; today?: number | null }): ReactNode {
  const { t, time, dateTime } = useApp();
  if (!iso || Number.isNaN(Date.parse(iso))) return t('common.dash');
  const sameDay = today !== null && new Date(iso).toDateString() === new Date(today).toDateString();
  return sameDay ? <time dateTime={iso} title={dateTime(iso)}>{time(iso)}</time> : <time dateTime={iso}>{dateTime(iso)}</time>;
}

/** A conversation by its title (plain text from outside, in its own direction) or, when it has none, "Untitled" with the start of its id. */
export function ConversationName({ id, title }: { id: string; title: string | null }): ReactNode {
  const { t } = useApp();
  return title ? <bdi>{title}</bdi> : <>{t('bridge.untitled')} <bdi className="ltr mono">{id.slice(0, 8)}</bdi></>;
}

function MessageItem({ message, current = false }: { message: BridgeMessage; current?: boolean }): ReactNode {
  const { t } = useApp();
  return (
    <li className="stack" aria-current={current ? 'true' : undefined}>
      <div className="message-head">
        <strong className="ltr">{message.role}</strong>
        <span className="muted">{DIRECTIONS.has(message.direction) ? t(`bridge.direction.${message.direction}` as MessageKey) : message.direction}</span>
        {message.at ? <span className="muted"><When iso={message.at} /></span> : null}
        {current ? <Badge tone="active">{t('bridge.events.thisMessage')}</Badge> : null}
      </div>
      {/* Plain text only: React escapes it, and nothing in it is a link or markup. */}
      <pre className="code prose" dir="auto">{message.text}</pre>
    </li>
  );
}

/**
 * One registry conversation and its recorded messages (bridge_messages). `current` is the message a monitoring event points to: it is
 * shown first, on its own, and marked in the list, so the event and its message are seen together without searching a long list.
 */
export function ConversationDetail({ id, current = null }: { id: string; current?: number | null }): ReactNode {
  const { request, t, num } = useApp();
  const detail = useRemote(`bridge-messages:${id}`, () => request({ method: 'bridge.messages', id }), true);
  if (detail.error) return <ErrorNotice error={detail.error} />;
  if (!detail.data) return <p className="page-intro" role="status">{t('common.loading')}</p>;
  const { conversation, messages } = detail.data;
  const picked = current === null ? undefined : messages.find((message) => message.id === current);
  return (
    <div className="stack">
      <div className="detail-head"><h3>{conversation.title ? <bdi>{conversation.title}</bdi> : t('bridge.untitled')}</h3><Badge tone="idle">{platformChannel(t, conversation.platform, conversation.channel)}</Badge></div>
      <dl className="kv">
        <dt>{t('bridge.externalId')}</dt><dd><bdi className="ltr mono">{conversation.externalId}</bdi></dd>
        {conversation.url ? <><dt>{t('bridge.address')}</dt><dd><bdi className="ltr mono">{conversation.url}</bdi></dd></> : null}
        {conversation.project ? <><dt>{t('bridge.project')}</dt><dd>{conversation.project}</dd></> : null}
        {conversation.workspace ? <><dt>{t('bridge.workspace')}</dt><dd><bdi className="ltr mono">{conversation.workspace}</bdi></dd></> : null}
        {conversation.status ? <><dt>{t('bridge.status')}</dt><dd>{bridgeStatusName(t, conversation.status)}</dd></> : null}
        <dt>{t('bridge.created')}</dt><dd><When iso={conversation.createdAt} /></dd>
        <dt>{t('bridge.lastSeen')}</dt><dd>{conversation.lastSeenAt ? <When iso={conversation.lastSeenAt} /> : t('bridge.never')}</dd>
      </dl>
      <p className="notice" role="note">{t('common.untrusted')}</p>
      {picked ? (
        <>
          <h4>{t('bridge.events.thisMessage')}</h4>
          <ul className="plain-list" aria-label={t('bridge.events.thisMessage')}><MessageItem message={picked} /></ul>
        </>
      ) : null}
      <h4>{t('bridge.messages')}</h4>
      {messages.length === 0 ? <Empty compact title={t('bridge.messagesEmpty')} /> : (
        <>
          <p className="muted">{t('bridge.messagesLimit', { n: num(messages.length) })}</p>
          <ol className="plain-list" aria-label={t('bridge.messages')}>
            {messages.map((message) => <MessageItem key={message.id} message={message} current={message.id === current} />)}
          </ol>
        </>
      )}
    </div>
  );
}
