import { useMemo, useState, type ReactNode } from 'react';
import type { BridgePlatform, BridgeStatus, Conversation } from '../../shared/desktop-api';
import type { JobStatus } from '../../shared/contracts';
import { Badge, TASK_TONE } from '../components/Badge';
import { Segmented } from '../components/Segmented';
import type { MessageKey } from '../i18n';
import { useApp } from '../state/app-state';
import { useDebounced, useRemote } from '../state/remote';
import { stripAnsi } from '../state/text';

type PlatformFilter = 'all' | BridgePlatform;
const DIRECTIONS = new Set(['sent', 'received', 'extracted']);

function Channels({ status }: { status: BridgeStatus }): ReactNode {
  const { t, num } = useApp();
  const onOff = (value: boolean): ReactNode => <Badge tone={value ? 'ok' : 'idle'}>{t(value ? 'bridge.on' : 'bridge.off')}</Badge>;
  return (
    <section className="card" aria-labelledby="channels-title">
      <h2 id="channels-title">{t('bridge.channels')}</h2>
      <div className="table-wrap">
        <table className="table">
          <caption className="visually-hidden">{t('bridge.channels')}</caption>
          <thead><tr><th scope="col">{t('bridge.colChannel')}</th><th scope="col">{t('bridge.colEnabled')}</th><th scope="col">{t('bridge.colReady')}</th><th scope="col">{t('bridge.colNote')}</th></tr></thead>
          <tbody>
            <tr>
              <th scope="row">{t('bridge.claudeCode')}</th><td>{onOff(status.claudeCode.enabled)}</td>
              <td>{t(status.claudeCode.installed ? 'bridge.installed' : 'bridge.notInstalled')}</td><td className="ltr muted" lang="en">{status.claudeCode.mode}</td>
            </tr>
            {status.web.map((channel) => (
              <tr key={channel.platform}>
                <th scope="row">{t(channel.platform === 'chatgpt' ? 'bridge.webChatgpt' : 'bridge.webClaude')}</th><td>{onOff(channel.enabled)}</td>
                <td>{t(channel.profileExists ? 'bridge.profile' : 'bridge.noProfile')}</td><td className="ltr muted" lang="en">{channel.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="kv stack-top">
        <dt>{t('bridge.headless')}</dt><dd>{t(status.headless ? 'bridge.headlessYes' : 'bridge.headlessNo')}</dd>
        {status.limits.messageCharacters !== null ? <><dt>{t('bridge.limitMessage')}</dt><dd>{t('bridge.chars', { n: num(status.limits.messageCharacters) })}</dd></> : null}
        {status.limits.minActionDelayMs !== null ? <><dt>{t('bridge.limitDelay')}</dt><dd>{t('bridge.ms', { n: num(status.limits.minActionDelayMs) })}</dd></> : null}
        {status.limits.responseTimeoutMs !== null ? <><dt>{t('bridge.limitTimeout')}</dt><dd>{t('bridge.ms', { n: num(status.limits.responseTimeoutMs) })}</dd></> : null}
      </dl>
    </section>
  );
}

function ConversationDetail({ id }: { id: string }): ReactNode {
  const { request, t, num, dateTime } = useApp();
  const detail = useRemote(`bridge-messages:${id}`, () => request({ method: 'bridge.messages', id }), true);
  if (detail.error) return <p className="notice" role="alert">{t('common.error')} {detail.error}</p>;
  if (!detail.data) return <p className="page-intro" role="status">{t('common.loading')}</p>;
  const { conversation, messages } = detail.data;
  return (
    <div className="stack">
      <div className="detail-head"><h3>{conversation.title ?? t('bridge.untitled')}</h3><Badge tone="idle"><span className="ltr">{conversation.platform} · {conversation.channel}</span></Badge></div>
      <dl className="kv">
        <dt>{t('bridge.externalId')}</dt><dd className="ltr mono">{conversation.externalId}</dd>
        {conversation.url ? <><dt>{t('bridge.address')}</dt><dd className="ltr mono">{conversation.url}</dd></> : null}
        {conversation.project ? <><dt>{t('bridge.project')}</dt><dd>{conversation.project}</dd></> : null}
        {conversation.workspace ? <><dt>{t('bridge.workspace')}</dt><dd className="ltr mono">{conversation.workspace}</dd></> : null}
        {conversation.status ? <><dt>{t('bridge.status')}</dt><dd className="ltr">{conversation.status}</dd></> : null}
        <dt>{t('bridge.created')}</dt><dd><time dateTime={conversation.createdAt}>{dateTime(conversation.createdAt)}</time></dd>
        <dt>{t('bridge.lastSeen')}</dt><dd>{conversation.lastSeenAt ? <time dateTime={conversation.lastSeenAt}>{dateTime(conversation.lastSeenAt)}</time> : t('bridge.never')}</dd>
      </dl>
      <h4>{t('bridge.messages')}</h4>
      <p className="notice" role="note">{t('common.untrusted')}</p>
      {messages.length === 0 ? <p className="page-intro">{t('bridge.messagesEmpty')}</p> : (
        <>
          <p className="muted">{t('bridge.messagesLimit', { n: num(messages.length) })}</p>
          <ol className="plain-list" aria-label={t('bridge.messages')}>
            {messages.map((message) => (
              <li key={message.id} className="stack">
                <div className="message-head">
                  <strong className="ltr">{message.role}</strong>
                  <span className="muted">{DIRECTIONS.has(message.direction) ? t(`bridge.direction.${message.direction}` as MessageKey) : message.direction}</span>
                  {message.at ? <span className="muted"><time dateTime={message.at}>{dateTime(message.at)}</time></span> : null}
                </div>
                {/* Plain text only: React escapes it, and nothing in it is a link or markup. */}
                <pre className="code prose" dir="auto">{message.text}</pre>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

function Conversations(): ReactNode {
  const { request, t, num, dateTime } = useApp();
  const [text, setText] = useState('');
  const query = useDebounced(text.trim().slice(0, 200), 300);
  const [platform, setPlatform] = useState<PlatformFilter>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const list = useRemote(`bridge-conversations:${platform}:${query}`, () => request({ method: 'bridge.conversations', ...(query ? { query } : {}), ...(platform !== 'all' ? { platform } : {}) }), true, true);
  const rows: Conversation[] = list.data ?? [];
  return (
    <div className="split">
      <section className="card" aria-labelledby="conversations-title">
        <div className="detail-head"><h2 id="conversations-title" className="grow">{t('bridge.conversations')}</h2><button type="button" className="btn" onClick={list.reload} disabled={list.loading}>{t('common.refresh')}</button></div>
        <div className="toolbar">
          <Segmented<PlatformFilter> legend={t('bridge.platformFilter')} value={platform} onChange={setPlatform}
            options={[{ value: 'all', label: t('bridge.all') }, { value: 'chatgpt', label: 'ChatGPT' }, { value: 'claude', label: 'Claude' }]} />
          <label className="visually-hidden" htmlFor="bridge-search">{t('bridge.search')}</label>
          <input id="bridge-search" className="input" type="search" value={text} maxLength={200} placeholder={t('bridge.searchPlaceholder')} onChange={(event) => setText(event.target.value)} />
        </div>
        {list.error ? <p className="notice" role="alert">{t('common.error')} {list.error}</p> : null}
        {list.data === undefined && !list.error ? <p className="page-intro" role="status">{t('common.loading')}</p> : null}
        {list.data !== undefined && rows.length === 0 ? <p className="page-intro">{t(query || platform !== 'all' ? 'bridge.noMatch' : 'bridge.empty')}</p> : null}
        {rows.length > 0 ? (
          <div className="table-wrap">
            <table className="table">
              <caption className="visually-hidden">{t('bridge.conversations')}</caption>
              <thead><tr><th scope="col">{t('bridge.colTitle')}</th><th scope="col">{t('bridge.colPlatform')}</th><th scope="col">{t('bridge.colMessages')}</th><th scope="col">{t('bridge.colUpdated')}</th></tr></thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} data-selected={selected === row.id}>
                    <th scope="row"><button type="button" className="row-button" dir="auto" aria-pressed={selected === row.id} onClick={() => setSelected(row.id)}>{row.title ?? t('bridge.untitled')}</button>{row.project ? <div className="muted">{row.project}</div> : null}</th>
                    <td className="ltr">{row.platform} · {row.channel}</td>
                    <td>{num(row.messageCount)}</td>
                    <td><time dateTime={row.updatedAt}>{dateTime(row.updatedAt)}</time></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
      <section className="card" aria-labelledby="conversation-title" aria-live="polite">
        <h2 id="conversation-title">{t('bridge.detail')}</h2>
        {selected ? <ConversationDetail id={selected} /> : <p className="page-intro">{t('bridge.pick')}</p>}
      </section>
    </div>
  );
}

function Handoffs(): ReactNode {
  const { feed, request, t, dateTime } = useApp();
  // Refetched after every task event, like the Tasks screen, so a hand-off that starts or ends shows without a manual refresh.
  const lastTaskSeq = useMemo(() => [...feed].reverse().find(({ event }) => event.type.startsWith('task.'))?.seq ?? 0, [feed]);
  const tasks = useRemote(`bridge-tasks:${lastTaskSeq}`, () => request({ method: 'tasks.list' }), true, true);
  const bridgeTasks = (tasks.data ?? []).filter((task) => task.kind === 'bridge_task');
  return (
    <section className="card" aria-labelledby="handoffs-title">
      <div className="detail-head"><h2 id="handoffs-title" className="grow">{t('bridge.handoffs')}</h2><a className="btn" href="#/tasks">{t('bridge.openTasks')}</a></div>
      <p className="notice" role="note">{t('bridge.handoffsText')}</p>
      {tasks.error ? <p className="notice" role="alert">{t('common.error')} {tasks.error}</p> : null}
      {tasks.data !== undefined && bridgeTasks.length === 0 ? <p className="page-intro">{t('bridge.handoffsEmpty')}</p> : null}
      {bridgeTasks.length > 0 ? (
        <div className="table-wrap">
          <table className="table">
            <caption className="visually-hidden">{t('bridge.handoffs')}</caption>
            <thead><tr><th scope="col">{t('bridge.colTask')}</th><th scope="col">{t('bridge.colStatus')}</th><th scope="col">{t('tasks.colOrigin')}</th><th scope="col">{t('tasks.colUpdated')}</th><th scope="col">{t('bridge.colError')}</th></tr></thead>
            <tbody>
              {bridgeTasks.map((task) => (
                <tr key={task.id}>
                  <th scope="row" className="ltr mono">{task.id.slice(0, 8)}</th>
                  <td><Badge tone={TASK_TONE[task.status as JobStatus]}>{t(`status.${task.status}`)}</Badge></td>
                  <td>{t(task.origin === 'local' ? 'origin.local' : 'origin.remote')}</td>
                  <td><time dateTime={task.updatedAt}>{dateTime(task.updatedAt)}</time></td>
                  <td className="ltr" lang="en">{task.error ? stripAnsi(task.error).slice(0, 200) : t('common.dash')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

/** Conversation bridge: the registry, its recorded messages and the bridge tasks, read through the daemon's own bridge tools. Read-only. */
export function Bridge(): ReactNode {
  const { state, request, t } = useApp();
  const online = state.link === 'online';
  const status = useRemote('bridge-status', () => request({ method: 'bridge.status' }), online, true);
  if (!online) return <section className="card"><p className="notice" role="note">{t('common.notConnected')}</p></section>;
  return (
    <>
      <p className="page-intro">{t('bridge.intro')}</p>
      <p className="muted">{t('bridge.scope')}</p>
      <div className="stack">
        {status.error ? <p className="notice" role="alert">{t('common.error')} {status.error}</p> : null}
        {status.data ? <Channels status={status.data} /> : !status.error ? <p className="page-intro" role="status">{t('common.loading')}</p> : null}
        <Conversations />
        <Handoffs />
      </div>
    </>
  );
}
