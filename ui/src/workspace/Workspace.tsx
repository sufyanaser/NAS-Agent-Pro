import { useState, type FormEvent, type ReactNode } from 'react';
import type { ApiReply } from '../../shared/api';
import type { SessionRecord } from '../../shared/api-workbench';
import { StatusBadge } from '../components/Badge';
import { ConfirmButton } from '../components/Confirm';
import { Empty } from '../components/Empty';
import { Segmented } from '../components/Segmented';
import { useApp } from '../state/app-state';
import { useRemote } from '../state/remote';
import { workspaceRoots } from './file-edit';
import { FilesPanel } from './FilesPanel';
import { ChangesPanel, CheckpointsPanel, GitPanel } from './HistoryPanels';
import { Outcome } from './parts';
import { RunsPanel } from './RunsPanel';
import '../design/workbench.css';

type Panel = 'files' | 'commands' | 'checkpoints' | 'git' | 'changes';

function OpenSession({ roots, onOpened }: { roots: string[]; onOpened: (session: SessionRecord) => void }): ReactNode {
  const { request, t } = useApp();
  const [workspace, setWorkspace] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<ApiReply<SessionRecord> | null>(null);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!workspace.trim()) return;
    setBusy(true);
    void request({ method: 'ws.open', workspace: workspace.trim(), ...(label.trim() ? { label: label.trim() } : {}) }).then((answer) => {
      setReply(answer); setBusy(false);
      if (answer.ok) { setWorkspace(''); setLabel(''); onOpened(answer.value); }
    });
  };
  return (
    <form className="stack" onSubmit={submit} aria-labelledby="ws-open">
      <h3 id="ws-open">{t('ws.openTitle')}</h3>
      <label htmlFor="ws-open-path">{t('ws.openPath')}</label>
      <input id="ws-open-path" className="input ltr mono" value={workspace} onChange={(event) => setWorkspace(event.target.value)} maxLength={500} required />
      {roots.length > 0 ? (
        <div className="stack">
          <span className="muted">{t('ws.roots')}</span>
          <div className="chips">{roots.map((root) => <button type="button" key={root} className="chip chip-button ltr mono" onClick={() => setWorkspace(root)} aria-label={`${t('ws.useRoot')}: ${root}`}>{root}</button>)}</div>
        </div>
      ) : null}
      <label htmlFor="ws-open-label">{t('ws.openLabel')}</label>
      <input id="ws-open-label" className="input" value={label} onChange={(event) => setLabel(event.target.value)} maxLength={120} />
      <p className="muted">{t('ws.openHint')}</p>
      <div><button type="submit" className="btn btn-primary" disabled={busy || !workspace.trim()}>{t('ws.openButton')}</button></div>
      {reply && !reply.ok ? <Outcome reply={reply} /> : null}
    </form>
  );
}

function SessionView({ sessionId, commands, git, onListChanged }: { sessionId: string; commands: string[]; git: boolean; onListChanged: () => void }): ReactNode {
  const { request, t, num, dateTime } = useApp();
  const [tick, setTick] = useState(0);
  const [panel, setPanel] = useState<Panel>('files');
  const [closeReply, setCloseReply] = useState<ApiReply<SessionRecord> | null>(null);
  const info = useRemote(`session:${sessionId}:${tick}`, () => request({ method: 'ws.session', sessionId }), true, true);
  const refresh = (): void => { setTick((n) => n + 1); onListChanged(); };

  if (info.error && !info.data) return <section className="card"><p className="notice" role="alert"><strong>{t('ws.refused')}</strong> <span className="ltr">{info.error}</span></p></section>;
  if (!info.data) return <section className="card"><p className="page-intro" role="status">{t('common.loading')}</p></section>;
  const value = info.data;
  const session = value.session;
  const open = session.status === 'open';
  const panels: { value: Panel; label: string }[] = [
    ...(open ? [{ value: 'files' as const, label: t('ws.panel.files') }] : []),
    { value: 'commands', label: t('ws.panel.commands') },
    { value: 'checkpoints', label: t('ws.panel.checkpoints') },
    ...(open && git ? [{ value: 'git' as const, label: t('ws.panel.git') }] : []),
    { value: 'changes', label: t('ws.panel.changes') },
  ];
  const current: Panel = panels.some((entry) => entry.value === panel) ? panel : panels[0]!.value;
  const close = (): void => { void request({ method: 'ws.close', sessionId }).then((answer) => { setCloseReply(answer); refresh(); }); };

  return (
    <section className="card ws-session" aria-labelledby="ws-session-title">
      <div className="detail-head">
        <h2 id="ws-session-title"><bdi className="ltr mono">{session.workspace}</bdi></h2>
        <StatusBadge status={session.status}>{t(open ? 'ws.statusOpen' : 'ws.statusClosed')}</StatusBadge>
        <StatusBadge status={value.verified ? 'verified' : 'idle'}>{t(value.verified ? 'ws.verifiedYes' : 'ws.verifiedNo')}</StatusBadge>
      </div>
      <dl className="kv">
        {session.label ? <><dt>{t('ws.label')}</dt><dd>{session.label}</dd></> : null}
        <dt>{t('ws.sessionId')}</dt><dd><bdi className="ltr mono">{session.id}</bdi></dd>
        <dt>{t('ws.changeCount')}</dt><dd>{num(value.changeCount)}</dd>
        <dt>{t('ws.created')}</dt><dd><time dateTime={session.createdAt}>{dateTime(session.createdAt)}</time></dd>
        <dt>{t('ws.updated')}</dt><dd><time dateTime={session.updatedAt}>{dateTime(session.updatedAt)}</time></dd>
      </dl>
      <div className="row stack-top">
        <button type="button" className="btn" onClick={refresh}>{t('common.refresh')}</button>
        {open ? <ConfirmButton label={t('ws.closeSession')} question={t('ws.closeConfirm')} yes={t('ws.closeYes')} onConfirm={close} /> : <span className="muted">{t('ws.closedHint')}</span>}
      </div>
      {closeReply && !closeReply.ok ? <Outcome reply={closeReply} /> : null}
      <div className="stack-top">
        <Segmented<Panel> legend={t('ws.panels')} value={current} onChange={setPanel} options={panels} />
      </div>
      <div className="stack-top">
        {current === 'files' ? <FilesPanel sessionId={sessionId} onChanged={refresh} /> : null}
        {current === 'commands' ? <RunsPanel sessionId={sessionId} info={value} commands={commands} open={open} onChanged={refresh} /> : null}
        {current === 'checkpoints' ? <CheckpointsPanel sessionId={sessionId} info={value} open={open} onChanged={refresh} /> : null}
        {current === 'git' ? <GitPanel sessionId={sessionId} onChanged={refresh} /> : null}
        {current === 'changes' ? <ChangesPanel info={value} /> : null}
      </div>
    </section>
  );
}

/**
 * The agent workspace: the daemon's own interactive sessions for this PC, driven step by step through the same local tools ChatGPT uses
 * (session_*, fs_*, run_command, verify, checkpoint_create, rollback, git). The daemon's policy, path guard, journal and audit decide and
 * record everything; this screen never touches a file or starts a program itself.
 */
export function Workspace(): ReactNode {
  const { state, request, t, dateTime } = useApp();
  const online = state.link === 'online';
  const [tick, setTick] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const list = useRemote(`sessions:${tick}`, () => request({ method: 'ws.sessions' }), online, true);
  const caps = useRemote('setup.local', () => request({ method: 'setup.local' }), online);
  if (!online) return <section className="card"><p className="notice" role="note">{t('common.notConnected')}</p></section>;

  const sessions = list.data?.sessions ?? [];
  const roots = caps.data ? workspaceRoots(caps.data.readRoots, caps.data.writeRoots) : [];
  const chosen = selected && sessions.some((session) => session.id === selected) ? selected : null;
  return (
    <>
      <p className="page-intro">{t('ws.intro')}</p>
      <div className="split">
        <section className="card" aria-labelledby="ws-sessions">
          <div className="detail-head"><h2 id="ws-sessions" className="grow">{t('ws.sessions')}</h2><button type="button" className="btn" onClick={() => setTick((n) => n + 1)}>{t('common.refresh')}</button></div>
          <p className="muted">{t('ws.scope')}</p>
          {list.error ? <p className="notice" role="alert"><strong>{t('ws.refused')}</strong> <span className="ltr">{list.error}</span></p> : null}
          {list.data && sessions.length === 0 ? (
            <Empty compact title={t('ws.noSessions')} text={t('ws.noSessionsText')} />
          ) : null}
          {sessions.length > 0 ? (
            <ul className="plain-list">
              {sessions.map((session) => (
                <li key={session.id} data-selected={session.id === chosen}>
                  <button type="button" className="row-button ltr mono grow" aria-pressed={session.id === chosen} onClick={() => setSelected(session.id)}>{session.label ?? session.workspace}</button>
                  <StatusBadge status={session.status}>{t(session.status === 'open' ? 'ws.statusOpen' : 'ws.statusClosed')}</StatusBadge>
                  <span className="muted"><time dateTime={session.updatedAt}>{dateTime(session.updatedAt)}</time></span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
        <section className="card" aria-label={t('ws.openTitle')}>
          <OpenSession roots={roots} onOpened={(session) => { setSelected(session.id); setTick((n) => n + 1); }} />
        </section>
      </div>
      {chosen ? <SessionView key={chosen} sessionId={chosen} commands={list.data?.commands ?? []} git={list.data?.git === true} onListChanged={() => setTick((n) => n + 1)} /> : null}
    </>
  );
}
