import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { PERMISSION_TOOLS, parsePermissionsStatus, type PermissionsControl, type PermissionsView, type RootKind } from '../../shared/permissions';
import type { NasBridge } from '../../shared/contracts';
import { Badge } from '../components/Badge';
import { useApp } from '../state/app-state';

type Reply = Awaited<ReturnType<NasBridge['control']>>;
type Note = { kind: 'error' | 'info'; text: string };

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
  const [busy, setBusy] = useState(false);

  const take = useCallback((reply: Reply): void => {
    if (!reply.ok) { setNote({ kind: 'error', text: reply.error }); return; }
    if (reply.value.canceled) { setNote({ kind: 'info', text: t('permissions.canceled') }); return; }
    try { setView(parsePermissionsStatus(reply.value.output)); setNote(null); }
    catch (error) { setNote({ kind: 'error', text: error instanceof Error ? error.message : String(error) }); }
  }, [t]);

  useEffect(() => {
    if (!bridge) return undefined;
    let live = true;
    void bridge.control({ method: 'permissions-status' }).then((reply) => { if (live) take(reply); });
    return () => { live = false; };
  }, [bridge, take]);

  const act = (request: PermissionsControl): void => {
    if (!bridge || busy) return;
    setBusy(true);
    void bridge.control(request).then((reply) => { setBusy(false); take(reply); });
  };

  if (!bridge) return <section className="card"><p className="notice" role="note">{t('permissions.noBridge')}</p></section>;

  const running = state.diagnostics?.daemon?.permissions;
  const restartPending = !!view && !!running && (view.source === 'policy' ? running.source !== 'policy' || running.digest !== view.digest : running.source === 'policy');
  const working = view ? (view.proposal?.summary ?? view.effective) : undefined;

  const folders = (kind: RootKind, roots: string[]): ReactNode => (
    <div>
      <h3>{t(kind === 'read' ? 'permissions.readRoots' : 'permissions.writeRoots')}</h3>
      {roots.length === 0 ? <p className="muted">{t('permissions.noFolders')}</p> : (
        <ul className="tool-list">
          {roots.map((folder) => (
            <li key={folder} className="row">
              <bdi className="ltr mono grow">{folder}</bdi>
              <button type="button" className="btn btn-ghost" disabled={busy} aria-label={`${t('permissions.remove')}: ${folder}`} onClick={() => act({ method: 'permissions-root-remove', kind, folder })}>{t('permissions.remove')}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );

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
              <Badge tone={view.source === 'policy' ? 'ok' : 'idle'}>{view.source === 'policy' ? t('permissions.on') : t('permissions.off')}</Badge>
            </div>
            <dl className="kv">
              <dt>{t('permissions.row.source')}</dt><dd>{t(view.source === 'policy' ? 'permissions.source.policy' : 'permissions.source.config')}</dd>
              {view.digest ? <><dt>{t('permissions.row.digest')}</dt><dd><bdi className="ltr mono">{view.digest.slice(0, 12)}</bdi></dd></> : null}
              {view.approvedAt ? <><dt>{t('permissions.row.approved')}</dt><dd>{dateTime(view.approvedAt)}</dd></> : null}
            </dl>
            {view.error ? <p className="notice" role="alert">{t('permissions.untrusted')}{view.error}</p> : null}
            {restartPending ? <p className="notice" role="status">{t('permissions.restart')}</p> : null}
          </section>

          {view.proposal ? (
            <section className="card" aria-labelledby="perm-proposal">
              <h2 id="perm-proposal">{t('permissions.proposal')}</h2>
              <p className="muted">{t('permissions.proposalFrom')}<bdi className="ltr mono">{view.proposal.source}</bdi>{view.proposal.createdAt ? ` · ${dateTime(view.proposal.createdAt)}` : ''}</p>
              {view.proposal.diff.length === 0 ? <p className="muted">{t('permissions.noChanges')}</p> : (
                <ul className="tool-list">{view.proposal.diff.map((line) => <li key={line} dir="ltr" className="mono">{line}</li>)}</ul>
              )}
              {view.proposal.errors.length > 0 || view.proposal.broad.some((folder) => !view.proposal!.acknowledged.includes(folder)) ? (
                <div className="notice">
                  <strong>{t('permissions.problems')}</strong>
                  <ul>
                    {view.proposal.errors.map((error) => <li key={error} dir="ltr">{error}</li>)}
                    {view.proposal.broad.filter((folder) => !view.proposal!.acknowledged.includes(folder)).map((folder) => <li key={`broad-${folder}`} dir="ltr">{`${t('permissions.broadUnacknowledged')}${folder}`}</li>)}
                  </ul>
                </div>
              ) : null}
              <div className="row stack-top">
                <button type="button" className="btn" disabled={busy || view.proposal.errors.length > 0} onClick={() => act({ method: 'permissions-approve', digest: view.proposal!.digest })}>{t('permissions.approve')}</button>
                <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => act({ method: 'permissions-discard' })}>{t('permissions.discard')}</button>
              </div>
            </section>
          ) : null}

          <section className="card" aria-labelledby="perm-tools">
            <h2 id="perm-tools">{t('permissions.tools')}</h2>
            <p className="muted">{t('permissions.toolsHint')}</p>
            <ul className="tool-list">
              {PERMISSION_TOOLS.map((name) => {
                const on = working.tools[name];
                const label = t(`permissions.tool.${name}`);
                return (
                  <li key={name}>
                    <div role="group" aria-label={label} className="row">
                      <span className="grow">{label}</span>
                      <Badge tone={on ? 'ok' : 'idle'}>{on ? t('permissions.on') : t('permissions.off')}</Badge>
                      <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => act({ method: 'permissions-tool', name, on: !on })}>{on ? t('permissions.turnOff') : t('permissions.turnOn')}</button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="card" aria-labelledby="perm-folders">
            <h2 id="perm-folders">{t('permissions.folders')}</h2>
            <p className="muted">{t('permissions.foldersHint')}</p>
            {folders('read', working.readRoots)}
            {folders('write', working.writeRoots)}
            <div className="row stack-top">
              <button type="button" className="btn" disabled={busy} onClick={() => act({ method: 'permissions-root-add', kind: 'read' })}>{t('permissions.addRead')}</button>
              <button type="button" className="btn" disabled={busy} onClick={() => act({ method: 'permissions-root-add', kind: 'write' })}>{t('permissions.addWrite')}</button>
            </div>
          </section>

          <section className="card">
            <div className="row">
              <button type="button" className="btn" disabled={busy} onClick={() => act({ method: 'permissions-import' })}>{t('permissions.import')}</button>
              <span className="muted grow">{t('permissions.importHint')}</span>
            </div>
            {view.source === 'policy' ? (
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
