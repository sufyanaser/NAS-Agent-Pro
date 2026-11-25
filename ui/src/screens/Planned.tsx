import type { ReactNode } from 'react';
import { Icon } from '../components/Icon';
import { useApp } from '../state/app-state';
import type { RouteSpec } from '../shell/routes';

/** A screen that does not exist yet. It says so, says what it is for, and lists the real daemon tools it will use. No sample data, no controls. */
export function Planned({ route }: { route: RouteSpec }): ReactNode {
  const { t } = useApp();
  const planned = route.planned;
  return (
    <section className="card empty" aria-labelledby="planned-title">
      <Icon name={route.icon} size={40} />
      <h2 id="planned-title">{t(route.title)}</h2>
      <span className="pill" data-tone="idle"><span className="pill-text">{t('planned.badge')}</span></span>
      {planned ? <p>{t(planned.about)}</p> : null}
      <p>{t('planned.stage')}</p>
      {planned && planned.tools.length > 0 ? (
        <>
          <p>{t('planned.uses')}</p>
          <div className="chips">{planned.tools.map((tool) => <span className="chip ltr mono" key={tool}>{tool}</span>)}</div>
        </>
      ) : null}
    </section>
  );
}
