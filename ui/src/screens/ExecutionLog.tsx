import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ActivityItem, ActivitySession } from '../../shared/api-workbench';
import type { Approval } from '../../shared/desktop-api';
import { StatusBadge } from '../components/Badge';
import { ConfirmButton } from '../components/Confirm';
import { Empty } from '../components/Empty';
import { Segmented } from '../components/Segmented';
import type { MessageKey } from '../i18n';
import { useApp } from '../state/app-state';
import { useDebounced, useRemote } from '../state/remote';
import { stripAnsi } from '../state/text';
import { useDetailFocus } from '../state/visibility';

type Filter = 'all' | 'commands' | 'files' | 'failed';
const FAILED = new Set(['failed', 'timeout', 'interrupted']);
const STATUSES = new Set(['running', 'succeeded', 'failed', 'timeout', 'cancelled', 'interrupted', 'done', 'undone']);
/** How often the log and the waiting approvals are read again when no event announced a change. */
export const LOG_POLL_MS = 15_000;
/** The daemon adds this to an approval request whose approval also covers later scripts of the same kind (src/sessions.ts). */
const STANDING_MARK = 'approving also allows later scripts of this kind';

const matches = (item: ActivityItem, filter: Filter): boolean =>
  filter === 'all' || (filter === 'commands' ? item.kind === 'run' : filter === 'files' ? item.kind === 'change' : FAILED.has(item.status));
/** The last part of a folder path: what the owner recognises a workspace by. */
export const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

function useStatusName(): (status: string) => string {
  const { t } = useApp();
  return (status) => (STATUSES.has(status) ? t(`execlog.status.${status}` as MessageKey) : status);
}

/** The latest run or approval event, settled: the log reads again when a command starts or ends, or a request arrives. */
function useRunEventKey(): number {
  const { feed } = useApp();
  const last = useMemo(() => [...feed].reverse().find(({ event }) => event.type === 'run.started' || event.type === 'run.finished' || event.type === 'approval.requested')?.seq ?? 0, [feed]);
  return useDebounced(last, 500);
}

function useTick(ms: number): number {
  const [tick, setTick] = useState(0);
  useEffect(() => { const timer = setInterval(() => setTick((value) => value + 1), ms); return () => clearInterval(timer); }, [ms]);
  return tick;
}

function Waiting({ pending, onChanged }: { pending: Approval[]; onChanged: () => void }): ReactNode {
  const { bridge, t, num, dateTime } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const decide = async (id: string, approve: boolean): Promise<void> => {
    setBusy(id); setError(null);
    const reply = bridge ? await bridge.control({ method: approve ? 'desktop-approve' : 'desktop-deny', id }) : { ok: false as const, error: t('common.noBridge') };
    if (!reply.ok) setError(reply.error);
    setBusy(null); onChanged();
  };
  return (
    <section className="card" aria-labelledby="execlog-waiting-title">
      <h2 id="execlog-waiting-title">{t('execlog.waiting', { count: num(pending.length) })}</h2>
      <p className="muted">{t('execlog.waitingHint')}</p>
      {pending.map((approval) => (
        <div className="stack" key={approval.id}>
          <p><bdi className="ltr mono">{approval.action}</bdi> · {t(approval.origin === 'remote' ? 'origin.remote' : 'origin.local')} · <time dateTime={approval.createdAt}>{dateTime(approval.createdAt)}</time></p>
          <pre className="code ltr">{approval.detail}</pre>
          {approval.detail.includes(STANDING_MARK) ? <p className="notice" role="note">{t('execlog.standing')}</p> : null}
          <div className="row" role="group" aria-label={t('execlog.decision', { id: approval.id.slice(0, 8) })}>
            <button type="button" className="btn" disabled={busy !== null} onClick={() => void decide(approval.id, true)}>{t('execlog.approve')}</button>
            <button type="button" className="btn btn-danger" disabled={busy !== null} onClick={() => void decide(approval.id, false)}>{t('execlog.deny')}</button>
          </div>
        </div>
      ))}
      {error ? <p className="notice" role="alert">{t('execlog.decisionFailed', { reason: error })}</p> : null}
    </section>
  );
}

function RunDetail({ id, refreshKey }: { id: string; refreshKey: number }): ReactNode {
  const { request, t, num, dateTime } = useApp();
  const statusName = useStatusName();
  const detail = useRemote(`activity-run:${id}:${refreshKey}`, () => request({ method: 'activity.run', runId: id }), true, true);
  if (detail.error && !detail.data) return <p className="notice" role="alert">{t('common.error')} {detail.error}</p>;
  if (!detail.data) return <p className="page-intro" role="status">{t('common.loading')}</p>;
  const run = detail.data;
  const seconds = run.finishedAt ? Math.max(0, Math.round((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 100) / 10) : null;
  const what = run.args.join(' ');
  return (
    <div className="stack">
      <div className="detail-head">
        <h3><bdi className="ltr mono">{run.command}</bdi></h3>
        <StatusBadge status={run.status}>{statusName(run.status)}</StatusBadge>
      </div>
      <dl className="kv">
        <dt>{t('execlog.folder')}</dt><dd><bdi className="ltr mono">{run.workspace}</bdi></dd>
        <dt>{t('tasks.colOrigin')}</dt><dd>{t(run.origin === 'local' ? 'origin.local' : 'origin.remote')}</dd>
        <dt>{t('execlog.exitCode')}</dt><dd>{run.exitCode === null ? t('common.dash') : <bdi className="ltr mono">{run.exitCode}</bdi>}</dd>
        <dt>{t('execlog.started')}</dt><dd><time dateTime={run.startedAt}>{dateTime(run.startedAt)}</time></dd>
        <dt>{t('execlog.duration')}</dt><dd>{seconds === null ? t('execlog.stillRunning') : t('execlog.seconds', { seconds: num(seconds) })}</dd>
        <dt>{t('execlog.runId')}</dt><dd><bdi className="ltr mono">{run.id}</bdi></dd>
      </dl>
      <h4>{t(run.command === 'shell' ? 'execlog.script' : 'execlog.arguments')}</h4>
      {what ? <pre className="code ltr">{what}</pre> : <p className="muted">{t('execlog.noArguments')}</p>}
      <h4>{t('execlog.output')}</h4>
      <p className="notice" role="note">{t('common.untrusted')}</p>
      {run.output ? <pre className="code ltr">{stripAnsi(run.output)}</pre> : <p className="muted">{t('execlog.noOutput')}</p>}
      <h4>{t('execlog.changes')}</h4>
      {run.changes.length === 0 ? <p className="muted">{t(run.command === 'shell' ? 'execlog.noChangesShell' : 'execlog.noChanges')}</p> : (
        <ul>{run.changes.map((change) => <li key={change.seq}><bdi className="ltr mono">{change.op} {change.path}</bdi>{change.undone ? ` (${t('execlog.status.undone')})` : ''}</li>)}</ul>
      )}
    </div>
  );
}

function ChangeDetail({ item }: { item: ActivityItem }): ReactNode {
  const { t, dateTime } = useApp();
  const statusName = useStatusName();
  return (
    <div className="stack">
      <div className="detail-head"><h3><bdi className="ltr mono">{item.title}</bdi></h3><StatusBadge status={item.status}>{statusName(item.status)}</StatusBadge></div>
      <dl className="kv">
        <dt>{t('execlog.file')}</dt><dd><bdi className="ltr mono">{item.detail}</bdi></dd>
        <dt>{t('execlog.folder')}</dt><dd><bdi className="ltr mono">{item.workspace}</bdi></dd>
        <dt>{t('tasks.colOrigin')}</dt><dd>{t(item.origin === 'local' ? 'origin.local' : 'origin.remote')}</dd>
        <dt>{t('execlog.started')}</dt><dd><time dateTime={item.at}>{dateTime(item.at)}</time></dd>
      </dl>
      <p className="muted">{t('execlog.changeHint')}</p>
    </div>
  );
}

function Sessions({ sessions, onChanged }: { sessions: ActivitySession[]; onChanged: () => void }): ReactNode {
  const { request, t, num, dateTime } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const close = (id: string): void => {
    setBusy(id); setError(null);
    void request({ method: 'activity.close', sessionId: id }).then((reply) => { if (!reply.ok) setError(reply.error); setBusy(null); onChanged(); });
  };
  return (
    <section className="card" aria-labelledby="execlog-sessions-title">
      <h2 id="execlog-sessions-title">{t('execlog.sessions', { count: num(sessions.length) })}</h2>
      <p className="muted">{t('execlog.sessionsHint')}</p>
      {sessions.length === 0 ? <Empty compact title={t('execlog.sessionsNone')} /> : (
        <div className="table-wrap">
          <table className="table">
            <caption className="visually-hidden">{t('execlog.sessions', { count: num(sessions.length) })}</caption>
            <thead><tr><th scope="col">{t('execlog.folder')}</th><th scope="col">{t('tasks.colOrigin')}</th><th scope="col">{t('execlog.colWork')}</th><th scope="col">{t('tasks.colUpdated')}</th><th scope="col">{t('execlog.colAction')}</th></tr></thead>
            <tbody>
              {sessions.map((session) => (
                <tr key={session.id}>
                  <th scope="row" title={session.workspace}><bdi className="ltr mono">{folderName(session.workspace)}</bdi>{session.label ? <span className="muted"> · {session.label}</span> : null}</th>
                  <td>{t(session.origin === 'local' ? 'origin.local' : 'origin.remote')}</td>
                  <td>{t('execlog.sessionWork', { runs: num(session.runCount), changes: num(session.changeCount) })}</td>
                  <td><time dateTime={session.updatedAt}>{dateTime(session.updatedAt)}</time></td>
                  <td><ConfirmButton label={t('execlog.close')} question={t('execlog.closeConfirm')} yes={t('execlog.closeYes')} busy={busy === session.id} onConfirm={() => close(session.id)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {error ? <p className="notice" role="alert">{t('execlog.closeFailed', { reason: error })}</p> : null}
    </section>
  );
}

/** What every connection did on this PC: command runs and file changes, the requests waiting for the owner, and the open sessions. */
export function ExecutionLog(): ReactNode {
  const { state, request, t, num, dateTime } = useApp();
  const statusName = useStatusName();
  const online = state.link === 'online';
  const eventKey = useRunEventKey();
  const tick = useTick(LOG_POLL_MS);
  const log = useRemote(`activity:${eventKey}:${tick}`, () => request({ method: 'activity.list' }), online, true);
  const desktop = useRemote(`activity-approvals:${eventKey}:${tick}`, () => request({ method: 'desktop.status' }), online, true);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useDetailFocus(heading, selected);

  const all = useMemo(() => log.data?.items ?? [], [log.data]);
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return all.filter((item) => matches(item, filter) && (!needle || `${item.title} ${item.detail} ${item.workspace} ${item.id}`.toLowerCase().includes(needle)));
  }, [all, filter, query]);
  const picked = selected ? all.find((item) => item.id === selected) ?? null : null;
  const pending = desktop.data?.pendingApprovals ?? [];
  const reload = (): void => { log.reload(); desktop.reload(); };

  if (!online) return <section className="card"><p className="notice" role="note">{t('common.notConnected')}</p></section>;

  return (
    <>
      <p className="page-intro">{t('execlog.intro')}</p>
      {pending.length > 0 ? <Waiting pending={pending} onChanged={reload} /> : null}
      <div className="toolbar">
        <Segmented<Filter> legend={t('execlog.filter')} value={filter} onChange={setFilter}
          options={[{ value: 'all', label: t('tasks.filterAll') }, { value: 'commands', label: t('execlog.filterCommands') }, { value: 'files', label: t('execlog.filterFiles') }, { value: 'failed', label: t('execlog.filterFailed') }]} />
        <div className="row grow toolbar-end">
          <label className="visually-hidden" htmlFor="execlog-search">{t('execlog.search')}</label>
          <input id="execlog-search" className="input" type="search" value={query} placeholder={t('execlog.searchPlaceholder')} onChange={(event) => setQuery(event.target.value)} />
          <button type="button" className="btn" onClick={reload} disabled={log.loading}>{t('common.refresh')}</button>
        </div>
      </div>
      {log.error ? <p className="notice" role="alert">{t('common.error')} {log.error}</p> : null}

      <div className="split">
        <section className="card" aria-labelledby="execlog-list-title">
          <h2 id="execlog-list-title">{t('execlog.list')}</h2>
          {log.data === undefined && !log.error ? <p className="page-intro" role="status">{t('common.loading')}</p> : null}
          {log.data !== undefined && all.length === 0 ? <Empty compact title={t('execlog.empty')} text={t('execlog.emptyText')} /> : null}
          {all.length > 0 ? (
            <>
              <p className="muted">{t('tasks.count', { shown: num(shown.length), total: num(all.length) })}</p>
              {shown.length === 0 ? <Empty compact title={t('execlog.noMatch')} /> : (
                <div className="table-wrap">
                  <table className="table">
                    <caption className="visually-hidden">{t('execlog.list')}</caption>
                    <thead><tr><th scope="col">{t('execlog.colOperation')}</th><th scope="col">{t('tasks.colStatus')}</th><th scope="col">{t('tasks.colOrigin')}</th><th scope="col">{t('execlog.folder')}</th><th scope="col">{t('execlog.colTime')}</th></tr></thead>
                    <tbody>
                      {shown.map((item) => (
                        <tr key={item.id} data-selected={selected === item.id}>
                          <th scope="row">
                            <button type="button" className="row-button" aria-pressed={selected === item.id} onClick={() => setSelected(item.id)}>
                              {t(item.kind === 'run' ? (item.title === 'shell' ? 'execlog.kindShell' : 'execlog.kindCommand') : 'execlog.kindChange')} <bdi className="ltr mono muted">{item.title === 'shell' ? '' : `${item.title} `}{item.detail.slice(0, 60)}</bdi>
                            </button>
                          </th>
                          <td><StatusBadge status={item.status}>{statusName(item.status)}</StatusBadge></td>
                          <td>{t(item.origin === 'local' ? 'origin.local' : 'origin.remote')}</td>
                          <td title={item.workspace}><bdi className="ltr mono">{folderName(item.workspace)}</bdi></td>
                          <td><time dateTime={item.at}>{dateTime(item.at)}</time></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          ) : null}
        </section>

        <section className="card detail-pane" aria-labelledby="execlog-detail-title">
          <h2 id="execlog-detail-title" ref={heading} tabIndex={-1}>{t('execlog.detail')}</h2>
          {!picked ? <p className="muted">{t('execlog.pick')}</p> : picked.kind === 'run' ? <RunDetail key={picked.id} id={picked.id} refreshKey={eventKey} /> : <ChangeDetail item={picked} />}
        </section>
      </div>

      <Sessions sessions={log.data?.sessions ?? []} onChanged={reload} />
    </>
  );
}
