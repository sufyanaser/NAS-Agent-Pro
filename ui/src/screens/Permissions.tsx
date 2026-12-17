import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  PERMISSION_TOOLS, ROOT_SCOPES, parsePermissionsStatus,
  type PermissionsControl, type PermissionsView, type RootKind, type RootScope,
} from '../../shared/permissions';
import type { NasBridge } from '../../shared/contracts';
import { RULE_LIMITS, type RuleLimit, type RuleOrigin } from '../../shared/desktop-api';
import { Badge } from '../components/Badge';
import { Segmented } from '../components/Segmented';
import { useApp } from '../state/app-state';

type Reply = Awaited<ReturnType<NasBridge['control']>>;
type Note = { kind: 'error' | 'info'; text: string };

type Rule = { origin: RuleOrigin; reason: string; grantedAt: string; expiresAt: string | null; expired: boolean };
type HistoryEntry = { at: string; origin: string; tool: string; detail: string };

/** The engine's standing approval rules (cli.js desktop-grants); anything malformed is left out. */
function parseRules(output: string): Rule[] {
  const value: unknown = JSON.parse(output);
  if (!Array.isArray(value)) throw new Error('Invalid approval rules response');
  return value.flatMap((row): Rule[] => {
    if (row === null || typeof row !== 'object') return [];
    const r = row as Record<string, unknown>;
    if ((r.origin !== 'local' && r.origin !== 'remote') || typeof r.reason !== 'string' || typeof r.grantedAt !== 'string') return [];
    return [{ origin: r.origin, reason: r.reason, grantedAt: r.grantedAt, expiresAt: typeof r.expiresAt === 'string' ? r.expiresAt : null, expired: r.expired === true }];
  });
}

/** What was approved and what ran (cli.js desktop-history), newest first. */
function parseHistory(output: string): HistoryEntry[] {
  const value: unknown = JSON.parse(output || '[]');
  return (Array.isArray(value) ? value : []).flatMap((row): HistoryEntry[] => {
    if (row === null || typeof row !== 'object') return [];
    const r = row as Record<string, unknown>;
    return typeof r.at === 'string' && typeof r.tool === 'string' ? [{ at: r.at, origin: String(r.origin ?? ''), tool: r.tool, detail: String(r.detail ?? '') }] : [];
  });
}

const normPath = (value: string): string => value.replace(/[\\/]+$/, '').toLowerCase();
const isBroadAcked = (folder: string, acknowledged: readonly string[]): boolean =>
  acknowledged.some((entry) => normPath(entry) === normPath(folder));

/**
 * Permissions & Access: which tools and folders the agent may use, managed here instead of by editing config.json. Everything on this page
 * is a request to the main process, which owns the native dialogs: a folder or an earlier policy is chosen in a native dialog, a broad folder
 * is acknowledged in a native confirmation, and approving a proposal (or revoking the approved policy) is a native confirmation that shows
 * the owner the difference. This page can not name a folder to add, can not approve by itself, and has no way to reach secrets, the relay
 * settings or the agent's own state. Developer Mode is a separate, time-limited switch (the footer); nothing here turns it on.
 */
export function Permissions(): ReactNode {
  const { state, t, dateTime, bridge } = useApp();
  const [view, setView] = useState<PermissionsView | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [appName, setAppName] = useState('');
  const [busy, setBusy] = useState(false);
  const [scope, setScope] = useState<RootScope>('both');

  const take = useCallback((reply: Reply): void => {
    if (!reply.ok) { setNote({ kind: 'error', text: reply.error }); return; }
    if (reply.value.canceled) { setNote({ kind: 'info', text: t('permissions.canceled') }); return; }
    try { setView(parsePermissionsStatus(reply.value.output)); setNote(null); }
    catch (error) { setNote({ kind: 'error', text: error instanceof Error ? error.message : String(error) }); }
  }, [t]);

  const runningDigest = state.diagnostics?.daemon?.permissions?.digest;
  const runningSource = state.diagnostics?.daemon?.permissions?.source;

  useEffect(() => {
    if (!bridge) return undefined;
    let live = true;
    void bridge.control({ method: 'permissions-status' }).then((reply) => { if (live) take(reply); });
    return () => { live = false; };
  }, [bridge, take, runningDigest, runningSource]);

  const act = (request: PermissionsControl): void => {
    if (!bridge || busy) return;
    setBusy(true);
    void bridge.control(request).then((reply) => { setBusy(false); take(reply); });
  };

  const [rules, setRules] = useState<Rule[] | null>(null);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const loadRules = useCallback((): void => {
    if (!bridge) return;
    const fail = (message: string): void => { setRules(null); setRulesError(message); };
    void bridge.control({ method: 'approval-rules' }).then((reply) => {
      if (!reply.ok) { fail(reply.error); return; }
      try { setRules(parseRules(reply.value.output)); setRulesError(null); }
      catch (error) { fail(error instanceof Error ? error.message : String(error)); }
    }).catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));
  }, [bridge]);
  useEffect(() => { loadRules(); }, [loadRules]);
  const loadHistory = (): void => {
    if (!bridge) return;
    void bridge.control({ method: 'approval-history' }).then((reply) => {
      if (!reply.ok) { setNote({ kind: 'error', text: reply.error }); return; }
      try { setHistory(parseHistory(reply.value.output)); } catch { setHistory([]); }
    });
  };
  /** A rule change or the restart: the main process runs it, then the rules (and the page) are read again. */
  const owner = (request: Parameters<NasBridge['control']>[0], done?: string): void => {
    if (!bridge || busy) return;
    setBusy(true);
    void bridge.control(request).then((reply) => {
      setBusy(false);
      if (!reply.ok) { setNote({ kind: 'error', text: reply.error }); return; }
      loadRules();
      void bridge.control({ method: 'permissions-status' }).then((status) => { take(status); if (done && status.ok) setNote({ kind: 'info', text: done }); });
    });
  };

  if (!bridge) return <section className="card"><p className="notice" role="note">{t('permissions.noBridge')}</p></section>;

  const running = state.diagnostics?.daemon?.permissions;
  const isApproved = view?.source === 'approved';
  const isLockdown = view?.source === 'lockdown' || view?.lockdown === true || running?.source === 'lockdown' || running?.lockdown === true;
  const lockdownReason = view?.error ?? running?.error ?? '';
  const syncedApproved = !!view && isApproved && state.link === 'online' && (
    running ? running.source === 'approved' && running.digest === view.digest : view.runningDigest === view.digest
  );
  const restartPending = !!view && !isLockdown && (
    (isApproved && (state.link !== 'online' || (running !== undefined && !syncedApproved))) ||
    (view.source === 'config' && running?.source === 'approved')
  );
  // The engine's own report of local desktop control (absent from an engine that does not send it).
  const desktop = running?.desktop;
  const desktopRestart = desktop?.restartRequired === true && !isLockdown;
  const working = view ? (view.proposal?.summary ?? view.effective) : undefined;
  const localRead = working ? (working.localReadRoots ?? working.readRoots) : [];
  const localWrite = working ? (working.localWriteRoots ?? working.writeRoots) : [];
  const remoteRead = working ? (working.remoteReadRoots ?? working.readRoots) : [];
  const remoteWrite = working ? (working.remoteWriteRoots ?? working.writeRoots) : [];

  const unackedBroad = view?.proposal
    ? view.proposal.broad.filter((folder) => !isBroadAcked(folder, view.proposal!.acknowledged))
    : [];

  const folders = (targetScope: 'local' | 'remote', kind: RootKind, roots: string[]): ReactNode => {
    const scopeLabel = t(`permissions.scope.${targetScope}`);
    const kindLabel = t(kind === 'read' ? 'permissions.readRoots' : 'permissions.writeRoots');
    return (
      <div>
        <h4>{kindLabel}</h4>
        {roots.length === 0 ? <p className="muted">{t('permissions.noFolders')}</p> : (
          <ul className="tool-list">
            {roots.map((folder) => (
              <li key={`${targetScope}-${kind}-${folder}`} className="row">
                <bdi className="ltr mono grow" style={{ overflowWrap: 'anywhere' }}>{folder}</bdi>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy}
                  aria-label={`${t('permissions.remove')} (${scopeLabel}, ${kindLabel}): ${folder}`}
                  onClick={() => act({ method: 'permissions-root-remove', kind, folder, scope: targetScope })}
                >
                  {t('permissions.remove')}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  return (
    <>
      <p className="page-intro">{t('permissions.intro')}</p>
      <p className="notice" role="note">{t('permissions.separate')}</p>
      {busy ? <p className="page-intro" role="status">{t('permissions.working')}</p> : null}
      {note ? <p className="notice" role={note.kind === 'error' ? 'alert' : 'status'}>{note.kind === 'error' ? t('permissions.failed') : ''}{note.text}</p> : null}
      {view === null || working === undefined ? <p className="page-intro" role="status">{t('permissions.loading')}</p> : (
        <>
          <section className="card" aria-labelledby="perm-force">
            <div className="detail-head">
              <h2 id="perm-force" className="grow">{t('permissions.inForce')}</h2>
              <Badge tone={isLockdown ? 'bad' : isApproved ? 'ok' : 'idle'}>
                {isLockdown ? t('permissions.lockdownBadge') : isApproved ? t('permissions.on') : t('permissions.off')}
              </Badge>
            </div>
            <dl className="kv">
              <dt>{t('permissions.row.source')}</dt>
              <dd>{t(isLockdown ? 'permissions.source.lockdown' : isApproved ? 'permissions.source.policy' : 'permissions.source.config')}</dd>
              {view.digest ? <><dt>{t('permissions.row.digest')}</dt><dd><bdi className="ltr mono">{view.digest.slice(0, 12)}</bdi></dd></> : null}
              {view.approvedAt ? <><dt>{t('permissions.row.approved')}</dt><dd>{dateTime(view.approvedAt)}</dd></> : null}
            </dl>
            {isLockdown ? (
              <div className="notice stack stack-top" role="alert">
                <p>{t('permissions.lockdownAlert')}{lockdownReason}</p>
                <div className="row">
                  {view.proposal && view.proposal.errors.length === 0 ? (
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={() => act({ method: 'permissions-approve', digest: view.proposal!.digest })}>{t('permissions.approve')}</button>
                  ) : null}
                  <button type="button" className="btn" disabled={busy} onClick={() => act({ method: 'permissions-revoke' })}>{t('permissions.resetToConfig')}</button>
                </div>
              </div>
            ) : view.error ? (
              <p className="notice stack-top" role="alert">{t('permissions.untrusted')}{view.error}</p>
            ) : null}
            {syncedApproved && !isLockdown ? <p className="notice stack-top" data-tone="ok" role="status">{t('permissions.synced')}</p> : null}
            {restartPending ? <p className="notice stack-top" data-tone="warn" role="status">{t('permissions.restart')}</p> : null}
            {desktopRestart && !restartPending ? <p className="notice stack-top" data-tone="warn" role="status">{t('permissions.desktopRestart')}</p> : null}
            {restartPending || desktopRestart ? (
              <div className="row stack-top">
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => owner({ method: 'engine-restart' }, t('permissions.restarted'))}>
                  {busy ? t('permissions.restarting') : t('permissions.restartNow')}
                </button>
              </div>
            ) : null}
          </section>

          {view.proposal ? (
            <section className="card" aria-labelledby="perm-proposal">
              <h2 id="perm-proposal">{t('permissions.proposal')}</h2>
              <p className="muted">{t('permissions.proposalFrom')}<bdi className="ltr mono">{view.proposal.source}</bdi>{view.proposal.createdAt ? ` · ${dateTime(view.proposal.createdAt)}` : ''}</p>
              {view.proposal.diff.length === 0 ? <p className="muted">{t('permissions.noChanges')}</p> : (
                <ul className="tool-list">{view.proposal.diff.map((line) => <li key={line} dir="ltr" className="mono" style={{ overflowWrap: 'anywhere' }}>{line}</li>)}</ul>
              )}
              {view.proposal.errors.length > 0 || unackedBroad.length > 0 ? (
                <div className="notice stack-top">
                  <strong>{t('permissions.problems')}</strong>
                  <ul>
                    {view.proposal.errors.map((error) => <li key={error} dir="ltr">{error}</li>)}
                    {unackedBroad.map((folder) => <li key={`broad-${folder}`}>{t('permissions.broadUnacknowledged')}<bdi dir="ltr" style={{ overflowWrap: 'anywhere' }}>{folder}</bdi></li>)}
                  </ul>
                </div>
              ) : null}
              <div className="row stack-top">
                <button type="button" className="btn btn-primary" disabled={busy || view.proposal.errors.length > 0} onClick={() => act({ method: 'permissions-approve', digest: view.proposal!.digest })}>{t('permissions.approve')}</button>
                <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => act({ method: 'permissions-discard' })}>{t('permissions.discard')}</button>
              </div>
            </section>
          ) : null}

          <section className="card" aria-labelledby="perm-tools">
            <h2 id="perm-tools">{t('permissions.tools')}</h2>
            <p className="muted">{t('permissions.toolsHint')}</p>
            <fieldset disabled={busy}>
              <legend>{t('permissions.appScope')}</legend>
              <p>{t('permissions.appHint')}</p>
              {working.desktopApps.map(name => (
                <div className="row" key={name}>
                  <bdi dir="ltr" style={{ overflowWrap: 'anywhere' }}>{name}</bdi>
                  <span>{working.desktopTiers[name.toLowerCase()] ?? 'observe'}</span>
                  <button type="button" className="btn btn-ghost" onClick={() => setAppName(name)}>{t('permissions.appEdit')}</button>
                  <button type="button" className="btn btn-ghost" onClick={() => act({ method: 'permissions-app', name, tier: 'remove' })}>{t('permissions.appRemove')}</button>
                </div>
              ))}
              <div className="row">
                <input dir="ltr" aria-label={t('permissions.appScope')} placeholder="notepad.exe" maxLength={64} value={appName} onChange={e => setAppName(e.target.value)} />
                {(['observe', 'interact'] as const).map(tier => (
                  <button type="button" className="btn btn-ghost" key={tier} disabled={!/^[a-z0-9][a-z0-9 ._-]{0,59}\.exe$/i.test(appName)}
                    onClick={() => act({ method: 'permissions-app', name: appName, tier })}>{t(tier === 'observe' ? 'permissions.appObserve' : 'permissions.appInteract')}</button>
                ))}
              </div>
            </fieldset>
            {working.desktopLocalConfigured === false ? <p className="notice" role="note">{t('permissions.desktopPrerequisite')}</p> : null}
            {desktop ? (
              <div role="group" aria-label={t('permissions.desktopLocal')} className="row stack-top">
                <span className="grow">{t('permissions.desktopLocal')}</span>
                <span className="muted">{`${t('permissions.desktopApps')}: ${desktop.apps}`}</span>
                <Badge tone={desktop.restartRequired ? 'warn' : desktop.running ? 'ok' : 'idle'}>
                  {desktop.restartRequired ? t('permissions.desktopWaiting') : desktop.running ? t('permissions.desktopRunning') : t('permissions.desktopNone')}
                </Badge>
              </div>
            ) : null}
            <ul className="tool-list">
              {PERMISSION_TOOLS.map((name) => {
                const on = working.tools[name];
                const label = t(`permissions.tool.${name}`);
                const desktopNotLive = name === 'computer' && on && !view.proposal && desktop !== undefined && !desktop.running;
                return (
                  <li key={name}>
                    <div role="group" aria-label={label} className="row">
                      <span className="grow">{label}</span>
                      <Badge tone={desktopNotLive ? 'warn' : on ? 'ok' : 'idle'}>
                        {desktopNotLive ? (desktop.restartRequired ? t('permissions.desktopWaiting') : t('permissions.desktopNone')) : on ? t('permissions.on') : t('permissions.off')}
                      </Badge>
                      <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => act({ method: 'permissions-tool', name, on: !on })}>{on ? t('permissions.turnOff') : t('permissions.turnOn')}</button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="card" aria-labelledby="perm-rules">
            <div className="row">
              <h2 id="perm-rules" className="grow">{t('permissions.rules')}</h2>
              <button type="button" className="btn btn-ghost" disabled={busy || (rules === null && rulesError === null)} onClick={() => { setRules(null); setRulesError(null); loadRules(); }}>{t('permissions.rulesRefresh')}</button>
            </div>
            <p className="muted">{t('permissions.rulesHint')}</p>
            {rulesError !== null ? <p className="notice" role="status">{t('permissions.rulesUnavailable')}: {rulesError}</p> : rules === null ? <p className="muted" role="status">{t('permissions.loading')}</p> : (
              <div className="row" aria-live="polite">
                <Badge tone={rules.some((rule) => !rule.expired) ? 'ok' : 'idle'}>{t('permissions.rulesActive')}: {rules.filter((rule) => !rule.expired).length}</Badge>
                <Badge tone="idle">{t('permissions.rulesExpired')}: {rules.filter((rule) => rule.expired).length}</Badge>
              </div>
            )}
            {rulesError === null && rules !== null && (rules.length === 0 ? <p className="muted">{t('permissions.rulesNone')}</p> : (
              <ul className="tool-list">
                {rules.map((rule) => {
                  const key = `${rule.origin}-${rule.reason}`;
                  const limitId = `rule-limit-${rule.origin}-${rule.reason.replace(/[^a-z0-9]+/gi, '-')}`;
                  return (
                    <li key={key} className="stack">
                      <div className="row">
                        <Badge tone={rule.expired ? 'idle' : 'ok'}>{t(`permissions.ruleOrigin.${rule.origin}`)}</Badge>
                        <bdi dir="ltr" className="grow" style={{ overflowWrap: 'anywhere' }}>{rule.reason}</bdi>
                      </div>
                      <div className="row">
                        <span className="muted grow">
                          {`${t('permissions.ruleGranted')}: ${dateTime(rule.grantedAt)} · `}
                          {rule.expired ? t('permissions.ruleExpired') : rule.expiresAt ? `${t('permissions.ruleExpires')}: ${dateTime(rule.expiresAt)}` : t('permissions.ruleNoLimit')}
                        </span>
                        <label htmlFor={limitId}>{t('permissions.ruleLimit')}</label>
                        <select id={limitId} className="input" disabled={busy} value="" onChange={(event) => {
                          const raw = event.target.value;
                          const limit = (RULE_LIMITS as readonly (number | string)[]).find((item) => String(item) === raw) as RuleLimit | undefined;
                          if (limit !== undefined) owner({ method: 'approval-rule-expiry', origin: rule.origin, reason: rule.reason, limit });
                        }}>
                          <option value="" disabled>{t('permissions.ruleLimit')}</option>
                          {RULE_LIMITS.map((item) => <option key={String(item)} value={String(item)}>{t(`permissions.ruleLimit.${item}`)}</option>)}
                        </select>
                        <button type="button" className="btn btn-ghost" disabled={busy}
                          aria-label={`${t('permissions.ruleRevoke')}: ${rule.reason}`}
                          onClick={() => owner({ method: 'approval-rule-revoke', origin: rule.origin, reason: rule.reason })}>{t('permissions.ruleRevoke')}</button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ))}
          </section>

          <section className="card" aria-labelledby="perm-history">
            <div className="detail-head">
              <h2 id="perm-history" className="grow">{t('permissions.history')}</h2>
              <button type="button" className="btn btn-ghost" onClick={loadHistory}>{history === null ? t('permissions.historyShow') : t('permissions.historyRefresh')}</button>
            </div>
            <p className="muted">{t('permissions.historyHint')}</p>
            {history === null ? null : history.length === 0 ? <p className="muted">{t('permissions.historyEmpty')}</p> : (
              <ul className="tool-list">
                {history.map((entry, index) => (
                  <li key={`${entry.at}-${index}`} className="stack">
                    <div className="row">
                      <span className="muted">{dateTime(entry.at)}</span>
                      <Badge tone={entry.tool.endsWith('refused') || entry.tool.includes('deny') ? 'bad' : entry.tool.includes('approv') || entry.tool.includes('standing') ? 'ok' : 'idle'}>
                        <bdi dir="ltr">{entry.tool}</bdi>
                      </Badge>
                      <span className="muted">{entry.origin === 'local' || entry.origin === 'remote' ? t(`permissions.ruleOrigin.${entry.origin}`) : entry.origin}</span>
                    </div>
                    <bdi dir="ltr" className="mono" style={{ overflowWrap: 'anywhere' }}>{entry.detail}</bdi>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card" aria-labelledby="perm-folders">
            <h2 id="perm-folders">{t('permissions.folders')}</h2>
            <p className="muted">{t('permissions.foldersHint')}</p>
            <div className="perm-scopes stack-top">
              <div className="stack">
                <h3>{t('permissions.localFolders')}</h3>
                {folders('local', 'read', localRead)}
                {folders('local', 'write', localWrite)}
              </div>
              <div className="stack">
                <h3>{t('permissions.remoteFolders')}</h3>
                {folders('remote', 'read', remoteRead)}
                {folders('remote', 'write', remoteWrite)}
              </div>
            </div>
            <div className="stack stack-top">
              <p className="muted">{t('permissions.scopeHint')}</p>
              <div className="row">
                <Segmented<RootScope>
                  legend={t('permissions.scopeLabel')}
                  value={scope}
                  onChange={setScope}
                  options={ROOT_SCOPES.map((item) => ({ value: item, label: t(`permissions.scope.${item}`) }))}
                />
                <button type="button" className="btn" disabled={busy} onClick={() => act({ method: 'permissions-root-add', kind: 'read', scope })}>{t('permissions.addRead')}</button>
                <button type="button" className="btn" disabled={busy} onClick={() => act({ method: 'permissions-root-add', kind: 'write', scope })}>{t('permissions.addWrite')}</button>
              </div>
            </div>
          </section>

          <section className="card">
            <div className="row">
              <button type="button" className="btn" disabled={busy} onClick={() => act({ method: 'permissions-import' })}>{t('permissions.import')}</button>
              <span className="muted grow">{t('permissions.importHint')}</span>
            </div>
            {isApproved || isLockdown ? (
              <div className="row stack-top">
                <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => act({ method: 'permissions-revoke' })}>{t('permissions.revoke')}</button>
                <span className="muted grow">{t('permissions.revokeHint')}</span>
              </div>
            ) : null}
          </section>

          {view.protectedFolders.length > 0 ? (
            <section className="card" aria-labelledby="perm-protected">
              <h2 id="perm-protected">{t('permissions.protected')}</h2>
              <p className="muted">{t('permissions.protectedHint')}</p>
              <ul className="tool-list">{view.protectedFolders.map((folder) => <li key={folder} dir="ltr" className="mono">{folder}</li>)}</ul>
            </section>
          ) : null}
        </>
      )}
    </>
  );
}
