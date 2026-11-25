import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  MAX_STOP_REASON, type Approval, type AppWindow, type DesktopControl, type DesktopTaskReport, type HubHealthReport, type IntegrationApp, type Rect, type RouteStatus, type Tier, type WindowPicture,
} from '../../shared/desktop-api';
import { Badge } from '../components/Badge';
import { Segmented } from '../components/Segmented';
import type { MessageKey } from '../i18n';
import { useApp } from '../state/app-state';
import type { Tone } from '../state/mascot-state';
import { useRemote } from '../state/remote';
import { stripAnsi } from '../state/text';

type Section = 'safety' | 'apps' | 'tasks' | 'routes' | 'hub';
type T = ReturnType<typeof useApp>['t'];

const STATUS_POLL_MS = 5_000;
const ROUTE_TONE: Record<RouteStatus, Tone> = { VERIFIED: 'ok', 'PARTLY VERIFIED': 'warn', FAILED: 'bad', 'NOT VERIFIED': 'idle' };
const TASK_TONE: Record<string, Tone> = { running: 'warn', waiting_approval: 'warn', succeeded: 'ok', failed: 'bad', cancelled: 'idle', stopped: 'bad', interrupted: 'warn', pending: 'idle', skipped: 'idle' };

export const rectText = (rect: Rect | null): string => (rect ? `${rect.x}, ${rect.y} · ${rect.width} × ${rect.height}` : '—');
const tierText = (t: T, tier: Tier | null): string => (tier ? t(`computer.tier.${tier}`) : t('computer.tierNone'));
// The statuses with a translation; a status the daemon adds later is shown as its own word instead of a missing translation.
const KNOWN_TASK_STATUSES = new Set(['running', 'waiting_approval', 'succeeded', 'failed', 'cancelled', 'stopped', 'interrupted', 'pending', 'skipped']);
const taskStatus = (t: T, status: string): string => (KNOWN_TASK_STATUSES.has(status) ? t(`dtask.status.${status}` as MessageKey) : status);
const routeName = (t: T, route: string): string => (['native', 'mcp', 'uia', 'visual'].includes(route) ? t(`route.${route}` as MessageKey) : route);
const yesNo = (t: T, value: boolean | 'unknown'): string => (value === 'unknown' ? t('computer.unknown') : t(value ? 'computer.yes' : 'computer.no'));

/** Refetch key that changes every `ms` while enabled (the daemon has no event for desktop state, so the safety view polls its status). */
function useTicker(ms: number, enabled: boolean): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setTick((value) => value + 1), ms);
    return () => clearInterval(timer);
  }, [ms, enabled]);
  return tick;
}

const Failure = ({ error }: { error: string }): ReactNode => { const { t } = useApp(); return <p className="notice" role="alert">{t('common.error')} {error}</p>; };
const Loading = (): ReactNode => { const { t } = useApp(); return <p className="page-intro" role="status">{t('common.loading')}</p>; };

/** Inline confirmation: the safe choice has the focus, Escape keeps things as they are. */
function Confirm({ label, text, yes, onYes, onNo, busy }: { label: string; text: string; yes: string; onYes: () => void; onNo: () => void; busy: boolean }): ReactNode {
  const { t } = useApp();
  const keep = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => { keep.current?.focus(); }, []);
  const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape' && !busy) { event.stopPropagation(); onNo(); } };
  return (
    <div className="confirm" role="alertdialog" aria-label={label} aria-describedby={id} onKeyDown={onKey}>
      <p id={id}>{text}</p>
      <div className="row">
        <button type="button" className="btn btn-danger" onClick={onYes} disabled={busy}>{yes}</button>
        <button type="button" className="btn" ref={keep} onClick={onNo} disabled={busy}>{t('computer.keep')}</button>
      </div>
    </div>
  );
}

type Outcome = { ok: true } | { ok: false; error: string } | null;

/** Runs one owner command through the daemon's command line (never MCP) and reports what came back. */
function useOwnerCommand(after: () => void): { busy: boolean; outcome: Outcome; run: (command: DesktopControl) => Promise<void>; clear: () => void } {
  const { bridge } = useApp();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const run = async (command: DesktopControl): Promise<void> => {
    setBusy(true);
    const reply = bridge ? await bridge.control(command) : { ok: false as const, error: 'This window has no connection to the daemon.' };
    setOutcome(reply.ok ? { ok: true } : { ok: false, error: reply.error });
    setBusy(false);
    after();
  };
  return { busy, outcome, run, clear: () => setOutcome(null) };
}

function OutcomeLine({ outcome }: { outcome: Outcome }): ReactNode {
  const { t } = useApp();
  if (!outcome) return null;
  return outcome.ok ? <p className="page-intro" role="status">{t('computer.actionDone')}</p> : <p className="notice" role="alert">{t('computer.actionFailed', { reason: outcome.error })}</p>;
}

// ---- stop and approvals ----------------------------------------------------------------------------------------------------------------

function Safety(): ReactNode {
  const { request, t, num, dateTime } = useApp();
  const tick = useTicker(STATUS_POLL_MS, true);
  const status = useRemote(`desktop-status:${tick}`, () => request({ method: 'desktop.status' }), true, true);
  const command = useOwnerCommand(() => status.reload());
  const [asking, setAsking] = useState<'stop' | 'resume' | null>(null);
  const [reason, setReason] = useState('');
  const [deciding, setDeciding] = useState<{ approval: Approval; approve: boolean } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  if (status.error && !status.data) return <Failure error={status.error} />;
  if (!status.data) return <Loading />;
  const { stop, host, pendingApprovals, tiers, imageBudget } = status.data;
  const close = (): void => { setAsking(null); setDeciding(null); trigger.current?.focus(); };
  const confirmStop = async (): Promise<void> => { await command.run(reason.trim() ? { method: 'desktop-stop', reason: reason.trim() } : { method: 'desktop-stop' }); setAsking(null); setReason(''); };
  const confirmResume = async (): Promise<void> => { await command.run({ method: 'desktop-resume' }); setAsking(null); };
  const decide = async (): Promise<void> => {
    if (!deciding) return;
    await command.run({ method: deciding.approve ? 'desktop-approve' : 'desktop-deny', id: deciding.approval.id });
    setDeciding(null);
  };

  return (
    <div className="stack">
      {status.error ? <Failure error={status.error} /> : null}
      <div className="split">
        <section className="card" aria-labelledby="stop-title">
          <div className="detail-head">
            <h2 id="stop-title">{t('computer.stop')}</h2>
            {stop ? <Badge tone={stop.stopped ? 'bad' : 'ok'}>{t(stop.stopped ? 'computer.stopOn' : 'computer.stopOff')}</Badge> : null}
          </div>
          {!stop ? <p className="notice" role="note">{t('computer.notReported')}</p> : (
            <>
              <p className="page-intro">{t(stop.stopped ? 'computer.stopOnText' : 'computer.stopOffText')}</p>
              {stop.stopped ? (
                <dl className="kv">
                  {stop.at ? <><dt>{t('computer.since')}</dt><dd><time dateTime={stop.at}>{dateTime(stop.at)}</time></dd></> : null}
                  {stop.by ? <><dt>{t('computer.by')}</dt><dd className="ltr" lang="en">{stop.by}</dd></> : null}
                  {stop.reason ? <><dt>{t('computer.reason')}</dt><dd>{stop.reason}</dd></> : null}
                </dl>
              ) : null}
              {asking === 'stop' ? (
                <Confirm label={t('computer.stopButton')} text={t('computer.stopConfirm')} yes={t('computer.stopYes')} busy={command.busy} onYes={() => void confirmStop()} onNo={close} />
              ) : asking === 'resume' ? (
                <Confirm label={t('computer.resumeButton')} text={t('computer.resumeConfirm')} yes={t('computer.resumeYes')} busy={command.busy} onYes={() => void confirmResume()} onNo={close} />
              ) : stop.stopped ? (
                <div><button type="button" className="btn" ref={trigger} onClick={() => { command.clear(); setAsking('resume'); }}>{t('computer.resumeButton')}</button></div>
              ) : (
                <div className="stack">
                  <label htmlFor="stop-reason">{t('computer.reasonLabel', { n: num(MAX_STOP_REASON) })}</label>
                  <div className="row">
                    <input id="stop-reason" className="input wide" value={reason} maxLength={MAX_STOP_REASON} placeholder={t('computer.reasonPlaceholder')} onChange={(event) => setReason(event.target.value)} />
                    <button type="button" className="btn btn-danger" ref={trigger} onClick={() => { command.clear(); setAsking('stop'); }}>{t('computer.stopButton')}</button>
                  </div>
                </div>
              )}
              <p className="muted">{t('computer.ownerNote')}</p>
            </>
          )}
          <OutcomeLine outcome={command.outcome} />
        </section>

        <section className="card" aria-labelledby="host-title">
          <div className="detail-head">
            <h2 id="host-title">{t('computer.host')}</h2>
            <Badge tone={host.running ? 'ok' : 'idle'}>{t(host.running ? 'computer.hostRunning' : 'computer.hostStopped')}</Badge>
          </div>
          <dl className="kv">
            {host.pid !== null ? <><dt>{t('computer.pid')}</dt><dd className="ltr mono">{host.pid}</dd></> : null}
            {host.elevated !== null ? <><dt>{t('computer.elevated')}</dt><dd>{t(host.elevated ? 'computer.yes' : 'computer.no')}</dd></> : null}
            <dt>{t('computer.starts')}</dt><dd>{num(host.starts)}</dd>
            <dt>{t('computer.restarts')}</dt><dd>{num(host.restarts)}</dd>
            {host.lastStartupMs !== null ? <><dt>{t('computer.lastStartup')}</dt><dd>{t('computer.ms', { n: num(host.lastStartupMs) })}</dd></> : null}
            {host.lastError ? <><dt>{t('computer.lastError')}</dt><dd className="ltr" lang="en">{stripAnsi(host.lastError)}</dd></> : null}
            {imageBudget !== null ? <><dt>{t('computer.imageBudget')}</dt><dd>{t('computer.chars', { n: num(imageBudget) })}</dd></> : null}
            <dt>{t('computer.tiers')}</dt>
            <dd>{tiers.length === 0 ? t('common.dash') : <span className="chips">{tiers.map((item) => <span className="chip" key={item.app}><span className="ltr mono">{item.app}</span> · {tierText(t, item.tier)}</span>)}</span>}</dd>
          </dl>
          {host.running ? null : <p className="muted">{t('computer.hostIdleHint')}</p>}
        </section>
      </div>

      <section className="card" aria-labelledby="approvals-title">
        <h2 id="approvals-title">{t('computer.approvals')}</h2>
        <p className="page-intro">{t('computer.approvalsHint')}</p>
        {pendingApprovals === null ? <p className="notice" role="note">{t('computer.approvalsUnreported')}</p>
          : pendingApprovals.length === 0 ? <p className="page-intro">{t('computer.approvalsNone')}</p> : (
            <div className="table-wrap">
              <table className="table">
                <caption className="visually-hidden">{t('computer.approvals')}</caption>
                <thead><tr><th scope="col">{t('computer.colOperation')}</th><th scope="col">{t('computer.colDetail')}</th><th scope="col">{t('computer.colOrigin')}</th><th scope="col">{t('computer.colRequested')}</th><th scope="col">{t('computer.colId')}</th><th scope="col">{t('computer.colActions')}</th></tr></thead>
                <tbody>
                  {pendingApprovals.map((approval) => (
                    <tr key={approval.id} data-selected={deciding?.approval.id === approval.id}>
                      <th scope="row" className="ltr mono">{approval.action}</th>
                      <td className="ltr">{approval.detail}</td>
                      <td>{approval.origin === 'remote' ? t('computer.originRemote') : approval.origin === 'local' ? t('computer.originLocal') : approval.origin}</td>
                      <td><time dateTime={approval.createdAt}>{dateTime(approval.createdAt)}</time></td>
                      <td className="ltr mono" title={approval.id}>{approval.id.slice(0, 8)}</td>
                      <td>
                        <div className="row" role="group" aria-label={t('computer.decisionFor', { id: approval.id.slice(0, 8) })}>
                          <button type="button" className="btn" disabled={command.busy} onClick={(event) => { trigger.current = event.currentTarget; command.clear(); setDeciding({ approval, approve: true }); }}>{t('computer.approve')}</button>
                          <button type="button" className="btn btn-danger" disabled={command.busy} onClick={(event) => { trigger.current = event.currentTarget; command.clear(); setDeciding({ approval, approve: false }); }}>{t('computer.deny')}</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        {deciding ? (
          <Confirm label={t('computer.decisionFor', { id: deciding.approval.id.slice(0, 8) })} busy={command.busy} onYes={() => void decide()} onNo={close}
            text={t(deciding.approve ? 'computer.approveConfirm' : 'computer.denyConfirm', { action: deciding.approval.action, detail: deciding.approval.detail })}
            yes={t(deciding.approve ? 'computer.approveYes' : 'computer.denyYes')} />
        ) : null}
      </section>

      <div className="split">
        <section className="card" aria-labelledby="latency-title">
          <h2 id="latency-title">{t('computer.latency')}</h2>
          {host.actions.length === 0 ? <p className="page-intro">{t('computer.latencyEmpty')}</p> : (
            <div className="table-wrap">
              <table className="table">
                <caption className="visually-hidden">{t('computer.latency')}</caption>
                <thead><tr><th scope="col">{t('computer.colAction')}</th><th scope="col">{t('computer.colCount')}</th><th scope="col">{t('computer.colErrors')}</th><th scope="col">{t('computer.colP50')}</th><th scope="col">{t('computer.colP95')}</th><th scope="col">{t('computer.colMax')}</th></tr></thead>
                <tbody>
                  {host.actions.map((row) => (
                    <tr key={row.action}>
                      <th scope="row" className="ltr mono">{row.action}</th><td>{num(row.count)}</td><td>{num(row.errors)}</td>
                      {[row.p50Ms, row.p95Ms, row.maxMs].map((value, index) => <td key={index}>{value === null ? t('common.dash') : t('computer.ms', { n: num(value) })}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <section className="card" aria-labelledby="audit-title">
          <h2 id="audit-title">{t('computer.audit')}</h2>
          <p className="notice" role="note">{t('computer.auditText')}</p>
        </section>
      </div>
    </div>
  );
}

// ---- applications, windows, displays ---------------------------------------------------------------------------------------------------

type PictureState = { handle: number; window: AppWindow } & ({ status: 'loading' } | { status: 'ready'; picture: WindowPicture } | { status: 'error'; error: string });

function windowState(t: T, window: AppWindow): string {
  const parts = [window.minimized ? t('computer.minimized') : window.maximized ? t('computer.maximized') : t('computer.normal')];
  if (window.foreground) parts.push(t('computer.foreground'));
  if (window.owner !== null) parts.push(t('computer.dialogOf', { owner: window.owner }));
  return parts.join(' · ');
}

function Picture({ state, onClose }: { state: PictureState; onClose: () => void }): ReactNode {
  const { t } = useApp();
  return (
    <section className="card" aria-labelledby="picture-title" aria-live="polite">
      <div className="detail-head">
        <h2 id="picture-title">{t('computer.pictureOf', { handle: state.handle })}</h2>
        <button type="button" className="btn" onClick={onClose}>{t('computer.pictureClose')}</button>
      </div>
      {state.status === 'loading' ? <p className="page-intro" role="status">{t('computer.pictureLoading')}</p> : null}
      {state.status === 'error' ? <Failure error={state.error} /> : null}
      {state.status === 'ready' ? (
        <figure className="capture">
          {/* The source is built only from a validated PNG or JPEG and plain base64 (shared/desktop-api.ts); the page policy allows data: for images only. */}
          <img src={`data:${state.picture.mimeType};base64,${state.picture.data}`} width={state.picture.width || undefined} height={state.picture.height || undefined}
            alt={t('computer.pictureAlt', { app: state.window.app, title: state.window.title, width: state.picture.width, height: state.picture.height })} />
          <figcaption className="muted">
            <span className="ltr mono">{t('computer.pictureMeta', { width: state.picture.width, height: state.picture.height, id: state.picture.captureId ?? '—' })}</span>
            {state.picture.masked ? <span lang="en"> · {state.picture.masked}</span> : null}
          </figcaption>
        </figure>
      ) : null}
    </section>
  );
}

function Applications(): ReactNode {
  const { request, t, num } = useApp();
  const displays = useRemote('desktop-displays', () => request({ method: 'desktop.displays' }), true, true);
  const apps = useRemote('desktop-apps', () => request({ method: 'desktop.apps' }), true, true);
  const [picture, setPicture] = useState<PictureState | null>(null);
  const windows = apps.data?.apps.flatMap((app) => app.windows) ?? [];

  const take = (window: AppWindow): void => {
    setPicture({ handle: window.handle, window, status: 'loading' });
    void request({ method: 'desktop.capture', window: window.handle }).then((reply) => {
      setPicture((current) => (current?.handle !== window.handle ? current : reply.ok ? { handle: window.handle, window, status: 'ready', picture: reply.value } : { handle: window.handle, window, status: 'error', error: reply.error }));
    });
  };

  return (
    <div className="stack">
      <section className="card" aria-labelledby="apps-title">
        <div className="detail-head">
          <h2 id="apps-title" className="grow">{t('computer.apps')}</h2>
          <button type="button" className="btn" onClick={() => { displays.reload(); apps.reload(); }} disabled={apps.loading || displays.loading}>{t('common.refresh')}</button>
        </div>
        <p className="muted">{t('computer.appsHint')}</p>
        {apps.error ? <Failure error={apps.error} /> : null}
        {!apps.data && !apps.error ? <Loading /> : null}
        {apps.data && apps.data.apps.length === 0 ? <p className="page-intro">{t('computer.appsEmpty')}</p> : null}
        {apps.data && apps.data.apps.length > 0 ? (
          <div className="table-wrap">
            <table className="table">
              <caption className="visually-hidden">{t('computer.apps')}</caption>
              <thead><tr><th scope="col">{t('computer.colApp')}</th><th scope="col">{t('computer.colTier')}</th><th scope="col">{t('computer.colLaunch')}</th><th scope="col">{t('computer.colRunning')}</th><th scope="col">{t('computer.colWindows')}</th></tr></thead>
              <tbody>
                {apps.data.apps.map((app) => (
                  <tr key={app.app}>
                    <th scope="row" className="ltr mono">{app.app}</th><td>{tierText(t, app.tier)}</td>
                    <td className="ltr mono">{app.launchPath ?? <span className="muted">{t('computer.noLaunch')}</span>}</td>
                    <td>{num(app.running)}</td><td>{num(app.windows.length)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      <section className="card" aria-labelledby="windows-title">
        <h2 id="windows-title">{t('computer.windows')}</h2>
        {apps.data && windows.length === 0 ? <p className="page-intro">{t('computer.windowsEmpty')}</p> : null}
        {windows.length > 0 ? (
          <>
            <p className="muted">{t('computer.titleUntrusted')} {t('computer.pictureHint')}</p>
            <div className="table-wrap">
              <table className="table">
                <caption className="visually-hidden">{t('computer.windows')}</caption>
                <thead><tr><th scope="col">{t('computer.colTitle')}</th><th scope="col">{t('computer.colApp')}</th><th scope="col">{t('computer.colHandle')}</th><th scope="col">{t('computer.colState')}</th><th scope="col">{t('computer.colDisplay')}</th><th scope="col">{t('computer.colBounds')}</th><th scope="col"><span className="visually-hidden">{t('computer.picture')}</span></th></tr></thead>
                <tbody>
                  {windows.map((window) => (
                    <tr key={window.handle} data-selected={picture?.handle === window.handle}>
                      <th scope="row" dir="auto">{window.title || t('common.dash')}</th>
                      <td className="ltr mono">{window.app}</td><td className="ltr mono">{window.handle}</td><td>{windowState(t, window)}</td>
                      <td>{window.display === null ? t('common.dash') : num(window.display)}</td><td className="ltr mono">{rectText(window.bounds)}</td>
                      <td><button type="button" className="btn" disabled={window.minimized || picture?.status === 'loading'} aria-label={`${t('computer.picture')}: ${window.title || window.handle}`} onClick={() => take(window)}>{t('computer.picture')}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </section>
      {picture ? <Picture state={picture} onClose={() => setPicture(null)} /> : null}

      <section className="card" aria-labelledby="displays-title">
        <h2 id="displays-title">{t('computer.displays')}</h2>
        {displays.error ? <Failure error={displays.error} /> : null}
        {!displays.data && !displays.error ? <Loading /> : null}
        {displays.data && displays.data.displays.length === 0 ? <p className="page-intro">{t('computer.displaysEmpty')}</p> : null}
        {displays.data && displays.data.displays.length > 0 ? (
          <>
            <div className="table-wrap">
              <table className="table">
                <caption className="visually-hidden">{t('computer.displays')}</caption>
                <thead><tr><th scope="col">{t('computer.colDisplay')}</th><th scope="col">{t('computer.colName')}</th><th scope="col">{t('computer.colPrimary')}</th><th scope="col">{t('computer.colScale')}</th><th scope="col">{t('computer.colBounds')}</th><th scope="col">{t('computer.colWorkArea')}</th></tr></thead>
                <tbody>
                  {displays.data.displays.map((display) => (
                    <tr key={display.index}>
                      <th scope="row">{num(display.index)}</th><td className="ltr mono">{display.name || t('common.dash')}</td><td>{t(display.primary ? 'computer.yes' : 'computer.no')}</td>
                      <td>{display.scale === null ? t('common.dash') : `${num(Math.round(display.scale * 100))}%`}</td><td className="ltr mono">{rectText(display.bounds)}</td><td className="ltr mono">{rectText(display.workArea)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {displays.data.virtual ? <p className="muted">{t('computer.virtual')}: <span className="ltr mono">{rectText(displays.data.virtual)}</span></p> : null}
          </>
        ) : null}
      </section>
    </div>
  );
}

// ---- desktop tasks ---------------------------------------------------------------------------------------------------------------------

function TaskReport({ report }: { report: DesktopTaskReport }): ReactNode {
  const { t, num, dateTime } = useApp();
  return (
    <div className="stack">
      <div className="detail-head">
        <h3>{report.title || report.taskId.slice(0, 8)}</h3>
        <Badge tone={TASK_TONE[report.status] ?? 'idle'}>{taskStatus(t, report.status)}</Badge>
      </div>
      <dl className="kv">
        <dt>{t('tasks.id')}</dt><dd className="ltr mono">{report.taskId}</dd>
        <dt>{t('computer.colProgress')}</dt><dd>{t('computer.done', { done: num(report.done), total: num(report.total) })}</dd>
        <dt>{t('tasks.created')}</dt><dd><time dateTime={report.createdAt}>{dateTime(report.createdAt)}</time></dd>
        {report.finishedAt ? <><dt>{t('tasks.updated')}</dt><dd><time dateTime={report.finishedAt}>{dateTime(report.finishedAt)}</time></dd></> : null}
        {report.next ? <><dt>{t('computer.next')}</dt><dd lang="en" className="ltr">{report.next}</dd></> : null}
      </dl>
      {report.waitingFor ? <p className="notice" role="note">{t('computer.waitingFor', { id: report.waitingFor.approvalId.slice(0, 8), step: report.waitingFor.step ?? '—', tool: report.waitingFor.tool ?? '—', status: report.waitingFor.approvalStatus })}</p> : null}
      {report.error ? <pre className="code ltr">{stripAnsi(report.error)}</pre> : null}
      {report.untrusted ? <p className="notice" role="note">{t('common.untrusted')}</p> : null}
      <h4>{t('computer.steps')}</h4>
      <ol className="plain-list">
        {report.steps.map((step) => (
          <li key={step.index} className="stack">
            <div className="row">
              <strong className="ltr mono">{num(step.index)}. {step.tool}{step.id ? ` (${step.id})` : ''}</strong>
              <Badge tone={TASK_TONE[step.status] ?? 'idle'}>{taskStatus(t, step.status)}</Badge>
              {step.durationMs !== null ? <span className="muted">{t('computer.ms', { n: num(step.durationMs) })}</span> : null}
              {step.attempts > 1 ? <span className="muted">{t('computer.attempts', { n: num(step.attempts) })}</span> : null}
            </div>
            {step.error ? <pre className="code ltr">{stripAnsi(step.error)}</pre> : null}
            {step.expectations.length > 0 ? (
              <ul className="stack bare-list" aria-label={t('computer.expectations')}>
                {step.expectations.map((item) => (
                  <li key={item.index} className="row"><Badge tone={item.passed ? 'ok' : 'bad'}>{t(item.passed ? 'computer.passed' : 'computer.failed')}</Badge><span className="ltr" lang="en">{item.type}: {item.detail}</span></li>
                ))}
              </ul>
            ) : null}
            {step.evidence.length > 0 ? (
              <ul className="stack bare-list" aria-label={t('computer.evidence')}>
                {step.evidence.map((item, index) => <li key={index} className="ltr mono">{item.captureId ? t('computer.evidenceItem', { reason: item.reason, id: item.captureId }) : `${item.reason}: ${item.error ?? '—'}`}</li>)}
              </ul>
            ) : null}
            {step.auditIds.length > 0 ? <span className="muted ltr mono">{t('computer.auditIds', { ids: step.auditIds.join(', ') })}</span> : null}
            {step.result ? <pre className="code ltr" aria-label={t('computer.stepResult')}>{stripAnsi(step.result)}</pre> : null}
          </li>
        ))}
      </ol>
    </div>
  );
}

function DesktopTasks(): ReactNode {
  const { request, t, num, dateTime } = useApp();
  const list = useRemote('desktop-tasks', () => request({ method: 'desktop.tasks' }), true, true);
  const [selected, setSelected] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const report = useRemote(`desktop-task:${selected ?? ''}:${version}`, () => request({ method: 'desktop.task', id: selected! }), selected !== null);

  return (
    <div className="stack">
      <div className="toolbar"><p className="page-intro">{t('computer.tasksIntro')}</p><button type="button" className="btn" onClick={() => { list.reload(); setVersion((value) => value + 1); }} disabled={list.loading}>{t('common.refresh')}</button></div>
      <div className="split">
        <section className="card" aria-labelledby="dtasks-title">
          <h2 id="dtasks-title">{t('computer.sectionTasks')}</h2>
          {list.error ? <Failure error={list.error} /> : null}
          {!list.data && !list.error ? <Loading /> : null}
          {list.data && list.data.length === 0 ? <p className="page-intro">{t('computer.tasksEmpty')}</p> : null}
          {list.data && list.data.length > 0 ? (
            <div className="table-wrap">
              <table className="table">
                <caption className="visually-hidden">{t('computer.sectionTasks')}</caption>
                <thead><tr><th scope="col">{t('computer.colTitle')}</th><th scope="col">{t('computer.colStatus')}</th><th scope="col">{t('computer.colProgress')}</th><th scope="col">{t('tasks.colUpdated')}</th></tr></thead>
                <tbody>
                  {list.data.map((task) => (
                    <tr key={task.taskId} data-selected={selected === task.taskId}>
                      <th scope="row"><button type="button" className="row-button" aria-pressed={selected === task.taskId} onClick={() => setSelected(task.taskId)}>{task.title || task.taskId.slice(0, 8)}</button></th>
                      <td><Badge tone={TASK_TONE[task.status] ?? 'idle'}>{taskStatus(t, task.status)}</Badge></td>
                      <td>{t('computer.progress', { next: num(Math.min(task.nextStep, task.steps)), total: num(task.steps) })}</td>
                      <td><time dateTime={task.updatedAt}>{dateTime(task.updatedAt)}</time></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
        <section className="card" aria-labelledby="dtask-title" aria-live="polite">
          <h2 id="dtask-title">{t('computer.taskDetail')}</h2>
          {!selected ? <p className="page-intro">{t('computer.taskPick')}</p> : report.error ? <Failure error={report.error} /> : !report.data ? <Loading /> : <TaskReport report={report.data} />}
          {selected ? <p className="muted">{t('computer.reportNote')}</p> : null}
        </section>
      </div>
    </div>
  );
}

// ---- integration routes ----------------------------------------------------------------------------------------------------------------

function RouteDetail({ app }: { app: IntegrationApp }): ReactNode {
  const { t } = useApp();
  return (
    <div className="stack">
      <div className="detail-head"><h3>{app.name}</h3>{app.denied ? <Badge tone="bad">{t('computer.denied')}</Badge> : null}</div>
      {app.recommendation ? <p lang="en" className="ltr">{app.recommendation}</p> : null}
      <div className="table-wrap">
        <table className="table">
          <caption className="visually-hidden">{t('computer.routesOf', { name: app.name })}</caption>
          <thead><tr><th scope="col">{t('computer.colOrder')}</th><th scope="col">{t('computer.colRoute')}</th><th scope="col">{t('computer.colAvailable')}</th><th scope="col">{t('computer.colStatus')}</th><th scope="col">{t('computer.colTested')}</th></tr></thead>
          <tbody>
            {app.routes.map((route) => (
              <tr key={route.route}>
                <td>{route.order}</td>
                <th scope="row">{routeName(t, route.route)}{route.mechanism ? <div className="muted ltr" lang="en">{route.mechanism}</div> : null}</th>
                <td>{t(route.available ? 'computer.yes' : 'computer.no')}{route.availability ? <div className="muted ltr" lang="en">{route.availability}</div> : null}</td>
                <td><Badge tone={ROUTE_TONE[route.status]}>{t(`route.status.${route.status}`)}</Badge></td>
                <td className="ltr mono">{[...route.passed.map((part) => `✓ ${part}`), ...route.failed.map((part) => `✗ ${part}`)].join(', ') || t('common.dash')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {app.hubServers.length > 0 ? <p className="muted">{t('computer.hubLinked')}: <span className="ltr mono">{app.hubServers.join(', ')}</span></p> : null}
      {app.notes.map((note, index) => <p key={index} className="muted ltr" lang="en">{note}</p>)}
    </div>
  );
}

function Routes(): ReactNode {
  const { request, t, dateTime } = useApp();
  const [refresh, setRefresh] = useState(0);
  const report = useRemote(`desktop-integrations:${refresh}`, () => request(refresh > 0 ? { method: 'desktop.integrations', refresh: true } : { method: 'desktop.integrations' }), true, true);
  const [selected, setSelected] = useState<string | null>(null);
  const apps = report.data?.apps ?? [];
  const current = apps.find((app) => app.id === selected);

  return (
    <div className="stack">
      <div className="toolbar">
        <p className="page-intro">{t('computer.routesIntro')}</p>
        <button type="button" className="btn" onClick={() => setRefresh((value) => value + 1)} disabled={report.loading}>{t('computer.redetect')}</button>
      </div>
      {report.error ? <Failure error={report.error} /> : null}
      {!report.data && !report.error ? <Loading /> : null}
      {report.data ? (
        <>
          {report.data.notice ? <p className="notice ltr" role="note" lang="en">{report.data.notice}</p> : null}
          {report.data.desktopStopped ? <p className="notice" role="note">{t('computer.stoppedNote')}</p> : null}
          <div className="split">
            <section className="card" aria-labelledby="routes-title">
              <div className="detail-head">
                <h2 id="routes-title">{t('computer.sectionRoutes')}</h2>
                {report.data.checkedAt ? <span className="muted">{t('computer.checkedAt', { time: dateTime(report.data.checkedAt) })}</span> : null}
              </div>
              {apps.length === 0 ? <p className="page-intro">{t('computer.routesEmpty')}</p> : (
                <div className="table-wrap">
                  <table className="table">
                    <caption className="visually-hidden">{t('computer.sectionRoutes')}</caption>
                    <thead><tr><th scope="col">{t('computer.colApp')}</th><th scope="col">{t('computer.colInstalled')}</th><th scope="col">{t('computer.colRunning')}</th><th scope="col">{t('computer.colTiers')}</th><th scope="col">{t('computer.colRecommended')}</th></tr></thead>
                    <tbody>
                      {apps.map((app) => (
                        <tr key={app.id} data-selected={selected === app.id}>
                          <th scope="row"><button type="button" className="row-button" aria-pressed={selected === app.id} onClick={() => setSelected(app.id)}>{app.name}</button></th>
                          <td>{yesNo(t, app.installed)}</td><td>{yesNo(t, app.running)}</td>
                          <td>{tierText(t, app.localTier)} / {tierText(t, app.remoteTier)}</td>
                          <td>{app.recommended ? <span className="row">{routeName(t, app.recommended.route)}<Badge tone={ROUTE_TONE[app.recommended.status]}>{t(`route.status.${app.recommended.status}`)}</Badge></span> : <span className="muted">{t('computer.noRoute')}</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
            <section className="card" aria-labelledby="route-detail-title" aria-live="polite">
              <h2 id="route-detail-title">{t('computer.colRoute')}</h2>
              {current ? <RouteDetail app={current} /> : <p className="page-intro">{t('computer.routePick')}</p>}
            </section>
          </div>
        </>
      ) : null}
    </div>
  );
}

// ---- MCP hub health --------------------------------------------------------------------------------------------------------------------

function HubTable({ report }: { report: HubHealthReport }): ReactNode {
  const { t, num, dateTime } = useApp();
  if (report.servers.length === 0) return <p className="page-intro">{t('computer.hubEmpty')}</p>;
  return (
    <>
      {report.checkedAt ? <p className="muted">{t(report.cached ? 'computer.hubCached' : 'computer.hubFresh', { time: dateTime(report.checkedAt) })}</p> : null}
      <div className="table-wrap">
        <table className="table">
          <caption className="visually-hidden">{t('computer.sectionHub')}</caption>
          <thead><tr><th scope="col">{t('computer.colServer')}</th><th scope="col">{t('computer.colTransport')}</th><th scope="col">{t('computer.colReachable')}</th><th scope="col">{t('computer.colTools')}</th><th scope="col">{t('computer.colPermitted')}</th><th scope="col">{t('computer.colMissing')}</th><th scope="col">{t('computer.colLatency')}</th><th scope="col">{t('computer.lastError')}</th></tr></thead>
          <tbody>
            {report.servers.map((server) => (
              <tr key={server.name}>
                <th scope="row" className="ltr mono">{server.name}</th><td className="ltr">{server.transport}</td>
                <td><Badge tone={server.reachable ? 'ok' : 'bad'}>{t(server.reachable ? 'computer.reachable' : 'computer.unreachable')}</Badge></td>
                <td>{server.toolCount === null ? t('common.dash') : num(server.toolCount)}</td>
                <td>{server.permittedAdvertised === null ? t('common.dash') : num(server.permittedAdvertised)}</td>
                <td className="ltr mono">{server.missingTools.length ? server.missingTools.join(', ') : t('common.dash')}</td>
                <td>{server.latencyMs === null ? t('common.dash') : t('computer.ms', { n: num(server.latencyMs) })}{server.coldStart ? <div className="muted">{t('computer.coldStart')}</div> : null}</td>
                <td className="ltr" lang="en">{server.lastError ? stripAnsi(server.lastError) : t('common.dash')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {report.notes.map((note, index) => <p key={index} className="muted ltr" lang="en">{note}</p>)}
    </>
  );
}

function Hub(): ReactNode {
  const { request, t } = useApp();
  // Nothing is loaded until asked: the check connects (or starts) every hosted server that is not connected yet.
  const [asked, setAsked] = useState(0);
  const health = useRemote(`hub-health:${asked}`, () => request(asked > 1 ? { method: 'hub.health', refresh: true } : { method: 'hub.health' }), asked > 0, true);
  return (
    <section className="card" aria-labelledby="hub-title">
      <h2 id="hub-title">{t('computer.sectionHub')}</h2>
      <p className="page-intro">{t('computer.hubIntro')}</p>
      <div className="row">
        <button type="button" className="btn" onClick={() => setAsked((value) => value + 1)} disabled={health.loading}>{t(asked === 0 ? 'computer.hubCheck' : 'computer.hubRecheck')}</button>
        <span className="muted">{health.loading ? t('computer.hubChecking') : t('computer.hubHint')}</span>
      </div>
      {health.error ? <Failure error={health.error} /> : null}
      {health.data ? <HubTable report={health.data} /> : null}
    </section>
  );
}

// ---- screen ----------------------------------------------------------------------------------------------------------------------------

export function Computer(): ReactNode {
  const { state, t } = useApp();
  const [section, setSection] = useState<Section>('safety');
  if (state.link !== 'online') return <section className="card"><p className="notice" role="note">{t('common.notConnected')}</p></section>;
  return (
    <>
      <p className="page-intro">{t('computer.intro')}</p>
      <div className="toolbar">
        <Segmented<Section> legend={t('computer.sections')} value={section} onChange={setSection}
          options={[{ value: 'safety', label: t('computer.sectionSafety') }, { value: 'apps', label: t('computer.sectionApps') }, { value: 'tasks', label: t('computer.sectionTasks') },
            { value: 'routes', label: t('computer.sectionRoutes') }, { value: 'hub', label: t('computer.sectionHub') }]} />
      </div>
      {section === 'safety' ? <Safety /> : section === 'apps' ? <Applications /> : section === 'tasks' ? <DesktopTasks /> : section === 'routes' ? <Routes /> : <Hub />}
    </>
  );
}
