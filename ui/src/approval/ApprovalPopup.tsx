import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react';
import { APPROVAL_COUNTDOWN_SECONDS, notificationsOf, type ApprovalCountdownAction, type ApprovalLayout } from '../../shared/contracts';
import { formatDuration } from '../monitor/runs';
import { useApp } from '../state/app-state';
import { countdownLeft } from './countdown';
import { viewOf, type ApprovalView } from './context';
import { playTone } from './sound';
import { usePending } from './usePending';

/** The countdown of one request: seconds left, and what happens when they run out. Null when the countdown is off. */
interface Countdown { left: number; action: ApprovalCountdownAction }

function Card({ view, now, busy, layout, countdown, onDecide }: {
  view: ApprovalView; now: number; busy: string | null; layout: ApprovalLayout; countdown: Countdown | null; onDecide: (id: string, approve: boolean) => void;
}): ReactNode {
  const { t } = useApp();
  const deciding = busy === view.id;
  const detailed = layout === 'detailed';
  // The countdown decides the request once, when it reaches zero, unless the owner has already chosen (busy) or the request is gone.
  const fired = useRef(false);
  useEffect(() => {
    if (countdown === null || countdown.left > 0 || fired.current || busy !== null) return;
    fired.current = true;
    onDecide(view.id, countdown.action === 'approve');
  }, [countdown, busy, view.id, onDecide]);
  return (
    <article className="approval-card" aria-label={view.project ?? view.action}>
      {detailed ? (
        <dl className="approval-context">
          {view.project ? <div><dt>{t('ctx.project')}</dt><dd><bdi className="ltr">{view.project}</bdi></dd></div> : null}
          <div><dt>{t('ctx.conversation')}</dt><dd>{view.label ? <bdi>{view.label}</bdi> : <span className="muted">{t('ctx.unnamed')}</span>}</dd></div>
          {view.work ? <div><dt>{t('ctx.work')}</dt><dd><bdi>{view.work}</bdi></dd></div> : null}
        </dl>
      ) : null}
      <p className="approval-meta muted">
        <bdi className="ltr mono">{view.action}</bdi> · {t(view.origin === 'local' ? 'origin.local' : 'origin.remote')} · {t('approval.waiting', { time: formatDuration(now - Date.parse(view.createdAt)) })}
      </p>
      {detailed && view.reasons.length > 0 ? <p className="approval-why">{t('approval.why', { reasons: view.reasons.join('; ') })}</p> : null}
      {detailed && view.standing !== null ? <p className="approval-note muted">{t(view.standing ? 'approval.standing' : 'approval.once')}</p> : null}
      {countdown !== null ? (
        <p className="approval-countdown" role="timer" aria-live="off">
          {t(countdown.action === 'approve' ? 'approval.countdownApprove' : 'approval.countdownDeny', { seconds: countdown.left })}
        </p>
      ) : null}
      {countdown !== null ? (
        // The thin bar under the card drains with the countdown, like the news toasts: full at 30 seconds, empty at zero.
        <div className="approval-timer" aria-hidden="true">
          <span style={{ transform: `scaleX(${Math.min(1, Math.max(0, countdown.left / APPROVAL_COUNTDOWN_SECONDS))})` }} />
        </div>
      ) : null}
      <pre className="monitor-pre approval-script" data-kind="script" dir="ltr" tabIndex={0} aria-label={t('approval.script')}>{view.script}</pre>
      <div className="approval-actions">
        <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => onDecide(view.id, true)}>{deciding ? t('approval.deciding') : t('approval.approve')}</button>
        <button type="button" className="btn btn-danger" disabled={busy !== null} onClick={() => onDecide(view.id, false)}>{t('approval.deny')}</button>
      </div>
    </article>
  );
}

/**
 * The approval window (?view=approval): a small pop-up that asks the owner to approve or deny what is waiting, apart from the live monitor,
 * so the monitor can stay hidden. It opens by itself (the main process shows it when the daemon announces a request), plays the owner's
 * tone once per request and again at his reminder interval, says which project and conversation the request comes from, and hides itself
 * when nothing waits any more. Closing it only hides it: the request keeps waiting and the next reminder brings it back.
 */
export function ApprovalPopup(): ReactNode {
  const { settings, bridge, t } = useApp();
  const notify = notificationsOf(settings);
  const { pending, ready, online, readError, refresh, announced } = usePending();
  const views = useMemo(() => pending.map((approval) => viewOf(approval, announced.get(approval.id))), [pending, announced]);
  const waiting = pending.length > 0;

  // The main process hides this window when nothing waits. Only after the daemon has answered once: "not asked yet" is not "nothing waits".
  useEffect(() => { if (ready) bridge?.approval?.sync(pending.length); }, [ready, pending.length, bridge]);

  // The tone: once for each request this window has not played for, and again at the reminder interval while any request still waits.
  const chime = useEffectEvent((): void => { if (notify.sound) playTone(notify.tone, notify.volume); });
  const remind = useEffectEvent((): void => { chime(); bridge?.approval?.show(); });
  const idsKey = pending.map((approval) => approval.id).join(',');
  const heard = useRef<Set<string>>(new Set());
  useEffect(() => {
    const fresh = idsKey.split(',').filter((id) => id && !heard.current.has(id));
    if (fresh.length === 0) return;
    for (const id of fresh) heard.current.add(id);
    chime();
  }, [idsKey]);
  useEffect(() => {
    if (!waiting || notify.repeatSeconds === 0) return;
    const timer = setInterval(remind, notify.repeatSeconds * 1_000);
    return () => clearInterval(timer);
  }, [waiting, notify.repeatSeconds]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [waiting]);

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const decide = (id: string, approve: boolean): void => {
    if (!bridge) return;
    setBusy(id); setError(null);
    void bridge.control({ method: approve ? 'desktop-approve' : 'desktop-deny', id })
      .then((reply) => { if (!reply.ok) setError(t('approval.failed', { error: reply.error })); })
      .then(refresh)
      .finally(() => setBusy(null));
  };

  return (
    <div className="approval" role="alertdialog" aria-labelledby="approval-title" aria-live="assertive">
      <header className="approval-head" title={t('approval.drag')}>
        <span className="monitor-dot" data-on={online} data-busy={waiting} aria-hidden="true" />
        <h1 id="approval-title">{t('approval.title')}</h1>
        {waiting ? <span className="approval-count">{t('approval.count', { count: pending.length })}</span> : null}
        <span className="grow" />
        <button type="button" className="btn btn-ghost approval-hide" title={t('approval.hideHint')} onClick={() => window.close()}>{t('approval.hide')}</button>
      </header>
      <main className="approval-body">
        {!online ? <p className="notice" data-tone="warn">{t('approval.offline')}</p> : null}
        {online && readError !== null ? <p className="notice" data-tone="warn" role="alert">{t('approval.readFailed', { error: readError })}</p> : null}
        {online && ready && !waiting ? <p className="muted">{t('monitor.idle')}</p> : null}
        {views.map((view) => (
          <Card key={view.id} view={view} now={now} busy={busy} layout={notify.layout}
            countdown={notify.countdown.enabled ? { left: countdownLeft(view.createdAt, now), action: notify.countdown.action } : null}
            onDecide={decide} />
        ))}
        {error ? <p className="notice" role="alert">{error}</p> : null}
      </main>
    </div>
  );
}
