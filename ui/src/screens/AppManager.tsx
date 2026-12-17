import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { InstalledAppItem, InstalledAppsReport } from '../../shared/api-workbench';
import type { NasBridge } from '../../shared/contracts';
import { parsePermissionsStatus, type PermissionsView } from '../../shared/permissions';
import { Badge } from '../components/Badge';
import { useApp } from '../state/app-state';

type Reply = Awaited<ReturnType<NasBridge['control']>>;
type Note = { kind: 'error' | 'info'; text: string };
type AppTierAction = 'observe' | 'interact' | 'remove';

function effectiveTierOf(view: PermissionsView | null, exe: string): string | null {
  if (!view) return null;
  const low = exe.toLowerCase();
  const allowed = view.effective.desktopApps.some((item) => item.toLowerCase() === low);
  if (!allowed) return null;
  return view.effective.desktopTiers[low] ?? 'observe';
}

export function AppManager(): ReactNode {
  const { request, bridge, state, t } = useApp();
  const [report, setReport] = useState<InstalledAppsReport | null>(null);
  const [loadingApps, setLoadingApps] = useState(false);
  const [appsError, setAppsError] = useState<string | null>(null);
  const [view, setView] = useState<PermissionsView | null>(null);
  const [query, setQuery] = useState('');
  const [selectedExe, setSelectedExe] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);

  const takePermissions = useCallback((reply: Reply): void => {
    if (!reply) return;
    if (!reply.ok) { setNote({ kind: 'error', text: reply.error }); return; }
    if (!reply.value) return;
    if (reply.value.canceled) { setNote({ kind: 'info', text: t('permissions.canceled') }); return; }
    try { setView(parsePermissionsStatus(reply.value.output)); setNote(null); }
    catch (error) { setNote({ kind: 'error', text: error instanceof Error ? error.message : String(error) }); }
  }, [t]);

  const loadPermissions = useCallback((): void => {
    if (!bridge) return;
    void bridge.control({ method: 'permissions-status' }).then(takePermissions);
  }, [bridge, takePermissions]);

  const loadApps = useCallback((): void => {
    setLoadingApps(true); setAppsError(null);
    void request({ method: 'settings.installedApps' }).then((reply) => {
      if (reply.ok) {
        setReport(reply.value);
        if (reply.value.error) setAppsError(reply.value.error);
      } else {
        setAppsError(reply.error);
      }
    }).finally(() => setLoadingApps(false));
  }, [request]);

  const runningDigest = state.diagnostics?.daemon?.permissions?.digest;
  const runningSource = state.diagnostics?.daemon?.permissions?.source;

  useEffect(() => {
    let live = true;
    void request({ method: 'settings.installedApps' }).then((reply) => {
      if (!live) return;
      if (reply.ok) {
        setReport(reply.value);
        if (reply.value.error) setAppsError(reply.value.error);
      } else {
        setAppsError(reply.error);
      }
    });
    return () => { live = false; };
  }, [request]);
  useEffect(() => { loadPermissions(); }, [loadPermissions, runningDigest, runningSource]);

  const filtered = useMemo(() => {
    const list = report?.apps ?? [];
    const term = query.trim().toLowerCase();
    if (!term) return list;
    return list.filter((item) => item.displayName.toLowerCase().includes(term) || item.exe.toLowerCase().includes(term));
  }, [report, query]);

  const selected: InstalledAppItem | null = useMemo(() => {
    if (!selectedExe || !report) return null;
    return report.apps.find((item) => item.exe.toLowerCase() === selectedExe.toLowerCase()) ?? null;
  }, [report, selectedExe]);

  const running = state.diagnostics?.daemon?.permissions;
  const isApproved = view?.source === 'approved';
  const isLockdown = view?.source === 'lockdown' || view?.lockdown === true || running?.source === 'lockdown' || running?.lockdown === true;
  const syncedApproved = !!view && isApproved && (
    (running?.source === 'approved' && running.digest === view.digest) ||
    (view.runningDigest !== null && view.runningDigest === view.digest)
  );
  const restartPending = !!view && !isLockdown && (
    (isApproved && (state.link !== 'online' || (running !== undefined && !syncedApproved))) ||
    (view.source === 'config' && running?.source === 'approved')
  );
  const desktopHost = running?.desktop;
  const desktopRestart = desktopHost?.restartRequired === true && !isLockdown;
  const needsRestart = restartPending || desktopRestart;

  const working = view?.effective;
  const localDesktopReady = state.link === 'online' && desktopHost?.running === true && !needsRestart;
  const remoteDesktopEnabled = working?.tools.computer === true;
  const remoteDesktopActive = remoteDesktopEnabled && localDesktopReady;

  const applyApp = (exe: string, tier: AppTierAction): void => {
    if (!bridge || busy) return;
    setBusy(true); setNote(null);
    void bridge.control({ method: 'permissions-app-apply', name: exe, tier }).then((reply) => {
      setBusy(false);
      takePermissions(reply);
    });
  };

  const restartEngine = (): void => {
    if (!bridge || busy) return;
    setBusy(true); setNote(null);
    void bridge.control({ method: 'engine-restart' }).then((reply) => {
      setBusy(false);
      if (!reply.ok) { setNote({ kind: 'error', text: reply.error }); return; }
      loadPermissions();
      setNote({ kind: 'info', text: t('permissions.restarted') });
    });
  };

  const statusBadge = (item: InstalledAppItem): ReactNode => {
    if (item.denied || item.notRequestable) return <Badge tone="bad">{t('settings.appManager.restricted')}</Badge>;
    const effective = effectiveTierOf(view, item.exe);
    if (effective === 'observe') return <Badge tone="info">{t('settings.appManager.tier.observe')}</Badge>;
    if (effective) return <Badge tone="ok">{t(`settings.appManager.tier.${effective}` as 'settings.appManager.tier.interact')}</Badge>;
    return <Badge tone="idle">{t('settings.appManager.notAllowed')}</Badge>;
  };

  const selectedEffective = selected ? effectiveTierOf(view, selected.exe) : null;
  const restrictedSelected = selected ? (selected.denied || selected.notRequestable) : false;

  return (
    <section className="card" aria-labelledby="set-app-manager">
      <div className="detail-head">
        <h2 id="set-app-manager" className="grow">{t('settings.appManager')}</h2>
        <button type="button" className="btn btn-ghost" disabled={loadingApps || busy} onClick={() => { loadApps(); loadPermissions(); }}>
          {loadingApps ? t('settings.appManager.loading') : t('settings.appManager.refresh')}
        </button>
      </div>
      <p className="muted">{t('settings.appManagerHint')}</p>

      <dl className="kv">
        <dt>{t('settings.appManager.desktopHost')}</dt>
        <dd>
          <Badge tone={localDesktopReady ? 'ok' : 'warn'}>
            {localDesktopReady ? t('settings.appManager.enabled') : t('settings.appManager.disabled')}
          </Badge>
        </dd>
        <dt>{t('settings.appManager.remoteDesktop')}</dt>
        <dd>
          <Badge tone={remoteDesktopActive ? 'ok' : remoteDesktopEnabled ? 'warn' : 'idle'}>
            {remoteDesktopActive ? t('settings.appManager.enabled') : t('settings.appManager.disabled')}
          </Badge>
        </dd>
        <dt>{t('settings.appManager.restartStatus')}</dt>
        <dd>
          <Badge tone={needsRestart ? 'warn' : 'ok'}>
            {needsRestart ? t('settings.appManager.restartNeeded') : t('settings.appManager.restartNotNeeded')}
          </Badge>
        </dd>
      </dl>

      {!localDesktopReady ? <p className="notice stack-top" data-tone="warn" role="note">{t('permissions.desktopPrerequisite')}</p> : null}
      {needsRestart ? (
        <div className="notice stack-top row" data-tone="warn" role="status">
          <span className="grow">{t('settings.appManager.restartHint')}</span>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={restartEngine}>
            {busy ? t('permissions.restarting') : t('permissions.restartNow')}
          </button>
        </div>
      ) : null}
      {busy ? <p className="muted stack-top" role="status">{t('permissions.working')}</p> : null}
      {note ? <p className="notice stack-top" role={note.kind === 'error' ? 'alert' : 'status'}>{note.text}</p> : null}
      {appsError ? <p className="notice stack-top" data-tone="warn" role="alert">{appsError}</p> : null}

      <div className="row stack-top">
        <input
          type="search"
          className="grow"
          aria-label={t('settings.appManager.search')}
          placeholder={t('settings.appManager.search')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <span className="muted">{t('settings.appManager.count', { count: filtered.length })}</span>
      </div>

      {loadingApps && !report ? (
        <p className="muted stack-top" role="status">{t('settings.appManager.loading')}</p>
      ) : filtered.length === 0 ? (
        <p className="muted stack-top">{t('settings.appManager.empty')}</p>
      ) : (
        <ul className="app-manager-list stack-top" role="listbox" aria-label={t('settings.appManager')}>
          {filtered.map((item) => {
            const isSelected = selected?.exe.toLowerCase() === item.exe.toLowerCase();
            return (
              <li key={item.exe} className="app-manager-item" data-selected={isSelected ? 'true' : undefined}>
                <button
                  type="button"
                  className="app-manager-select"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => setSelectedExe(item.exe)}
                >
                  {item.iconDataUrl ? (
                    <img className="app-manager-icon" src={item.iconDataUrl} alt="" width={24} height={24} />
                  ) : (
                    <span className="app-manager-icon app-manager-icon-fallback" aria-hidden="true">
                      {item.displayName.slice(0, 1).toUpperCase()}
                    </span>
                  )}
                  <span className="app-manager-meta">
                    <span className="app-manager-name">{item.displayName}</span>
                    <span className="muted">
                      <bdi className="ltr mono">{item.exe}</bdi>
                      {item.version ? <> · <bdi className="ltr mono">{item.version}</bdi></> : null}
                      {item.running ? <> · {t('settings.appManager.running')}</> : null}
                    </span>
                  </span>
                  <span className="app-manager-badges">{statusBadge(item)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {selected ? (
        <div className="app-manager-actions stack stack-top">
          <div className="row">
            <strong className="grow">{selected.displayName}</strong>
            <bdi className="ltr mono muted">{selected.exe}</bdi>
            {statusBadge(selected)}
          </div>
          {restrictedSelected ? (
            <p className="muted">{t('settings.appManager.restrictedHint')}</p>
          ) : (
            <div className="row">
              <button
                type="button"
                className={selectedEffective === 'observe' ? 'btn btn-primary' : 'btn'}
                disabled={busy || !bridge || !view || isLockdown}
                onClick={() => applyApp(selected.exe, 'observe')}
              >
                {t('permissions.appObserve')}
              </button>
              <button
                type="button"
                className={selectedEffective === 'interact' || selectedEffective === 'manage' ? 'btn btn-primary' : 'btn'}
                disabled={busy || !bridge || !view || isLockdown}
                onClick={() => applyApp(selected.exe, 'interact')}
              >
                {t('permissions.appInteract')}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy || !bridge || !view || isLockdown || selectedEffective === null}
                onClick={() => applyApp(selected.exe, 'remove')}
              >
                {t('settings.appManager.revoke')}
              </button>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
