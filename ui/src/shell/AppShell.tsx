import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../components/Icon';
import { StatusPill } from '../components/StatusPill';
import { useNavIndicator, useRouteTransition } from '../motion/transitions';
import { Activity } from '../screens/Activity';
import { Bridge } from '../screens/Bridge';
import { Computer } from '../screens/Computer';
import { Connect } from '../screens/Connect';
import { Mcp } from '../screens/Mcp';
import { Memory } from '../screens/Memory';
import { Overview } from '../screens/Overview';
import { Permissions } from '../screens/Permissions';
import { Planned } from '../screens/Planned';
import { Settings } from '../screens/Settings';
import { Skills } from '../screens/Skills';
import { Tasks } from '../screens/Tasks';
import { Wizard, useFirstRunWizard } from '../setup/Wizard';
import { Workspace } from '../workspace/Workspace';
import { useApp } from '../state/app-state';
import { ApprovalsProvider, useApprovals } from '../state/approvals';
import { ROUTES, routeFromHash, type RouteSpec } from './routes';
import { VersionFooter } from './VersionFooter';
import type { ThemeChoice } from '../../shared/contracts';

const THEME_ORDER: ThemeChoice[] = ['system', 'light', 'dark'];
const THEME_ICON = { system: 'system', light: 'sun', dark: 'moon' } as const;

function Screen({ route }: { route: RouteSpec }): ReactNode {
  switch (route.id) {
    case 'overview': return <Overview />;
    case 'connect': return <Connect />;
    case 'activity': return <Activity />;
    case 'settings': return <Settings />;
    case 'tasks': return <Tasks />;
    case 'mcp': return <Mcp />;
    case 'memory': return <Memory />;
    case 'computer': return <Computer />;
    case 'bridge': return <Bridge />;
    case 'permissions': return <Permissions />;
    case 'workspace': return <Workspace />;
    case 'setup': return <Wizard />;
    case 'skills': return <Skills />;
    default: return <Planned route={route} />;
  }
}

function useHashRoute(): RouteSpec {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const listener = (): void => setHash(window.location.hash);
    window.addEventListener('hashchange', listener);
    return () => window.removeEventListener('hashchange', listener);
  }, []);
  return routeFromHash(hash);
}

/** The whole main window; the approvals poll is shared by the navigation badge and the screens. */
export function AppShell(): ReactNode {
  return <ApprovalsProvider><Shell /></ApprovalsProvider>;
}

function Shell(): ReactNode {
  const { t, num, lang, dir, settings, setSettings } = useApp();
  const approvals = useApprovals();
  const route = useHashRoute();
  // The setup wizard is opened from Settings, so Settings stays the current item while it is open (and the indicator stays on it).
  const navId = route.id === 'setup' ? 'settings' : route.id;
  useFirstRunWizard();
  const nav = useRef<HTMLElement>(null);
  const indicator = useRef<HTMLSpanElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useNavIndicator(nav, indicator, navId, lang);
  useRouteTransition(page, route.id, dir === 'rtl');
  useEffect(() => { document.title = `${t(route.title)} · ${t('app.name')}`; }, [route, t]);

  const nextTheme = THEME_ORDER[(THEME_ORDER.indexOf(settings.theme) + 1) % THEME_ORDER.length]!;
  const otherLang = lang === 'ar' ? 'en' : 'ar';

  return (
    <div className="app">
      <a className="skip-link" href="#content" onClick={(event) => { event.preventDefault(); document.getElementById('content')?.focus(); }}>{t('a11y.skip')}</a>
      <aside className="sidebar">
        <div className="brand">
          <span aria-hidden="true" style={{ width: 32, height: 32, flex: 'none', background: 'currentColor', maskImage: `url(${import.meta.env.BASE_URL}nasai/nasai-mark-mono.svg)`, maskSize: 'contain', maskRepeat: 'no-repeat', maskPosition: 'center' }} />
          <div className="brand-text"><div className="brand-name">{t('app.name')}</div><div className="brand-sub">{t('app.tagline')}</div></div>
        </div>
        <nav className="nav" aria-label={t('a11y.nav')} ref={nav}>
          <span className="nav-indicator" ref={indicator} aria-hidden="true" />
          {ROUTES.map((item) => {
            const waiting = item.id === 'computer' && approvals !== null && approvals > 0 ? approvals : 0;
            const name = waiting > 0 ? `${t(item.title)}, ${t('approvals.waiting', { n: num(waiting) })}` : t(item.title);
            return (
              <a key={item.id} className="nav-link" href={`#/${item.id}`} aria-current={item.id === navId ? 'page' : undefined} title={name}>
                <Icon name={item.icon} />
                <span className="nav-label">{t(item.title)}</span>
                {waiting > 0 ? <><span className="nav-badge" aria-hidden="true">{num(waiting)}</span><span className="visually-hidden">{t('approvals.waiting', { n: num(waiting) })}</span></> : null}
                {item.built ? null : <span className="nav-soon">{t('nav.soon')}</span>}
              </a>
            );
          })}
        </nav>
        <div className="sidebar-foot"><StatusPill /></div>
      </aside>
      <div className="main-column">
        <header className="topbar">
          <h1 ref={heading}>{t(route.title)}</h1>
          <div className="topbar-actions">
            <button type="button" className="btn btn-ghost" aria-label={t('toggle.theme', { value: t(`theme.${settings.theme}`) })}
              onClick={() => setSettings({ ...settings, theme: nextTheme })}><Icon name={THEME_ICON[settings.theme]} /></button>
            <button type="button" className="btn btn-ghost" lang={otherLang} aria-label={t('toggle.language', { value: otherLang === 'ar' ? 'العربية' : 'English' })}
              onClick={() => setSettings({ ...settings, language: otherLang })}><Icon name="globe" /><span aria-hidden="true">{otherLang === 'ar' ? 'ع' : 'EN'}</span></button>
          </div>
        </header>
        <main id="content" className="content" tabIndex={-1}>
          <div className="page" ref={page}><Screen route={route} /></div>
        </main>
        <VersionFooter />
      </div>
    </div>
  );
}
