import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePending } from '../approval/usePending';
import { useApp } from '../state/app-state';
import { buildRuns, formatDuration, type RunView } from './runs';

const FINISHED_SHOWN = 8;

/** Which project and conversation a run belongs to, so the owner sees at a glance whose work this is. */
function Context({ run }: { run: RunView }): ReactNode {
  const { t } = useApp();
  if (!run.project && !run.label && !run.work) return null;
  return (
    <div className="monitor-context">
      {run.project ? <span className="monitor-chip" title={t('ctx.project')}><bdi className="ltr">{run.project}</bdi></span> : null}
      {run.label ? <span className="monitor-chip" data-kind="conversation" title={t('ctx.conversation')}><bdi>{run.label}</bdi></span> : null}
      {run.work ? <span className="monitor-chip" data-kind="work" title={t('ctx.work')}><bdi>{run.work}</bdi></span> : null}
    </div>
  );
}

function Output({ text, kind }: { text: string; kind: 'script' | 'output' }): ReactNode {
  const box = useRef<HTMLPreElement | null>(null);
  // The newest output is at the end: keep the end in view while it grows.
  useEffect(() => { if (kind === 'output' && box.current) box.current.scrollTop = box.current.scrollHeight; }, [text, kind]);
  return <pre ref={box} className="monitor-pre" data-kind={kind} dir="ltr" tabIndex={0}>{text}</pre>;
}

function RunCard({ run, now }: { run: RunView; now: number }): ReactNode {
  const { t } = useApp();
  return (
    <article className="monitor-card" data-tone="run">
      <div className="monitor-line">
        <span className="monitor-status" data-status="running">{t('monitor.status.running')}</span>
        <bdi className="ltr mono">{run.command}</bdi>
        <span className="muted">{t(run.origin === 'local' ? 'origin.local' : 'origin.remote')}</span>
        <span className="muted">{t('monitor.elapsed', { time: formatDuration(now - Date.parse(run.startedAt)) })}</span>
      </div>
      <Context run={run} />
      {run.workspace ? <div className="monitor-line muted"><span>{t('monitor.in')}</span> <bdi className="ltr">{run.workspace}</bdi></div> : null}
      {run.detail ? <Output kind="script" text={run.detail} /> : null}
      {run.tail ? <Output kind="output" text={run.tail} /> : <p className="muted monitor-quiet">{t('monitor.noOutput')}</p>}
    </article>
  );
}

/** The live monitor window: requests waiting for the owner, what runs now with its output, and what just finished. */
export function Monitor(): ReactNode {
  const { feed, t, time, bridge } = useApp();
  const { pending, online } = usePending();
  const runs = useMemo(() => buildRuns(feed), [feed]);
  const active = runs.filter((run) => run.status === 'running');
  const finished = runs.filter((run) => run.status !== 'running').slice(-FINISHED_SHOWN).reverse();

  const [now, setNow] = useState(() => Date.now());
  const running = active.length > 0;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [running]);

  return (
    <div className="monitor">
      <header className="monitor-head">
        <span className="monitor-dot" data-on={online} data-busy={running} aria-hidden="true" />
        <h1>{t('monitor.title')}</h1>
        <span className="muted grow">{online ? t('monitor.online') : t('monitor.offline')}</span>
        <button type="button" className="btn btn-ghost" onClick={() => bridge?.openApp()}>{t('monitor.open')}</button>
      </header>
      <main className="monitor-body">
        {pending.length > 0 ? (
          // The decision itself is made in the separate approval window; here only a pointer to it, so this window can stay hidden.
          <section className="monitor-section" aria-label={t('monitor.waiting')}>
            <article className="monitor-card" data-tone="warn">
              <div className="monitor-line">
                <strong>{t('monitor.approvalsWaiting', { count: pending.length })}</strong>
                <span className="grow" />
                <button type="button" className="btn btn-primary" onClick={() => bridge?.approval?.show()}>{t('monitor.showApproval')}</button>
              </div>
            </article>
          </section>
        ) : null}

        <section className="monitor-section" aria-labelledby="monitor-now" aria-live="polite">
          <h2 id="monitor-now">{t('monitor.now')}</h2>
          {active.length === 0
            ? <div className="monitor-card"><strong>{t('monitor.idle')}</strong><span className="muted">{t('monitor.idleText')}</span></div>
            : active.map((run) => <RunCard key={run.id} run={run} now={now} />)}
        </section>

        {finished.length > 0 ? (
          <section className="monitor-section" aria-labelledby="monitor-recent">
            <h2 id="monitor-recent">{t('monitor.recent')}</h2>
            <ul className="monitor-finished">
              {finished.map((run) => (
                <li key={run.id}>
                  <details>
                    <summary>
                      <span className="monitor-status" data-status={run.status}>{t(`monitor.status.${run.status}`)}</span>
                      <bdi className="ltr mono">{run.command}</bdi>
                      {run.durationMs !== null ? <span className="muted">{t('monitor.took', { time: formatDuration(run.durationMs) })}</span> : null}
                      {run.exitCode !== null && run.exitCode !== 0 ? <span className="muted">{t('monitor.exit', { code: run.exitCode })}</span> : null}
                      {run.finishedAt ? <time className="muted" dateTime={run.finishedAt}>{time(run.finishedAt)}</time> : null}
                    </summary>
                    <Context run={run} />
                    {run.detail ? <Output kind="script" text={run.detail} /> : null}
                    {run.tail ? <Output kind="output" text={run.tail} /> : <p className="muted monitor-quiet">{t('monitor.noOutput')}</p>}
                  </details>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </main>
    </div>
  );
}
