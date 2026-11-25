import { useRef, useState, type ReactNode } from 'react';
import type { BridgePlatform, BridgeStatus, Conversation } from '../../shared/desktop-api';
import { Empty } from '../components/Empty';
import { Segmented } from '../components/Segmented';
import type { MessageKey } from '../i18n';
import { useApp } from '../state/app-state';
import { platformChannel } from '../state/labels';
import { useDebounced, useRemote } from '../state/remote';
import { useDetailFocus } from '../state/visibility';
import { ConversationDetail, When } from './bridge-parts';
import { Monitoring } from './BridgeMonitoring';

type Section = 'conversations' | 'monitoring';
type PlatformFilter = 'all' | BridgePlatform;

function Channels({ status }: { status: BridgeStatus }): ReactNode {
  const { t, num, lang } = useApp();
  const onOff = (value: boolean): ReactNode => <span className={value ? undefined : 'muted'}>{t(value ? 'bridge.on' : 'bridge.off')}</span>;
  const { connector, monitoring } = status;
  // What monitoring follows, as the daemon lists it, in words of the page's language.
  const sources = monitoring ? monitoring.sources.map((source) => t(`bridge.source.${source}` as MessageKey)).join(lang === 'ar' ? '، ' : ', ') : '';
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
              <td>{t(status.claudeCode.installed ? 'bridge.installed' : 'bridge.notInstalled')}</td><td className="muted" lang="en"><bdi className="ltr">{status.claudeCode.mode}</bdi></td>
            </tr>
            {connector ? (
              <tr>
                <th scope="row">{t('bridge.connector')}</th><td>{onOff(connector.enabled)}</td>
                <td>{connector.enabled ? t('bridge.connectorReady') : t('common.dash')}</td><td className="muted" lang="en"><bdi className="ltr">{connector.how}</bdi></td>
              </tr>
            ) : null}
            {status.web.map((channel) => (
              <tr key={channel.platform}>
                <th scope="row">{t(channel.platform === 'chatgpt' ? 'bridge.webChatgpt' : 'bridge.webClaude')}</th><td>{onOff(channel.enabled)}</td>
                <td>{t(channel.profileExists ? 'bridge.profile' : 'bridge.noProfile')}</td><td className="muted" lang="en"><bdi className="ltr">{channel.note}</bdi></td>
              </tr>
            ))}
            {monitoring ? (
              <tr>
                <th scope="row">{t('bridge.monitoring')}</th><td>{onOff(monitoring.available)}</td>
                <td>{!monitoring.available ? t('bridge.monitoringOff') : monitoring.watched === null ? t('common.dash') : t('bridge.monitoringWatched', { n: num(monitoring.watched) })}</td>
                <td className="muted">{[monitoring.readOnly ? t('bridge.monitoringReadOnly') : '', sources ? t('bridge.monitoringSources', { list: sources }) : ''].filter(Boolean).join(' ') || t('common.dash')}</td>
              </tr>
            ) : null}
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

function Conversations(): ReactNode {
  const { request, t, num } = useApp();
  const [text, setText] = useState('');
  const query = useDebounced(text.trim().slice(0, 200), 300);
  const [platform, setPlatform] = useState<PlatformFilter>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const list = useRemote(`bridge-conversations:${platform}:${query}`, () => request({ method: 'bridge.conversations', ...(query ? { query } : {}), ...(platform !== 'all' ? { platform } : {}) }), true, true);
  const rows: Conversation[] = list.data ?? [];
  const detailHeading = useRef<HTMLHeadingElement>(null);
  useDetailFocus(detailHeading, selected);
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
        {list.data !== undefined && rows.length === 0 ? <Empty compact title={t(query || platform !== 'all' ? 'bridge.noMatch' : 'bridge.empty')} /> : null}
        {rows.length > 0 ? (
          <div className="table-wrap">
            <table className="table">
              <caption className="visually-hidden">{t('bridge.conversations')}</caption>
              <thead><tr><th scope="col">{t('bridge.colTitle')}</th><th scope="col">{t('bridge.colPlatform')}</th><th scope="col">{t('bridge.colMessages')}</th><th scope="col">{t('bridge.colUpdated')}</th></tr></thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} data-selected={selected === row.id}>
                    <th scope="row"><button type="button" className="row-button" dir="auto" aria-pressed={selected === row.id} onClick={() => setSelected(row.id)}>{row.title ?? t('bridge.untitled')}</button>{row.project ? <div className="muted">{row.project}</div> : null}</th>
                    <td>{platformChannel(t, row.platform, row.channel)}</td>
                    <td>{num(row.messageCount)}</td>
                    <td><When iso={row.updatedAt} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
      <section className="card detail-pane" aria-labelledby="conversation-title">
        <h2 id="conversation-title" ref={detailHeading} tabIndex={-1}>{t('bridge.detail')}</h2>
        {selected ? <ConversationDetail key={selected} id={selected} /> : <p className="muted">{t('bridge.pick')}</p>}
      </section>
    </div>
  );
}

/**
 * Conversation bridge, in two sections like Computer control. "Channels and conversations": what the bridge can reach, the registry and
 * its recorded messages. "Monitoring": the daemon's live read-only monitoring, its events, the hand-offs and the discovery of Claude Code
 * sessions. Everything is read through the daemon's own bridge tools; nothing here sends into a conversation.
 */
export function Bridge(): ReactNode {
  const { state, request, t } = useApp();
  const online = state.link === 'online';
  const [section, setSection] = useState<Section>('conversations');
  const status = useRemote('bridge-status', () => request({ method: 'bridge.status' }), online, true);
  if (!online) return <section className="card"><p className="notice" role="note">{t('common.notConnected')}</p></section>;
  return (
    <>
      <p className="page-intro">{t('bridge.intro')}</p>
      <div className="toolbar">
        <Segmented<Section> legend={t('bridge.sections')} value={section} onChange={setSection}
          options={[{ value: 'conversations', label: t('bridge.sectionConversations') }, { value: 'monitoring', label: t('bridge.sectionMonitoring') }]} />
        <p className="muted grow">{t('bridge.scope')}</p>
      </div>
      {section === 'conversations' ? (
        <div className="stack">
          {status.error ? <p className="notice" role="alert">{t('common.error')} {status.error}</p> : null}
          {status.data ? <Channels status={status.data} /> : !status.error ? <p className="page-intro" role="status">{t('common.loading')}</p> : null}
          <Conversations />
        </div>
      ) : <Monitoring />}
    </>
  );
}
