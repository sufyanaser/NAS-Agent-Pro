import { useMemo, useState, type ReactNode } from 'react';
import { Mascot } from '../components/Mascot';
import { Segmented } from '../components/Segmented';
import { useApp } from '../state/app-state';
import { describeEvent, type FeedGroup } from '../state/activity-format';

type Filter = 'all' | FeedGroup;

export function Activity(): ReactNode {
  const { feed, state, lang, t, time } = useApp();
  const [filter, setFilter] = useState<Filter>('all');
  const [clearedUpTo, setClearedUpTo] = useState(0);

  const rows = useMemo(() => feed
    .filter((entry) => entry.seq > clearedUpTo)
    .map((entry) => ({ entry, described: describeEvent(lang, entry.event) }))
    .filter(({ described }) => filter === 'all' || described.group === filter)
    .reverse(), [feed, lang, filter, clearedUpTo]);

  const lastSeq = feed.length > 0 ? feed[feed.length - 1]!.seq : 0;

  return (
    <>
      <p className="page-intro">{t('activity.intro')}</p>
      <div className="toolbar">
        <Segmented<Filter> legend={t('activity.filter')} value={filter} onChange={setFilter}
          options={[{ value: 'all', label: t('activity.all') }, { value: 'tasks', label: t('activity.tasks') }, { value: 'system', label: t('activity.system') }]} />
        <button type="button" className="btn" onClick={() => setClearedUpTo(lastSeq)} disabled={rows.length === 0}>{t('activity.clear')}</button>
      </div>
      <section className="card" aria-label={t('nav.activity')}>
        {rows.length === 0 ? (
          <div className="empty">
            <Mascot pose="mascot" enter="none" loop="float" />
            <h2>{t('activity.empty')}</h2>
            <p>{state.link === 'online' ? t('activity.emptyText') : t('activity.notConnected')}</p>
          </div>
        ) : (
          <ol className="feed" aria-live="off">
            {rows.map(({ entry, described }) => (
              <li key={entry.seq} data-group={described.group}>
                <time dateTime={entry.event.at}>{time(entry.event.at)}</time>
                <span className={`tone-${described.tone}`}>{entry.event.type}</span>
                <span>{described.text}{described.id ? <> <bdi className="ltr mono">{described.id.slice(0, 8)}</bdi></> : null}</span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}
