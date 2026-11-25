import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { DEFAULT_SETTINGS, type DaemonState, type FeedEntry, type NasBridge, type UiSettings } from '../../shared/contracts';
import { directionOf, formatDateTime, formatNumber, formatTime, resolveLanguage, translate, type Lang, type MessageKey } from '../i18n';

export type ResolvedTheme = 'light' | 'dark';

export interface AppValue {
  state: DaemonState;
  feed: FeedEntry[];
  settings: UiSettings;
  setSettings: (next: UiSettings) => void;
  lang: Lang;
  dir: 'rtl' | 'ltr';
  theme: ResolvedTheme;
  t: (key: MessageKey, params?: Record<string, string | number>) => string;
  num: (value: number) => string;
  time: (iso: string) => string;
  dateTime: (iso: string) => string;
  /** Asks the daemon one of the fixed questions in shared/api.ts. Outside the desktop shell it answers that there is no connection. */
  request: NasBridge['request'];
  /** The main-process bridge, or undefined outside the desktop shell. Components use it for the companion window and the halt switch only. */
  bridge: NasBridge | undefined;
  /** The main process says the setup wizard has never been completed (the main window opens it once). */
  firstRun: boolean;
}

const NOT_IN_ELECTRON: DaemonState = {
  link: 'unconfigured', counts: {}, relay: 'unknown',
  detail: 'This page is not running inside the NAS Agent Pro desktop shell, so it has no connection to the daemon.',
};

const Context = createContext<AppValue | null>(null);

export function useApp(): AppValue {
  const value = useContext(Context);
  if (!value) throw new Error('useApp must be used inside AppStateProvider');
  return value;
}

const systemPrefersDark = (): boolean => (typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)').matches : true);

export function AppStateProvider({ bridge, children }: { bridge?: NasBridge; children: ReactNode }): ReactNode {
  const [state, setState] = useState<DaemonState>(NOT_IN_ELECTRON);
  const [feed, setFeed] = useState<FeedEntry[]>([]);
  const [settings, setSettingsState] = useState<UiSettings>(DEFAULT_SETTINGS);
  const [systemLanguage, setSystemLanguage] = useState('en');
  const [systemDark, setSystemDark] = useState(systemPrefersDark);
  const [firstRun, setFirstRun] = useState(false);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const listener = (event: MediaQueryListEvent): void => setSystemDark(event.matches);
    query.addEventListener('change', listener);
    return () => query.removeEventListener('change', listener);
  }, []);

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    void bridge.getSnapshot().then((snapshot) => {
      if (!active) return;
      setState(snapshot.state); setFeed(snapshot.feed); setSettingsState(snapshot.settings); setSystemLanguage(snapshot.systemLanguage); setFirstRun(snapshot.firstRun === true);
    });
    const offState = bridge.onState((next) => setState(next));
    const offEvent = bridge.onEvent((entry) => setFeed((current) => [...current.slice(-499), entry]));
    const offSettings = bridge.onSettings((next) => setSettingsState(next));
    return () => { active = false; offState(); offEvent(); offSettings(); };
  }, [bridge]);

  const setSettings = useCallback((next: UiSettings) => {
    setSettingsState(next);
    void bridge?.setSettings(next).then(setSettingsState);
  }, [bridge]);

  const lang = resolveLanguage(settings.language, systemLanguage);
  const dir = directionOf(lang);
  const theme: ResolvedTheme = settings.theme === 'system' ? (systemDark ? 'dark' : 'light') : settings.theme;

  useEffect(() => {
    const root = document.documentElement;
    root.lang = lang; root.dir = dir; root.dataset.theme = theme;
  }, [lang, dir, theme]);

  const value = useMemo<AppValue>(() => ({
    state, feed, settings, setSettings, lang, dir, theme,
    t: (key, params) => translate(lang, key, params),
    num: (n) => formatNumber(lang, n),
    time: (iso) => formatTime(lang, iso),
    dateTime: (iso) => formatDateTime(lang, iso),
    bridge, firstRun,
    request: (req) => (bridge ? bridge.request(req) : Promise.resolve({ ok: false as const, error: 'This window has no connection to the daemon.' })),
  }), [state, feed, settings, setSettings, lang, dir, theme, bridge, firstRun]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
}
