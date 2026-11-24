import { useMemo, useState, type ReactNode } from 'react';
import type { TaskSummary } from '../../shared/api';
import type { JobStatus } from '../../shared/contracts';
import { Badge, TASK_TONE } from '../components/Badge';
import { Mascot } from '../components/Mascot';
import { Segmented } from '../components/Segmented';
import { useApp } from '../state/app-state';
import { useRemote } from '../state/remote';
import { stripAnsi } from '../state/text';

type Filter = 'all' | 'active' | 'succeeded' | 'failed' | 'cancelled';

const matchesFilter = (task: TaskSummary, filter: Filter): boolean =>
  filter === 'all' || (filter === 'active' ? task.status === 'queued' || task.status === 'running' : task.status === filter);

function TaskDetail({ id, refreshKey }: { id: string; refreshKey: number }): ReactNode {
  const { request, t, num, dateTime } = useApp();
  const detail = useRemote(`task:${id}:${refreshKey}`, () => request({ method: 'tasks.detail', id }), true);
  const [confirming, setConfirming] = useState(false);
  const [outcome, setOutcome] = useState<'requested' | 'refused' | null>(null);
  const [busy, setBusy] = useState(false);

  if (detail.error) return <p className="notice" role="alert">{t('common.error')} {detail.error}</p>;
  if (!detail.data) return <p className="page-intro" role="status">{t('common.loading')}</p>;
  const { task, result, resultError, untrusted } = detail.data;
  const active = task.status === 'queued' || task.status === 'running';

  const cancel = (): void => {
    setBusy(true);
    void request({ method: 'tasks.cancel', id }).then((reply) => {
      setOutcome(reply.ok && reply.value.cancelled ? 'requested' : 'refused');
      setConfirming(false); setBusy(false); detail.reload();
    });
  };

  return (
    <div className="stack">
      <div className="detail-head">
        <h3 className="ltr">{task.kind}</h3>
        <Badge tone={TASK_TONE[task.status]}>{t(`status.${task.status}`)}</Badge>
        {task.cancelRequested && active ? <Badge tone="warn">{t('tasks.cancelRequested')}</Badge> : null}
      </div>
      <dl className="kv">
        <dt>{t('tasks.id')}</dt><dd className="ltr mono">{task.id}</dd>
        <dt>{t('tasks.colOrigin')}</dt><dd>{t(task.origin === 'local' ? 'origin.local' : 'origin.remote')}</dd>
        <dt>{t('tasks.source')}</dt><dd className="ltr mono">{task.source || t('common.dash')}</dd>
        {task.destination ? <><dt>{t('tasks.destination')}</dt><dd className="ltr mono">{task.destination}</dd></> : null}
        {task.engine ? <><dt>{t('tasks.engine')}</dt><dd className="ltr">{task.engine}</dd></> : null}
        {task.expectedSha256 ? <><dt>{t('tasks.checksum')}</dt><dd className="ltr mono">{task.expectedSha256}</dd></> : null}
        <dt>{t('tasks.attempts')}</dt><dd>{num(task.attempts)}</dd>
        <dt>{t('tasks.created')}</dt><dd><time dateTime={task.createdAt}>{dateTime(task.createdAt)}</time></dd>
        <dt>{t('tasks.updated')}</dt><dd><time dateTime={task.updatedAt}>{dateTime(task.updatedAt)}</time></dd>
      </dl>
      {untrusted ? <p className="notice" role="note">{t('common.untrusted')}</p> : null}
      {resultError ?? task.error ? (<><h4>{t('tasks.error')}</h4><pre className="code ltr">{stripAnsi(String(resultError ?? task.error))}</pre></>) : null}
      <h4>{t('tasks.result')}</h4>
      {result === null || result === undefined ? <p className="page-intro">{t('tasks.noResult')}</p> : <pre className="code ltr">{stripAnsi(typeof result === 'string' ? result : JSON.stringify(result, null, 2))}</pre>}

      {active ? (
        confirming ? (
          <div className="confirm" role="alertdialog" aria-label={t('tasks.cancel')}>
            <p>{t('tasks.cancelConfirm')}</p>
            <div className="row">
              <button type="button" className="btn btn-danger" onClick={cancel} disabled={busy}>{t('tasks.cancelYes')}</button>
              <button type="button" className="btn" onClick={() => setConfirming(false)} disabled={busy}>{t('tasks.cancelKeep')}</button>
            </div>
          </div>
        ) : <div><button type="button" className="btn btn-danger" onClick={() => setConfirming(true)}>{t('tasks.cancel')}</button></div>
      ) : null}
      {outcome ? <p className="notice" role="status">{t(outcome === 'requested' ? 'tasks.cancelDone' : 'tasks.cancelFailed')}</p> : null}
    </div>
  );
}

export function Tasks(): ReactNode {
  const { state, feed, request, t, num, dateTime } = useApp();
  const online = state.link === 'online';
  const lastTaskSeq = useMemo(() => [...feed].reverse().find(({ event }) => event.type.startsWith('task.'))?.seq ?? 0, [feed]);
  const list = useRemote(`tasks:${lastTaskSeq}`, () => request({ method: 'tasks.list' }), online, true);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);

  const all = useMemo(() => list.data ?? [], [list.data]);
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return all.filter((task) => matchesFilter(task, filter) && (!needle || `${task.kind} ${task.id} ${task.source}`.toLowerCase().includes(needle)));
  }, [all, filter, query]);

  if (!online) return <section className="card"><p className="notice" role="note">{t('common.notConnected')}</p></section>;

  return (
    <>
      <p className="page-intro">{t('tasks.intro')}</p>
      <div className="toolbar">
        <Segmented<Filter> legend={t('tasks.filter')} value={filter} onChange={setFilter}
          options={[{ value: 'all', label: t('tasks.filterAll') }, { value: 'active', label: t('tasks.filterActive') }, { value: 'succeeded', label: t('status.succeeded') },
            { value: 'failed', label: t('status.failed') }, { value: 'cancelled', label: t('status.cancelled') }]} />
        <div className="row">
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
          {list.data !== undefined && all.length === 0 ? (
            <div className="empty"><Mascot pose="mascot" enter="none" loop="float" /><h2>{t('tasks.empty')}</h2><p>{t('tasks.emptyText')}</p></div>
          ) : null}
          {all.length > 0 ? (
            <>
              <p className="page-intro">{t('tasks.count', { shown: num(shown.length), total: num(all.length) })}</p>
              {shown.length === 0 ? <p className="page-intro">{t('tasks.noMatch')}</p> : (
                <div className="table-wrap">
                  <table className="table">
                    <caption className="visually-hidden">{t('tasks.list')}</caption>
                    <thead><tr><th scope="col">{t('tasks.colKind')}</th><th scope="col">{t('tasks.colStatus')}</th><th scope="col">{t('tasks.colOrigin')}</th><th scope="col">{t('tasks.colUpdated')}</th></tr></thead>
                    <tbody>
                      {shown.map((task) => (
                        <tr key={task.id} data-selected={selected === task.id}>
                          <th scope="row"><button type="button" className="row-button ltr" aria-pressed={selected === task.id} onClick={() => setSelected(task.id)}>{task.kind}<span className="mono muted"> {task.id.slice(0, 8)}</span></button></th>
                          <td><Badge tone={TASK_TONE[task.status as JobStatus]}>{t(`status.${task.status}`)}</Badge></td>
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

        <section className="card" aria-labelledby="task-detail-title" aria-live="polite">
          <h2 id="task-detail-title">{t('tasks.detail')}</h2>
          {selected ? <TaskDetail id={selected} refreshKey={lastTaskSeq} /> : <p className="page-intro">{t('tasks.pick')}</p>}
        </section>
      </div>
    </>
  );
}
