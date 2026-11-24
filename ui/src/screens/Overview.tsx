import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { FeedEntry } from '../../shared/contracts';
import { Mascot } from '../components/Mascot';
import { useStagger } from '../motion/transitions';
import { useApp } from '../state/app-state';
import { deriveMascot, nextExpiry } from '../state/mascot-state';
import { pillOf } from '../components/StatusPill';
import type { MessageKey } from '../i18n';

const STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;

/** Re-derives "now" whenever events arrive and when a reaction (success, failure, ...) is due to expire. */
function useClock(feed: FeedEntry[]): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const soon = setTimeout(() => setNow(Date.now()), 0);
    const expiry = nextExpiry(feed, Date.now());
    const later = expiry === null ? undefined : setTimeout(() => setNow(Date.now()), expiry + 50);
    return () => { clearTimeout(soon); if (later) clearTimeout(later); };
  }, [feed]);
  return now;
}

function List({ items, empty }: { items: string[]; empty: string }): ReactNode {
  if (items.length === 0) return <span>{empty}</span>;
  return <div className="chips">{items.map((item) => <span className="chip ltr" key={item}>{item}</span>)}</div>;
}

export function Overview(): ReactNode {
  const { state, feed, t, num, time } = useApp();
  const grid = useRef<HTMLDivElement>(null);
  useStagger(grid, '.card', 'overview');
  const now = useClock(feed);
  const view = deriveMascot(state, feed, now);
  const pill = pillOf(state.link, state.halted, state.relay);
  const online = state.link === 'online';
  const caps = state.capabilities;
  const relayKey: MessageKey = state.relay === 'connected' ? 'relay.connected' : state.relay === 'disconnected' ? 'relay.disconnected' : 'relay.unknown';

  return (
    <>
      <p className="page-intro">{t('overview.intro')}</p>
      <section className="card hero" aria-labelledby="hero-title">
        <Mascot pose={view.pose} enter={view.enter} loop={view.loop} />
        <div className="hero-text">
          <h2 id="hero-title">{t(view.heading)}</h2>
          <p>{t(view.text)}</p>
          {state.detail && !online ? <p className="notice" role="note">{state.detail}</p> : null}
        </div>
      </section>

      <div className="card-grid" ref={grid}>
        <section className="card" aria-labelledby="card-daemon">
          <h2 id="card-daemon">{t('overview.daemon')}</h2>
          <dl className="kv">
            <dt>{t('overview.state')}</dt><dd>{t(pill.text)}</dd>
            {caps ? <><dt>{t('overview.version')}</dt><dd className="ltr">{caps.name} {caps.version}</dd></> : null}
            {state.eventVersion !== undefined ? <><dt>{t('overview.eventVersion')}</dt><dd>{num(state.eventVersion)}</dd></> : null}
            <dt>{t('overview.lastEvent')}</dt><dd>{state.lastEventAt ? <time dateTime={state.lastEventAt}>{time(state.lastEventAt)}</time> : t('overview.noEventYet')}</dd>
            {state.port !== undefined ? <><dt>{t('overview.port')}</dt><dd className="ltr mono nowrap">127.0.0.1:{state.port}</dd></> : null}
          </dl>
        </section>

        <section className="card" aria-labelledby="card-relay">
          <h2 id="card-relay">{t('overview.relay')}</h2>
          <p><strong>{t(relayKey)}</strong></p>
          <p className="page-intro">{t('overview.relayHint')}</p>
        </section>

        <section className="card" aria-labelledby="card-queue">
          <h2 id="card-queue">{t('overview.queue')}</h2>
          <p><strong>{state.halted === undefined ? '—' : t(state.halted ? 'halt.on' : 'halt.off')}</strong></p>
          <p className="page-intro">{t('overview.queueHint')}</p>
        </section>

        <section className="card card-wide" aria-labelledby="card-tasks">
          <h2 id="card-tasks">{t('overview.tasks')}</h2>
          <div className="stat-row">
            {STATUSES.map((status) => (
              <div className="stat" key={status}>
                <span className="stat-value">{online ? num(state.counts[status] ?? 0) : '—'}</span>
                <span className="stat-label">{t(`status.${status}`)}</span>
              </div>
            ))}
          </div>
        </section>

        {online && caps ? (
          <section className="card card-wide" aria-labelledby="card-caps">
            <h2 id="card-caps">{t('overview.capabilities')}</h2>
            <dl className="kv">
              <dt>{t('overview.taskKinds')}</dt><dd><List items={caps.taskKinds} empty={t('overview.none')} /></dd>
              <dt>{t('overview.engines')}</dt><dd><List items={caps.engines} empty={t('overview.none')} /></dd>
              <dt>{t('overview.commands')}</dt><dd><List items={caps.commands} empty={t('overview.none')} /></dd>
              <dt>{t('overview.hubServers')}</dt><dd><List items={caps.hubServers} empty={t('overview.none')} /></dd>
              <dt>{t('overview.computerApps')}</dt><dd><List items={caps.computerUse} empty={t('overview.none')} /></dd>
              <dt>{t('overview.interactive')}</dt><dd><List items={caps.interactiveFeatures} empty={t('overview.none')} /></dd>
            </dl>
          </section>
        ) : null}
        {online && !caps ? <section className="card card-wide"><p className="notice" role="note">{t('overview.capabilitiesUnavailable')}</p></section> : null}
        {state.link === 'unconfigured' ? <section className="card card-wide"><p>{t('overview.unconfigured')}</p></section> : null}
      </div>
    </>
  );
}
