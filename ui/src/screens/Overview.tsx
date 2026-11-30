import { useRef, useState, type ReactNode } from 'react';
import { ConfirmButton } from '../components/Confirm';
import { Mascot } from '../components/Mascot';
import { useStagger } from '../motion/transitions';
import { useApp } from '../state/app-state';
import { useApprovals } from '../state/approvals';
import { useClock } from '../state/clock';
import { kindName } from '../state/labels';
import { deriveMascot } from '../state/mascot-state';
import type { MessageKey } from '../i18n';

const STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
/** The Tasks screen's filter for each count (queued and running are both "active" there). */
const FILTER_OF: Record<(typeof STATUSES)[number], string> = { queued: 'active', running: 'active', succeeded: 'succeeded', failed: 'failed', cancelled: 'cancelled' };

function List({ items, empty }: { items: string[]; empty: string }): ReactNode {
  if (items.length === 0) return <span>{empty}</span>;
  return <div className="chips">{items.map((item) => <span className="chip ltr" key={item}>{item}</span>)}</div>;
}

/** The daemon's own halt switch (cli.js halt and resume, the owner's command on this PC), asked once before it changes anything. */
function HaltControl({ halted }: { halted: boolean }): ReactNode {
  const { bridge, t } = useApp();
  const [outcome, setOutcome] = useState<{ ok: true } | { ok: false; error: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!bridge) return null;
  const run = (method: 'halt' | 'resume'): void => {
    setBusy(true); setOutcome(null);
    void bridge.control(method).then((reply) => { setBusy(false); setOutcome(reply.ok ? { ok: true } : { ok: false, error: reply.error }); });
  };
  return (
    <div className="stack">
      <div className="row">
        {halted
          ? <ConfirmButton label={t('overview.resume')} question={t('overview.resumeConfirm')} yes={t('overview.resumeYes')} danger={false} className="btn" busy={busy} onConfirm={() => run('resume')} />
          : <ConfirmButton label={t('overview.halt')} question={t('overview.haltConfirm')} yes={t('overview.haltYes')} busy={busy} onConfirm={() => run('halt')} />}
      </div>
      {outcome && !outcome.ok ? <p className="notice" role="alert">{t('computer.actionFailed', { reason: outcome.error })}</p> : null}
    </div>
  );
}

export function Overview(): ReactNode {
  const { state, feed, t, num, time } = useApp();
  const approvals = useApprovals();
  const grid = useRef<HTMLDivElement>(null);
  useStagger(grid, '.card', 'overview');
  const now = useClock(feed);
  const view = deriveMascot(state, feed, now);
  const online = state.link === 'online';
  const caps = state.capabilities;
  const relayKey: MessageKey = state.relay === 'connected' ? 'relay.connected' : state.relay === 'disconnected' ? 'relay.disconnected' : 'relay.unknown';
  // One status line instead of a row of small cards: the relay and the halt switch, said once (the sidebar already says the daemon is online).
  const line = online ? [t(relayKey), ...(state.halted === undefined ? [] : [t(state.halted ? 'halt.on' : 'halt.off')])] : [];

  return (
    <div className="overview" ref={grid}>
      <p className="page-intro">{t('overview.intro')}</p>
      <section className="card hero" aria-labelledby="hero-title">
        <Mascot pose={view.pose} enter={view.enter} loop={view.loop} />
        <div className="hero-text">
          <h2 id="hero-title">{t(view.heading)}</h2>
          <p>{t(view.text)}</p>
          {line.length > 0 ? <p className="hero-line">{line.join(' · ')}</p> : null}
          {approvals !== null && approvals > 0 ? (
            <p className="notice" data-tone="warn" role="note">{t('approvals.waitingLong', { n: num(approvals) })} <a href="#/computer">{t('approvals.open')}</a></p>
          ) : null}
          {state.detail && !online ? <p className="notice" role="note">{state.detail}</p> : null}
          {online && state.halted !== undefined ? <HaltControl halted={state.halted} /> : null}
        </div>
      </section>

      <section className="card" aria-labelledby="card-tasks">
        <div className="detail-head">
          <h2 id="card-tasks" className="grow">{t('overview.tasks')}</h2>
          <a className="btn btn-ghost" href="#/tasks?view=queue">{t('overview.allTasks')}</a>
        </div>
        <div className="stat-row">
          {STATUSES.map((status) => (
            online ? (
              <a className="stat stat-link" key={status} href={`#/tasks?status=${FILTER_OF[status]}`} aria-label={`${t(`status.${status}`)}: ${num(state.counts[status] ?? 0)}. ${t('overview.showTasks')}`}>
                <span className="stat-value">{num(state.counts[status] ?? 0)}</span>
                <span className="stat-label">{t(`status.${status}`)}</span>
              </a>
            ) : (
              <div className="stat" key={status}><span className="stat-value">—</span><span className="stat-label">{t(`status.${status}`)}</span></div>
            )
          ))}
        </div>
      </section>

      {online ? (
        <section className="card" aria-labelledby="card-daemon">
          <h2 id="card-daemon">{t('overview.daemon')}</h2>
          {caps ? null : <p className="notice" role="note">{t('overview.capabilitiesUnavailable')}</p>}
          <dl className="kv">
            {caps ? <><dt>{t('overview.version')}</dt><dd><bdi className="ltr">{caps.name} {caps.version}</bdi></dd></> : null}
            <dt>{t('overview.lastEvent')}</dt><dd>{state.lastEventAt ? <time dateTime={state.lastEventAt}>{time(state.lastEventAt)}</time> : t('overview.noEventYet')}</dd>
            {state.port !== undefined ? <><dt>{t('overview.port')}</dt><dd><bdi className="ltr mono nowrap">127.0.0.1:{state.port}</bdi></dd></> : null}
            {state.eventVersion !== undefined ? <><dt>{t('overview.eventVersion')}</dt><dd>{num(state.eventVersion)}</dd></> : null}
            {caps ? (
              <>
                <dt>{t('overview.taskKinds')}</dt><dd>{caps.taskKinds.length === 0 ? t('overview.none') : <div className="chips">{caps.taskKinds.map((kind) => <span className="chip" key={kind} title={kind}>{kindName(t, kind)}</span>)}</div>}</dd>
                <dt>{t('overview.engines')}</dt><dd><List items={caps.engines} empty={t('overview.none')} /></dd>
                <dt>{t('overview.commands')}</dt><dd><List items={caps.commands} empty={t('overview.none')} /></dd>
                <dt>{t('overview.hubServers')}</dt><dd><List items={caps.hubServers} empty={t('overview.none')} /></dd>
                <dt>{t('overview.computerApps')}</dt><dd><List items={caps.computerUse} empty={t('overview.none')} /></dd>
                <dt>{t('overview.interactive')}</dt><dd><List items={caps.interactiveFeatures} empty={t('overview.none')} /></dd>
              </>
            ) : null}
          </dl>
        </section>
      ) : null}
      {state.link === 'unconfigured' ? <section className="card"><p>{t('overview.unconfigured')}</p></section> : null}
    </div>
  );
}
