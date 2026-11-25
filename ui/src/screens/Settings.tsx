import type { ReactNode } from 'react';
import type { CompanionSettings, LanguageChoice, ThemeChoice } from '../../shared/contracts';
import { Segmented } from '../components/Segmented';
import { pillOf } from '../components/StatusPill';
import { SetupCard } from '../setup/Wizard';
import { useApp } from '../state/app-state';
import { VoiceSettings } from '../voice/VoiceSettings';

export function Settings(): ReactNode {
  const { settings, setSettings, state, t } = useApp();
  const pill = pillOf(state.link, state.halted, state.relay);
  const companion = settings.companion;
  const setCompanion = (patch: Partial<CompanionSettings>): void => setSettings({ ...settings, companion: { ...companion, ...patch } });
  // Forgetting the remembered position (and the docked edge) sends the companion back to its starting corner.
  const resetPosition = (): void => setSettings({ ...settings, companion: { enabled: companion.enabled, speak: companion.speak, tray: companion.tray, docked: null } });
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
            <p className="muted">{t('settings.themeHint')}</p>
          </dd>
          <dt id="set-language">{t('settings.language')}</dt>
          <dd>
            <Segmented<LanguageChoice> legend={t('settings.language')} value={settings.language} onChange={(language) => setSettings({ ...settings, language })}
              options={[{ value: 'system', label: t('language.system') }, { value: 'ar', label: t('language.ar') }, { value: 'en', label: t('language.en') }]} />
            <p className="muted">{t('settings.languageHint')}</p>
          </dd>
        </dl>
      </section>
      <section className="card" aria-labelledby="set-companion">
        <h2 id="set-companion">{t('settings.companion')}</h2>
        <p className="muted">{t('settings.companionHint')}</p>
        <div className="stack">
          <label className="switch-row"><input type="checkbox" checked={companion.enabled} onChange={(event) => setCompanion({ enabled: event.target.checked })} />{t('settings.companionShow')}</label>
          <label className="switch-row"><input type="checkbox" checked={companion.tray} onChange={(event) => setCompanion({ tray: event.target.checked })} />{t('settings.companionTray')}</label>
          <div><button type="button" className="btn" onClick={resetPosition}>{t('settings.companionReset')}</button></div>
        </div>
      </section>
      <SetupCard />
      <VoiceSettings />
      <section className="card" aria-labelledby="set-connection">
        <h2 id="set-connection">{t('settings.connection')}</h2>
        <p className="muted">{t('settings.connectionHint')}</p>
        <dl className="kv">
          <dt>{t('overview.state')}</dt><dd>{t(pill.text)}</dd>
          {state.port !== undefined ? <><dt>{t('overview.port')}</dt><dd><bdi className="ltr mono">127.0.0.1:{state.port}</bdi></dd></> : null}
          {state.configPath ? <><dt>{t('overview.config')}</dt><dd><bdi className="ltr mono">{state.configPath}</bdi></dd></> : null}
        </dl>
      </section>
    </>
  );
}
