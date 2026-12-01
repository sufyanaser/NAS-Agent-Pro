import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useApp } from '../state/app-state';
import { footerView, formatUptime } from './version-view';

/** The length offered by the Enable button; the daemon's own configured maximum still applies. */
const DEFAULT_DEV_HOURS = 8;

/** The fixed bottom bar: the window's version, the connected daemon's version and port. Clicking the version opens the build details. */
export function VersionFooter(): ReactNode {
  const { state, t, dateTime, bridge } = useApp();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(0);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const root = useRef<HTMLElement>(null);
  const view = footerView(state);
  const diagnostics = state.diagnostics;
  const daemon = view.offline ? undefined : diagnostics?.daemon;
  const unknown = t('version.unknown');
  // Only what the connected daemon itself reports counts; an offline or older daemon shows nothing.
  const developer = daemon?.developerMode?.active ? daemon.developerMode : undefined;
  const canEnable = !!daemon?.developerMode?.available && !daemon.developerMode.active;

  // Only the length goes to the main process: it asks the owner for the folder and the confirmation in native dialogs.
  const enableDeveloperMode = (): void => {
    if (!bridge || switching) return;
    setSwitching(true); setSwitchError(null);
    void bridge.control({ method: 'dev-mode-on', hours: DEFAULT_DEV_HOURS }).then((reply) => {
      setSwitching(false);
      if (!reply.ok) setSwitchError(reply.error);
    });
  };

  const disableDeveloperMode = (): void => {
    if (!bridge || switching) return;
    setSwitching(true); setSwitchError(null);
    void bridge.control({ method: 'dev-mode-off' }).then((reply) => {
      setSwitching(false);
      if (!reply.ok) setSwitchError(reply.error);
    });
  };

  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent): void => { if (root.current && !root.current.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent): void => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', escape);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(tick); document.removeEventListener('mousedown', away); document.removeEventListener('keydown', escape); };
  }, [open]);

  const row = (label: string, value: string | undefined, mono = true): ReactNode => (
    <><dt>{label}</dt><dd>{mono ? <bdi className="ltr mono">{value ?? unknown}</bdi> : (value ?? unknown)}</dd></>
  );

  return (
    <footer className="version-footer" ref={root} data-warn={view.warn ? 'true' : undefined} data-dev={developer ? 'true' : undefined}>
      <button type="button" className="version-btn" aria-expanded={open} aria-controls="version-details" aria-label={`${t('version.details')}: ${view.line}`} onClick={() => { setNow(Date.now()); setOpen((value) => !value); }}>
        <span className="version-dot" aria-hidden="true" />
        <bdi className="ltr mono">{view.line}</bdi>
      </button>
      {developer ? (
        <span className="version-dev">
          <span className="version-dev-chip" title={t('version.dev.hint')}>{t('version.dev.label')}</span>
          <button type="button" className="btn btn-ghost version-dev-off" disabled={switching} onClick={disableDeveloperMode}>{switching ? t('version.dev.disabling') : t('version.dev.disable')}</button>
          {switchError ? <span className="version-warn" role="alert">{t('version.dev.failed')}{switchError}</span> : null}
        </span>
      ) : null}
      {canEnable ? (
        <span className="version-dev">
          <button type="button" className="btn btn-ghost version-dev-on" disabled={switching} title={t('version.dev.hint')} onClick={enableDeveloperMode}>{switching ? t('version.dev.enabling') : t('version.dev.enable')}</button>
          {switchError ? <span className="version-warn" role="alert">{t('version.dev.enableFailed')}{switchError}</span> : null}
        </span>
      ) : null}
      {view.offline ? <span className="version-warn" role="status">{t('version.offline')}</span> : null}
      {view.issues.map((issue) => <span className="version-warn" role="status" key={issue}>{t(`version.warn.${issue}`)}</span>)}
      {open ? (
        <div id="version-details" className="version-details card" role="dialog" aria-label={t('version.detailsTitle')}>
          <div className="detail-head">
            <h2 className="grow">{t('version.detailsTitle')}</h2>
            <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>{t('version.close')}</button>
          </div>
          <dl className="kv">
            {row(t('version.row.appVersion'), diagnostics?.app.version)}
            {row(t('version.row.appCommit'), diagnostics?.app.commit)}
            {row(t('version.row.daemonVersion'), daemon?.version)}
            {row(t('version.row.daemonCommit'), daemon?.commit)}
            {row(t('version.row.pid'), daemon ? String(daemon.pid) : undefined)}
            {row(t('version.row.instance'), daemon?.instanceId)}
            {row(t('version.row.port'), view.port === null ? undefined : String(view.port))}
            {row(t('version.row.started'), daemon ? dateTime(daemon.startedAt) : undefined, false)}
            {row(t('version.row.uptime'), daemon ? formatUptime(daemon.startedAt, now) : undefined)}
            {row(t('version.row.eventVersion'), daemon ? `${daemon.eventVersion} / ${daemon.protocolVersion}` : undefined)}
            {developer ? row(t('version.row.developer'), developer.expiresAt ? `${t('version.dev.until')} ${dateTime(developer.expiresAt)}` : t('version.dev.noExpiry'), false) : null}
            {diagnostics ? row(t('version.row.source'), t(`version.source.${diagnostics.source}`), false) : null}
            {row(t('version.row.config'), diagnostics?.configPath)}
            {row(t('version.row.state'), diagnostics?.stateDir)}
            {diagnostics?.configured ? row(t('version.row.configured'), `${diagnostics.configured.port} · ${diagnostics.configured.stateDir}`) : null}
          </dl>
        </div>
      ) : null}
    </footer>
  );
}
