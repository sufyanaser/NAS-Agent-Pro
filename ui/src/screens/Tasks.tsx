import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { TaskSummary } from '../../shared/api';
import { StatusBadge } from '../components/Badge';
import { ConfirmButton } from '../components/Confirm';
import { Empty } from '../components/Empty';
import { Segmented } from '../components/Segmented';
import { hashParam } from '../shell/routes';
import { useApp } from '../state/app-state';
import { kindName } from '../state/labels';
import { useRemote } from '../state/remote';
import { useTaskEventKey } from '../state/task-events';
import { stripAnsi } from '../state/text';
import { useDetailFocus } from '../state/visibility';
import { ExecutionLog } from './ExecutionLog';

type Filter = 'all' | 'active' | 'succeeded' | 'failed' | 'cancelled';
const FILTERS: readonly Filter[] = ['all', 'active', 'succeeded', 'failed', 'cancelled'];
const matchesFilter = (task: TaskSummary, filter: Filter): boolean =>
  filter === 'all' || (filter === 'active' ? task.status === 'queued' || task.status === 'running' : task.status === filter);

function TaskDetail({ id, refreshKey }: { id: string; refreshKey: number }): ReactNode {
  const { request, t, num, dateTime } = useApp();
  // Kept on screen while it refreshes after a task event; a new selection mounts a new detail (keyed by id), so no other task shows.
  const detail = useRemote(`task:${id}:${refreshKey}`, () => request({ method: 'tasks.detail', id }), true, true);
  const [outcome, setOutcome] = useState<'requested' | 'refused' | null>(null);
  const [busy, setBusy] = useState(false);

  if (detail.error && !detail.data) return <p className="notice" role="alert">{t('common.error')} {detail.error}</p>;
  if (!detail.data) return <p className="page-intro" role="status">{t('common.loading')}</p>;
  const { task, result, resultError, untrusted } = detail.data;
  const active = task.status === 'queued' || task.status === 'running';

  const cancel = (): void => {
    setBusy(true);
    void request({ method: 'tasks.cancel', id }).then((reply) => {
      setOutcome(reply.ok && reply.value.cancelled ? 'requested' : 'refused');
      setBusy(false); detail.reload();
    });
  };

  return (
    <div className="stack">
      {detail.error ? <p className="notice" role="alert">{t('common.error')} {detail.error}</p> : null}
      <div className="detail-head">
        <h3>{kindName(t, task.kind)}</h3>
        <StatusBadge status={task.status}>{t(`status.${task.status}`)}</StatusBadge>
        {task.cancelRequested && active ? <StatusBadge status="halted">{t('tasks.cancelRequested')}</StatusBadge> : null}
      </div>
      <dl className="kv">
        <dt>{t('tasks.id')}</dt><dd><bdi className="ltr mono">{task.id}</bdi></dd>
        <dt>{t('tasks.kindId')}</dt><dd><bdi className="ltr mono">{task.kind}</bdi></dd>
        <dt>{t('tasks.colOrigin')}</dt><dd>{t(task.origin === 'local' ? 'origin.local' : 'origin.remote')}</dd>
        <dt>{t('tasks.source')}</dt><dd>{task.source ? <bdi className="ltr mono">{task.source}</bdi> : t('common.dash')}</dd>
        {task.destination ? <><dt>{t('tasks.destination')}</dt><dd><bdi className="ltr mono">{task.destination}</bdi></dd></> : null}
        {task.engine ? <><dt>{t('tasks.engine')}</dt><dd><bdi className="ltr">{task.engine}</bdi></dd></> : null}
        {task.expectedSha256 ? <><dt>{t('tasks.checksum')}</dt><dd><bdi className="ltr mono">{task.expectedSha256}</bdi></dd></> : null}
        <dt>{t('tasks.attempts')}</dt><dd>{num(task.attempts)}</dd>
        <dt>{t('tasks.created')}</dt><dd><time dateTime={task.createdAt}>{dateTime(task.createdAt)}</time></dd>
        <dt>{t('tasks.updated')}</dt><dd><time dateTime={task.updatedAt}>{dateTime(task.updatedAt)}</time></dd>
      </dl>
      {untrusted ? <p className="notice" role="note">{t('common.untrusted')}</p> : null}
      {resultError ?? task.error ? (<><h4>{t('tasks.error')}</h4><pre className="code ltr">{stripAnsi(String(resultError ?? task.error))}</pre></>) : null}
      <h4>{t('tasks.result')}</h4>
      {result === null || result === undefined ? <p className="muted">{t('tasks.noResult')}</p> : <pre className="code ltr">{stripAnsi(typeof result === 'string' ? result : JSON.stringify(result, null, 2))}</pre>}

      {active ? <div><ConfirmButton label={t('tasks.cancel')} question={t('tasks.cancelConfirm')} yes={t('tasks.cancelYes')} busy={busy} onConfirm={cancel} /></div> : null}
      {outcome ? <p className="notice" role={outcome === 'requested' ? 'status' : 'alert'} data-tone={outcome === 'requested' ? 'ok' : undefined}>{t(outcome === 'requested' ? 'tasks.cancelDone' : 'tasks.cancelFailed')}</p> : null}
    </div>
  );
}

type View = 'log' | 'queue';

/** The Tasks screen: the execution log (what conversations ran on this PC) first, and the daemon's task queue beside it. */
export function Tasks(): ReactNode {
  const { t } = useApp();
  // A link with a status filter (#/tasks?status=failed) or ?view=queue opens the queue.
  const [view, setView] = useState<View>(() => (hashParam(window.location.hash, 'view') === 'queue' || hashParam(window.location.hash, 'status') ? 'queue' : 'log'));
  return (
    <>
      <div className="toolbar">
        <Segmented<View> legend={t('execlog.viewLegend')} value={view} onChange={setView} options={[{ value: 'log', label: t('execlog.viewLog') }, { value: 'queue', label: t('execlog.viewQueue') }]} />
      </div>
      {view === 'log' ? <ExecutionLog /> : <TaskQueue />}
    </>
  );
}

function TaskQueue(): ReactNode {
  const { state, request, t, num, dateTime } = useApp();
  const online = state.link === 'online';
  const taskKey = useTaskEventKey();
  const list = useRemote(`tasks:${taskKey}`, () => request({ method: 'tasks.list' }), online, true);
  // The Overview links here with a filter (#/tasks?status=failed).
  const [filter, setFilter] = useState<Filter>(() => {
    const wanted = hashParam(window.location.hash, 'status');
    return (FILTERS as readonly string[]).includes(wanted ?? '') ? (wanted as Filter) : 'all';
  });
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  useDetailFocus(detailHeading, selected);

  const all = useMemo(() => list.data ?? [], [list.data]);
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return all.filter((task) => matchesFilter(task, filter) && (!needle || `${task.kind} ${kindName(t, task.kind)} ${task.id} ${task.source}`.toLowerCase().includes(needle)));
  }, [all, filter, query, t]);

  if (!online) return <section className="card"><p className="notice" role="note">{t('common.notConnected')}</p></section>;

  return (
    <>
      <p className="page-intro">{t('tasks.intro')}</p>
      <div className="toolbar">
        <Segmented<Filter> legend={t('tasks.filter')} value={filter} onChange={setFilter}
          options={[{ value: 'all', label: t('tasks.filterAll') }, { value: 'active', label: t('tasks.filterActive') }, { value: 'succeeded', label: t('status.succeeded') },
            { value: 'failed', label: t('status.failed') }, { value: 'cancelled', label: t('status.cancelled') }]} />
        <div className="row grow toolbar-end">
          <label className="visually-hidden" htmlFor="task-search">{t('tasks.search')}</label>
          <input id="task-search" className="input" type="search" value={query} placeholder={t('tasks.searchPlaceholder')} onChange={(event) => setQuery(event.target.value)} />
          <button type="button" className="btn" onClick={list.reload} disabled={list.loading}>{t('common.refresh')}</button>
        </div>
      </div>

      {list.error ? <p className="notice" role="alert">{t('common.error')} {list.error}</p> : null}

      <div className="split">
        <section className="card" aria-labelledby="task-list-title">
          <h2 id="task-list-title">{t('tasks.list')}</h2>
          {list.data === undefined && !list.error ? <p className="page-intro" role="status">{t('common.loading')}</p> : null}
          {list.data !== undefined && all.length === 0 ? <Empty compact title={t('tasks.empty')} text={t('tasks.emptyText')} /> : null}
          {all.length > 0 ? (
            <>
              <p className="muted">{t('tasks.count', { shown: num(shown.length), total: num(all.length) })}</p>
              {shown.length === 0 ? <Empty compact title={t('tasks.noMatch')} /> : (
                <div className="table-wrap">
                  <table className="table">
                    <caption className="visually-hidden">{t('tasks.list')}</caption>
                    <thead><tr><th scope="col">{t('tasks.colKind')}</th><th scope="col">{t('tasks.colStatus')}</th><th scope="col">{t('tasks.colOrigin')}</th><th scope="col">{t('tasks.colUpdated')}</th></tr></thead>
                    <tbody>
                      {shown.map((task) => (
                        <tr key={task.id} data-selected={selected === task.id}>
                          <th scope="row"><button type="button" className="row-button" aria-pressed={selected === task.id} onClick={() => setSelected(task.id)}>{kindName(t, task.kind)} <bdi className="ltr mono muted">{task.id.slice(0, 8)}</bdi></button></th>
                          <td><StatusBadge status={task.status}>{t(`status.${task.status}`)}</StatusBadge></td>
                          <td>{t(task.origin === 'local' ? 'origin.local' : 'origin.remote')}</td>
                          <td><time dateTime={task.updatedAt}>{dateTime(task.updatedAt)}</time></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          ) : null}
        </section>

        <section className="card detail-pane" aria-labelledby="task-detail-title">
          <h2 id="task-detail-title" ref={detailHeading} tabIndex={-1}>{t('tasks.detail')}</h2>
          {selected ? <TaskDetail key={selected} id={selected} refreshKey={taskKey} /> : <p className="muted">{t('tasks.pick')}</p>}
        </section>
      </div>
    </>
  );
}
