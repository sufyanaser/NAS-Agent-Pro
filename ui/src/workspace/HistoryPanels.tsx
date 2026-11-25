import { useState, type FormEvent, type ReactNode } from 'react';
import type { ApiReply } from '../../shared/api';
import type { GitOperation, GitResult, SessionInfo } from '../../shared/api-workbench';
import { Badge } from '../components/Badge';
import { useApp } from '../state/app-state';
import { argsFromText } from './file-edit';
import { ConfirmButton } from '../components/Confirm';
import { Outcome, Untrusted } from './parts';

/** A rollback the daemon refused because files changed outside the session: it touched nothing and listed them. */
export const conflictsOf = (reply: ApiReply<unknown> | null): string[] => {
  if (!reply?.ok) return [];
  const answer = (reply.value as { answer?: { rolledBack?: unknown; conflicts?: unknown } }).answer;
  return answer && answer.rolledBack === 0 && Array.isArray(answer.conflicts) ? answer.conflicts.filter((entry): entry is string => typeof entry === 'string') : [];
};

export function CheckpointsPanel({ sessionId, info, open, onChanged }: { sessionId: string; info: SessionInfo; open: boolean; onChanged: () => void }): ReactNode {
  const { request, t, num, dateTime } = useApp();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<ApiReply<unknown> | null>(null);
  const [lastTarget, setLastTarget] = useState<{ checkpointId: number } | { all: true } | null>(null);

  const create = (event: FormEvent): void => {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    void request({ method: 'ws.checkpoint', sessionId, name: name.trim() }).then((answer) => { setReply(answer); setBusy(false); if (answer.ok) { setName(''); onChanged(); } });
  };
  const rollback = (target: { checkpointId: number } | { all: true }, force = false): void => {
    setBusy(true); setLastTarget(target);
    void request({ method: 'ws.rollback', sessionId, ...target, force }).then((answer) => { setReply(answer); setBusy(false); if (answer.ok) onChanged(); });
  };
  const conflicts = conflictsOf(reply);

  return (
    <div className="stack">
      {open ? (
        <form className="row" onSubmit={create} aria-labelledby="ws-cp-new">
          <h4 id="ws-cp-new" className="visually-hidden">{t('ws.checkpointNew')}</h4>
          <label className="visually-hidden" htmlFor="ws-cp-name">{t('ws.checkpointName')}</label>
          <input id="ws-cp-name" className="input" value={name} placeholder={t('ws.checkpointName')} onChange={(event) => setName(event.target.value)} maxLength={100} />
          <button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>{t('ws.checkpointNew')}</button>
        </form>
      ) : null}
      <p className="muted">{t('ws.checkpointHint', { n: num(info.changeCount) })}</p>
      {info.checkpoints.length === 0 ? <p className="page-intro">{t('ws.noCheckpoints')}</p> : (
        <ul className="plain-list">
          {[...info.checkpoints].reverse().map((checkpoint) => (
            <li key={checkpoint.id}>
              <span className="grow">{checkpoint.name}</span>
              <span className="muted">{t('ws.checkpointAt', { seq: num(checkpoint.seq) })}</span>
              {checkpoint.at ? <span className="muted"><time dateTime={checkpoint.at}>{dateTime(checkpoint.at)}</time></span> : null}
              {open ? <ConfirmButton label={t('ws.rollbackTo')} question={t('ws.rollbackConfirm', { name: checkpoint.name })} yes={t('ws.rollbackYes')} busy={busy} onConfirm={() => rollback({ checkpointId: checkpoint.id })} /> : null}
            </li>
          ))}
        </ul>
      )}
      {open && info.changeCount > 0 ? (
        <div><ConfirmButton label={t('ws.rollbackAll')} question={t('ws.rollbackAllConfirm')} yes={t('ws.rollbackYes')} busy={busy} onConfirm={() => rollback({ all: true })} /></div>
      ) : null}
      {conflicts.length > 0 && lastTarget ? (
        <div className="stack">
          <p className="notice" role="alert">{t('ws.conflicts')}</p>
          <ul className="chips">{conflicts.map((path) => <li className="chip ltr mono" key={path}>{path}</li>)}</ul>
          <div><ConfirmButton label={t('ws.forceRollback')} question={t('ws.forceConfirm')} yes={t('ws.forceYes')} busy={busy} onConfirm={() => rollback(lastTarget, true)} /></div>
        </div>
      ) : null}
      <Outcome reply={reply} />
    </div>
  );
}

export function ChangesPanel({ info }: { info: SessionInfo }): ReactNode {
  const { t, num, dateTime } = useApp();
  if (info.recentChanges.length === 0) return <p className="page-intro">{t('ws.noChanges')}</p>;
  return (
    <div className="table-wrap">
      <table className="table">
        <caption className="visually-hidden">{t('ws.changes')}</caption>
        <thead><tr><th scope="col">#</th><th scope="col">{t('ws.changeOp')}</th><th scope="col">{t('ws.changePath')}</th><th scope="col">{t('ws.changeAt')}</th></tr></thead>
        <tbody>
          {[...info.recentChanges].reverse().map((change) => (
            <tr key={change.seq}>
              <td><bdi className="ltr">{num(change.seq)}</bdi></td>
              <td><bdi className="ltr">{change.op}{change.undone ? <> <Badge tone="idle">{t('ws.undone')}</Badge></> : null}</bdi></td>
              <td><bdi className="ltr mono">{change.path}</bdi></td>
              <td>{change.at ? <time dateTime={change.at}>{dateTime(change.at)}</time> : t('common.dash')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type GitAction = 'status' | 'diff' | 'log' | 'show' | 'branch' | 'switch' | 'add' | 'commit' | 'init';

export function GitPanel({ sessionId, onChanged }: { sessionId: string; onChanged: () => void }): ReactNode {
  const { request, t } = useApp();
  const [action, setAction] = useState<GitAction>('status');
  const [path, setPath] = useState('');
  const [staged, setStaged] = useState(false);
  const [stat, setStat] = useState(false);
  const [limit, setLimit] = useState(20);
  const [rev, setRev] = useState('HEAD');
  const [branch, setBranch] = useState('');
  const [create, setCreate] = useState(true);
  const [paths, setPaths] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ApiReply<GitResult> | null>(null);

  const operation = (): GitOperation | null => {
    switch (action) {
      case 'status': return { op: 'status' };
      case 'init': return { op: 'init' };
      case 'diff': return { op: 'diff', ...(path.trim() ? { path: path.trim() } : {}), staged, stat };
      case 'log': return { op: 'log', limit, ...(path.trim() ? { path: path.trim() } : {}) };
      case 'show': return rev.trim() ? { op: 'show', rev: rev.trim() } : null;
      case 'branch': return { op: 'branch' };
      case 'switch': return branch.trim() ? { op: 'branch', name: branch.trim(), create } : null;
      case 'add': { const list = argsFromText(paths); return list.length > 0 ? { op: 'add', paths: list } : null; }
      case 'commit': return message.trim() ? { op: 'commit', message } : null;
    }
  };
  const changes = action === 'switch' || action === 'add' || action === 'commit' || action === 'init';
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const op = operation();
    if (!op) return;
    setBusy(true);
    void request({ method: 'ws.git', sessionId, operation: op }).then((answer) => { setResult(answer); setBusy(false); if (answer.ok && changes) onChanged(); });
  };
  const ACTIONS: GitAction[] = ['status', 'diff', 'log', 'show', 'branch', 'switch', 'add', 'commit', 'init'];

  return (
    <form className="stack" onSubmit={submit}>
      <p className="muted">{t('ws.gitHint')}</p>
      <div className="row">
        <label htmlFor="ws-git-op">{t('ws.gitOperation')}</label>
        <select id="ws-git-op" className="input" value={action} onChange={(event) => { setAction(event.target.value as GitAction); setResult(null); }}>
          {ACTIONS.map((entry) => <option key={entry} value={entry}>{t(`ws.git.${entry}`)}</option>)}
        </select>
      </div>
      {action === 'diff' || action === 'log' ? (
        <>
          <label htmlFor="ws-git-path">{t('ws.gitPath')}</label>
          <input id="ws-git-path" className="input ltr mono" value={path} onChange={(event) => setPath(event.target.value)} maxLength={400} />
        </>
      ) : null}
      {action === 'diff' ? (
        <div className="row">
          <label className="switch-row"><input type="checkbox" checked={staged} onChange={(event) => setStaged(event.target.checked)} />{t('ws.gitStaged')}</label>
          <label className="switch-row"><input type="checkbox" checked={stat} onChange={(event) => setStat(event.target.checked)} />{t('ws.gitStat')}</label>
        </div>
      ) : null}
      {action === 'log' ? (<><label htmlFor="ws-git-limit">{t('ws.gitLimit')}</label><input id="ws-git-limit" className="input ltr" type="number" min={1} max={100} value={limit} onChange={(event) => setLimit(Math.max(1, Math.min(100, Number(event.target.value) || 1)))} /></>) : null}
      {action === 'show' ? (<><label htmlFor="ws-git-rev">{t('ws.gitRev')}</label><input id="ws-git-rev" className="input ltr mono" value={rev} onChange={(event) => setRev(event.target.value)} maxLength={100} /></>) : null}
      {action === 'switch' ? (
        <>
          <label htmlFor="ws-git-branch">{t('ws.gitBranch')}</label>
          <input id="ws-git-branch" className="input ltr mono" value={branch} onChange={(event) => setBranch(event.target.value)} maxLength={100} />
          <label className="switch-row"><input type="checkbox" checked={create} onChange={(event) => setCreate(event.target.checked)} />{t('ws.gitCreate')}</label>
        </>
      ) : null}
      {action === 'add' ? (<><label htmlFor="ws-git-paths">{t('ws.gitPaths')}</label><textarea id="ws-git-paths" className="input textarea ltr mono" rows={3} value={paths} onChange={(event) => setPaths(event.target.value)} spellCheck={false} /></>) : null}
      {action === 'commit' ? (<><label htmlFor="ws-git-message">{t('ws.gitMessage')}</label><textarea id="ws-git-message" className="input textarea" rows={3} value={message} onChange={(event) => setMessage(event.target.value)} maxLength={5000} /></>) : null}
      <div><button type="submit" className={changes ? 'btn btn-primary' : 'btn'} disabled={busy || operation() === null}>{t('ws.gitRun')}</button></div>
      {result && !result.ok ? <Outcome reply={result} /> : null}
      {result?.ok ? (
        <div className="stack">
          <div className="row"><Badge tone={result.value.ok ? 'ok' : 'bad'}>{t(result.value.ok ? 'ws.gitOk' : 'ws.gitFailed', { code: result.value.exitCode ?? '-' })}</Badge></div>
          {result.value.refused.length > 0 ? <p className="notice" role="note">{t('ws.gitRefused', { paths: result.value.refused.join(', ') })}</p> : null}
          <Untrusted text={result.value.output || t('ws.noOutput')} label={t('ws.output')} />
        </div>
      ) : null}
    </form>
  );
}
