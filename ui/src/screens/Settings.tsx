import { useState, type ReactNode } from 'react';
import { UPDATE_POLICY_CHOICES, type UpdatePolicyChoice, type UpdateStatusReport } from '../../shared/api-workbench';
import {
  APPROVAL_LAYOUTS, APPROVAL_NOTICES, APPROVAL_PLACEMENTS, NOTIFY_TONES, REMINDER_CHOICES, notificationsOf,
  type ApprovalLayout, type ApprovalNotice, type ApprovalPlacement, type CompanionSettings, type LanguageChoice,
  type NotificationSettings, type NotifyTone, type ThemeChoice,
} from '../../shared/contracts';
import { playTone } from '../approval/sound';
import { Segmented } from '../components/Segmented';
import { pillOf } from '../components/StatusPill';
import { SetupCard } from '../setup/Wizard';
import { useApp } from '../state/app-state';
import { useRemote } from '../state/remote';
import { VoiceSettings } from '../voice/VoiceSettings';
import { AppManager } from './AppManager';

function UpdatesAndSupport(): ReactNode {
  const { request, state, t } = useApp();
  const status = useRemote<UpdateStatusReport>('settings.updates', () => request({ method: 'update.status' }), state.link === 'online', true);
  const [busy, setBusy] = useState<'check' | 'apply' | 'policy' | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [latest, setLatest] = useState<UpdateStatusReport | null>(null);
  const report = latest ?? status.data;
  const currentVersion = report?.installedVersion ?? state.capabilities?.version ?? '-';
  const policy: UpdatePolicyChoice = report?.policy ?? 'notify';

  const checkNow = (): void => {
    setBusy('check'); setMessage(null);
    void request({ method: 'update.check' }).then((reply) => {
      if (reply.ok) { setLatest(reply.value); setMessage(reply.value.lastResult ?? null); }
      else setMessage(reply.error);
    }).finally(() => setBusy(null));
  };

  const changePolicy = (next: UpdatePolicyChoice): void => {
    setBusy('policy'); setMessage(null);
    void request({ method: 'update.policy', policy: next }).then((reply) => {
      if (reply.ok) { setLatest((prev) => (prev ? { ...prev, policy: reply.value.policy } : null)); status.reload(); }
      else setMessage(reply.error);
    }).finally(() => setBusy(null));
  };

  const applyNow = (): void => {
    setBusy('apply'); setMessage(null);
    void request({ method: 'update.apply' }).then((reply) => {
      if (reply.ok) setMessage(reply.value.started ? `${reply.value.version ?? ''} — installing` : (reply.value.reason ?? 'No update started'));
      else setMessage(reply.error);
    }).finally(() => setBusy(null));
  };

  return (
    <>
      <section className="card" aria-labelledby="set-updates">
        <h2 id="set-updates">{t('settings.updates')}</h2>
        <p className="muted">{t('settings.updatesHint')}</p>
        <dl className="kv">
          <dt>{t('settings.updateCurrent')}</dt><dd><bdi className="ltr mono">{currentVersion}</bdi></dd>
          <dt>{t('settings.updateLatest')}</dt><dd><bdi className="ltr mono">{report?.latestVersion ?? currentVersion}</bdi></dd>
          <dt>{t('settings.updateChannel')}</dt><dd><bdi className="ltr mono">{report?.channel ?? 'developer'}</bdi></dd>
          <dt>{t('settings.updateLastCheck')}</dt><dd><bdi className="ltr mono">{report?.lastCheckAt ?? '-'}</bdi></dd>
          <dt id="set-update-policy">{t('settings.updatePolicy')}</dt>
          <dd>
            <Segmented<UpdatePolicyChoice> legend={t('settings.updatePolicy')} value={policy} onChange={changePolicy}
              options={UPDATE_POLICY_CHOICES.map((choice) => ({ value: choice, label: t(`settings.updatePolicy.${choice}`) }))} />
          </dd>
        </dl>
        {report?.releaseNotes ? <p className="muted"><strong>{t('settings.updateNotes')}:</strong> {report.releaseNotes}</p> : null}
        <div className="row">
          <button type="button" className="btn" disabled={busy !== null} onClick={checkNow}>{busy === 'check' ? t('settings.updateChecking') : t('settings.updateCheck')}</button>
          {report?.available ? <button type="button" className="btn" disabled={busy !== null} onClick={applyNow}>{busy === 'apply' ? t('settings.updateInstalling') : t('settings.updateInstall')}</button> : null}
        </div>
        {message ? <p role="status" aria-live="polite" className="muted">{message}</p> : null}
        {report && report.history.length > 0 ? (
          <div className="stack">
            <p className="muted"><strong>{t('settings.updateHistory')}</strong></p>
            <ul>{report.history.slice(-5).reverse().map((row, idx) => <li key={`${row.at}-${idx}`}><bdi className="ltr mono">{row.at.slice(0, 19).replace('T', ' ')} · {row.version} · {row.outcome}{row.detail ? ` (${row.detail})` : ''}</bdi></li>)}</ul>
          </div>
        ) : null}
      </section>
      <section className="card" aria-labelledby="set-support">
        <h2 id="set-support">{t('settings.support')}</h2>
        <p className="muted">{t('settings.supportHint')}</p>
        <dl className="kv">
          <dt>Website</dt><dd><bdi className="ltr mono">https://agent.nascw.net</bdi></dd>
          <dt>Downloads</dt><dd><bdi className="ltr mono">https://agent.nascw.net/downloads</bdi></dd>
          <dt>Support</dt><dd><bdi className="ltr mono">https://agent.nascw.net/support</bdi></dd>
          <dt>GitHub</dt><dd><bdi className="ltr mono">https://github.com/sufyanaser/NAS-Agent-Pro/issues</bdi></dd>
        </dl>
      </section>
    </>
  );
}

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
  const setCountdown = (enabled: boolean): void => setNotify({ countdown: { enabled } });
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
          <label className="switch-row"><input type="checkbox" checked={notify.countdown.enabled} onChange={(event) => setCountdown(event.target.checked)} aria-describedby="set-notify-countdown-hint" />{t('settings.countdown')}</label>
          <p className="muted" id="set-notify-countdown-hint">{t('settings.countdownHint')}</p>
          <div className="row">
            <button type="button" className="btn" onClick={() => playTone(notify.tone, notify.volume)}>{t('settings.notifyTest')}</button>
            <button type="button" className="btn" onClick={resetApprovalPosition}>{t('settings.notifyReset')}</button>
          </div>
        </div>
      </section>
      <AppManager />
      <SetupCard />
      <UpdatesAndSupport />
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
