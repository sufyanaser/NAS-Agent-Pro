import { useState, type ReactNode } from 'react';
import type { NoteSummary, WorkItem, WorkStatus } from '../../shared/api';
import { StatusBadge } from '../components/Badge';
import { Empty } from '../components/Empty';
import { Segmented } from '../components/Segmented';
import { useApp } from '../state/app-state';
import { useDebounced, useRemote } from '../state/remote';

type WorkFilter = 'all' | WorkStatus;

function NoteDetail({ id, onClose }: { id: string; onClose: () => void }): ReactNode {
  const { request, t, num, dateTime } = useApp();
  const note = useRemote(`note:${id}`, () => request({ method: 'memory.get', id }), true);
  if (note.error) return <p className="notice" role="alert">{t('common.error')} {note.error}</p>;
  if (note.loading) return <p className="page-intro" role="status">{t('common.loading')}</p>;
  if (!note.data) return <Empty compact title={t('memory.notesNoMatch')} />;
  const value = note.data;
  return (
    <div className="stack">
      <div className="detail-head"><h3 className="grow">{value.title}</h3><button type="button" className="btn" onClick={onClose}>{t('memory.close')}</button></div>
      <dl className="kv">
        <dt>{t('memory.updated')}</dt><dd><time dateTime={value.updatedAt}>{dateTime(value.updatedAt)}</time></dd>
        {value.workspace ? <><dt>{t('memory.workspace')}</dt><dd><bdi className="ltr mono">{value.workspace}</bdi></dd></> : null}
        <dt>{t('memory.length', { n: num(value.length) })}</dt><dd>{value.tags.length > 0 ? <span className="chips">{value.tags.map((tag) => <span className="chip" key={tag}>{tag}</span>)}</span> : t('common.dash')}</dd>
      </dl>
      <p className="notice" role="note">{t('common.untrusted')}</p>
      <pre className="code prose">{value.body}</pre>
    </div>
  );
}

function NoteRow({ note, onOpen }: { note: NoteSummary; onOpen: () => void }): ReactNode {
  const { t, dateTime } = useApp();
  return (
    <li className="note-row">
      <button type="button" className="row-button" onClick={onOpen} aria-label={`${t('memory.open')}: ${note.title}`}>{note.title}</button>
      <span className="muted"><time dateTime={note.updatedAt}>{dateTime(note.updatedAt)}</time></span>
      {note.tags.length > 0 ? <span className="chips">{note.tags.map((tag) => <span className="chip" key={tag}>{tag}</span>)}</span> : null}
      <span className="snippet">{note.snippet}</span>
    </li>
  );
}

export function Memory(): ReactNode {
  const { state, request, t, dateTime } = useApp();
  const online = state.link === 'online';
  const [workFilter, setWorkFilter] = useState<WorkFilter>('all');
  const [text, setText] = useState('');
  const query = useDebounced(text.trim(), 300);
  const [open, setOpen] = useState<string | null>(null);

  const work = useRemote(`work:${workFilter}`, () => request(workFilter === 'all' ? { method: 'work.list' } : { method: 'work.list', status: workFilter }), online, true);
  const notes = useRemote(`notes:${query}`, () => request(query ? { method: 'memory.search', query } : { method: 'memory.search' }), online, true);

  if (!online) return <section className="card"><p className="notice" role="note">{t('common.notConnected')}</p></section>;

  const items: WorkItem[] = work.data ?? [];
  return (
    <>
      <p className="page-intro">{t('memory.intro')}</p>
      <div className="split">
        <section className="card" aria-labelledby="mem-work">
          <div className="detail-head">
            <h2 id="mem-work" className="grow">{t('memory.work')}</h2>
            <button type="button" className="btn" onClick={work.reload} disabled={work.loading}>{t('common.refresh')}</button>
          </div>
          <div className="toolbar">
            <Segmented<WorkFilter> legend={t('memory.workFilter')} value={workFilter} onChange={setWorkFilter}
              options={[{ value: 'all', label: t('memory.all') }, { value: 'open', label: t('memory.statusOpen') }, { value: 'blocked', label: t('memory.statusBlocked') }, { value: 'done', label: t('memory.statusDone') }]} />
          </div>
          {work.error ? <p className="notice" role="alert">{t('common.error')} {work.error}</p> : null}
          {work.data !== undefined && items.length === 0 ? <Empty compact title={t('memory.workEmpty')} /> : null}
          {items.length > 0 ? (
            <ul className="plain-list">
              {items.map((item) => (
                <li key={item.id}>
                  <span className="grow">{item.title}</span>
                  <StatusBadge status={item.status}>{item.status === 'open' ? t('memory.statusOpen') : item.status === 'blocked' ? t('memory.statusBlocked') : item.status === 'done' ? t('memory.statusDone') : item.status}</StatusBadge>
                  <span className="muted"><time dateTime={item.updatedAt}>{dateTime(item.updatedAt)}</time></span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section className="card" aria-labelledby="mem-notes">
          <div className="detail-head">
            <h2 id="mem-notes" className="grow">{t('memory.notes')}</h2>
            <button type="button" className="btn" onClick={notes.reload} disabled={notes.loading}>{t('common.refresh')}</button>
          </div>
          <div className="toolbar">
            <label className="visually-hidden" htmlFor="note-search">{t('memory.searchLabel')}</label>
            <input id="note-search" className="input wide" type="search" value={text} placeholder={t('memory.searchPlaceholder')} onChange={(event) => setText(event.target.value)} />
          </div>
          {notes.error ? <p className="notice" role="alert">{t('common.error')} {notes.error}</p> : null}
          {notes.data !== undefined && notes.data.length === 0 ? <Empty compact title={t(query ? 'memory.notesNoMatch' : 'memory.notesEmpty')} /> : null}
          {notes.data && notes.data.length > 0 ? <ul className="plain-list notes">{notes.data.map((note) => <NoteRow key={note.id} note={note} onOpen={() => setOpen(note.id)} />)}</ul> : null}
          {open ? <NoteDetail id={open} onClose={() => setOpen(null)} /> : null}
        </section>
      </div>
    </>
  );
}
