import type { ReactNode } from 'react';
import type { LanguageChoice, ThemeChoice } from '../../shared/contracts';
import { Segmented } from '../components/Segmented';
import { pillOf } from '../components/StatusPill';
import { useApp } from '../state/app-state';

export function Settings(): ReactNode {
  const { settings, setSettings, state, t } = useApp();
  const pill = pillOf(state.link, state.halted, state.relay);
  return (
    <>
      <p className="page-intro">{t('settings.intro')}</p>
      <section className="card" aria-labelledby="set-appearance">
        <h2 id="set-appearance">{t('settings.appearance')}</h2>
        <dl className="kv">
          <dt id="set-theme">{t('settings.theme')}</dt>
          <dd>
            <Segmented<ThemeChoice> legend={t('settings.theme')} value={settings.theme} onChange={(theme) => setSettings({ ...settings, theme })}
              options={[{ value: 'system', label: t('theme.system') }, { value: 'light', label: t('theme.light') }, { value: 'dark', label: t('theme.dark') }]} />
            <p className="page-intro">{t('settings.themeHint')}</p>
          </dd>
          <dt id="set-language">{t('settings.language')}</dt>
          <dd>
            <Segmented<LanguageChoice> legend={t('settings.language')} value={settings.language} onChange={(language) => setSettings({ ...settings, language })}
              options={[{ value: 'system', label: t('language.system') }, { value: 'ar', label: t('language.ar') }, { value: 'en', label: t('language.en') }]} />
            <p className="page-intro">{t('settings.languageHint')}</p>
          </dd>
        </dl>
      </section>
      <section className="card" aria-labelledby="set-connection">
        <h2 id="set-connection">{t('settings.connection')}</h2>
        <p className="page-intro">{t('settings.connectionHint')}</p>
        <dl className="kv">
          <dt>{t('overview.state')}</dt><dd>{t(pill.text)}</dd>
          {state.port !== undefined ? <><dt>{t('overview.port')}</dt><dd className="ltr mono">127.0.0.1:{state.port}</dd></> : null}
          {state.configPath ? <><dt>{t('overview.config')}</dt><dd className="ltr mono">{state.configPath}</dd></> : null}
        </dl>
      </section>
    </>
  );
}
