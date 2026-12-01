import type { ReactNode } from 'react';
import {
  APPROVAL_COUNTDOWN_ACTIONS, APPROVAL_LAYOUTS, APPROVAL_NOTICES, APPROVAL_PLACEMENTS, NOTIFY_TONES, REMINDER_CHOICES, notificationsOf,
  type ApprovalCountdownAction, type ApprovalLayout, type ApprovalNotice, type ApprovalPlacement, type CompanionSettings, type LanguageChoice,
  type NotificationSettings, type NotifyTone, type ThemeChoice,
} from '../../shared/contracts';
import { playTone } from '../approval/sound';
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
  const notify = notificationsOf(settings);
  const setNotify = (patch: Partial<NotificationSettings>): void => setSettings({ ...settings, notifications: { ...notify, ...patch } });
  // The spot the owner dragged the window to is forgotten, so the chosen placement applies again (the main process moves the window there).
  const withoutPosition = (patch: Partial<NotificationSettings>): NotificationSettings => {
    const next: NotificationSettings = { ...notify, ...patch };
    delete next.x;
    delete next.y;
    return next;
  };
  const resetApprovalPosition = (): void => setSettings({ ...settings, notifications: withoutPosition({}) });
  const setPlacement = (placement: ApprovalPlacement): void => setSettings({ ...settings, notifications: withoutPosition({ placement }) });
  const setCountdown = (patch: Partial<NotificationSettings['countdown']>): void => setNotify({ countdown: { ...notify.countdown, ...patch } });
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
      <section className="card" aria-labelledby="set-notify">
        <h2 id="set-notify">{t('settings.notify')}</h2>
        <p className="muted">{t('settings.notifyHint')}</p>
        <div className="stack">
          <label className="switch-row"><input type="checkbox" checked={notify.popup} onChange={(event) => setNotify({ popup: event.target.checked })} />{t('settings.notifyPopup')}</label>
          <label className="switch-row"><input type="checkbox" checked={notify.sound} onChange={(event) => setNotify({ sound: event.target.checked })} />{t('settings.notifySound')}</label>
          <dl className="kv">
            <dt id="set-notify-tone">{t('settings.notifyTone')}</dt>
            <dd>
              <Segmented<NotifyTone> legend={t('settings.notifyTone')} value={notify.tone} onChange={(tone) => setNotify({ tone })}
                options={NOTIFY_TONES.map((tone) => ({ value: tone, label: t(`notify.tone.${tone}`) }))} />
            </dd>
            <dt id="set-notify-volume">{t('settings.notifyVolume')}</dt>
            <dd>
              <input type="range" min={0.1} max={1} step={0.05} value={notify.volume} aria-labelledby="set-notify-volume" disabled={!notify.sound}
                onChange={(event) => setNotify({ volume: Number(event.target.value) })} />
            </dd>
            <dt id="set-notify-repeat">{t('settings.notifyRepeat')}</dt>
            <dd>
              <Segmented<string> legend={t('settings.notifyRepeat')} value={String(notify.repeatSeconds)} onChange={(value) => setNotify({ repeatSeconds: Number(value) })}
                options={REMINDER_CHOICES.map((seconds) => ({ value: String(seconds), label: t(`notify.repeat.${seconds}`) }))} />
              <p className="muted">{t('settings.notifyRepeatHint')}</p>
            </dd>
            <dt id="set-notify-placement">{t('settings.placement')}</dt>
            <dd>
              <select value={notify.placement} aria-labelledby="set-notify-placement" onChange={(event) => setPlacement(event.target.value as ApprovalPlacement)}>
                {APPROVAL_PLACEMENTS.map((place) => <option key={place} value={place}>{t(`notify.place.${place}`)}</option>)}
              </select>
            </dd>
            <dt id="set-notify-layout">{t('settings.layout')}</dt>
            <dd>
              <Segmented<ApprovalLayout> legend={t('settings.layout')} value={notify.layout} onChange={(layout) => setNotify({ layout })}
                options={APPROVAL_LAYOUTS.map((layout) => ({ value: layout, label: t(`notify.layout.${layout}`) }))} />
            </dd>
            <dt id="set-notify-notice">{t('settings.notice')}</dt>
            <dd>
              <Segmented<ApprovalNotice> legend={t('settings.notice')} value={notify.notice} onChange={(notice) => setNotify({ notice })}
                options={APPROVAL_NOTICES.map((notice) => ({ value: notice, label: t(`notify.notice.${notice}`) }))} />
            </dd>
          </dl>
          <label className="switch-row"><input type="checkbox" checked={notify.countdown.enabled} onChange={(event) => setCountdown({ enabled: event.target.checked })} />{t('settings.countdown')}</label>
          <p className="muted">{t('settings.countdownHint')}</p>
          <dl className="kv">
            <dt id="set-notify-countdown">{t('settings.countdownAction')}</dt>
            <dd>
              <Segmented<ApprovalCountdownAction> legend={t('settings.countdownAction')} value={notify.countdown.action} onChange={(action) => setCountdown({ action })}
                options={APPROVAL_COUNTDOWN_ACTIONS.map((action) => ({ value: action, label: t(`notify.countdown.${action}`) }))} />
            </dd>
          </dl>
          <div className="row">
            <button type="button" className="btn" onClick={() => playTone(notify.tone, notify.volume)}>{t('settings.notifyTest')}</button>
            <button type="button" className="btn" onClick={resetApprovalPosition}>{t('settings.notifyReset')}</button>
          </div>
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
