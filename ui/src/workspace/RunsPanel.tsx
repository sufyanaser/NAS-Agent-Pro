import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { ApiReply } from '../../shared/api';
import type { RunRecord, SessionInfo } from '../../shared/api-workbench';
import { Badge } from '../components/Badge';
import { useApp } from '../state/app-state';
import type { Tone } from '../state/mascot-state';
import { argsFromText } from './file-edit';
import { Untrusted } from './parts';

export const RUN_TONE: Record<string, Tone> = { running: 'warn', succeeded: 'ok', failed: 'bad', timeout: 'bad', cancelled: 'idle', interrupted: 'warn' };
const RUN_WAIT_SECONDS = 10; // the first answer of run_command and verify
const POLL_WAIT_SECONDS = 5; // each later run_status waits this long for the run to end

export function RunStatusBadge({ status }: { status: string }): ReactNode {
  const { t } = useApp();
  const known = ['running', 'succeeded', 'failed', 'timeout', 'cancelled', 'interrupted'].includes(status);
  return <Badge tone={RUN_TONE[status] ?? 'idle'}>{known ? t(`ws.run.${status as 'running'}`) : status}</Badge>;
}

/** One command run: its stored status and output, followed through run_status while it is still running. */
export function RunView({ runId, initial, onFinished }: { runId: string; initial?: RunRecord; onFinished: () => void }): ReactNode {
  const { request, t, dateTime } = useApp();
  const [run, setRun] = useState<RunRecord | undefined>(initial);
  const [error, setError] = useState<string | null>(null);
  const [cancel, setCancel] = useState<ApiReply<{ cancelled: boolean }> | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      let current = initial;
      if (!current) {
        const first = await request({ method: 'ws.runStatus', runId, waitSeconds: 0 });
        if (!active) return;
        if (!first.ok) { setError(first.error); return; }
        current = first.value; setRun(current);
      }
      let polled = false;
      while (active && current.status === 'running') {
        polled = true;
        const next = await request({ method: 'ws.runStatus', runId, waitSeconds: POLL_WAIT_SECONDS });
        if (!active) return;
        if (!next.ok) { setError(next.error); return; }
        current = next.value; setRun(current);
      }
      if (active && polled) onFinished();
    })();
    return () => { active = false; };
    // The run is identified by its id; initial and onFinished are read once when it starts.
  }, [runId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <p className="notice" role="alert"><strong>{t('ws.refused')}</strong> <span className="ltr">{error}</span></p>;
  if (!run) return <p className="page-intro" role="status">{t('common.loading')}</p>;
  return (
    <div className="stack ws-run">
      <div className="detail-head">
        <h4 className="ltr mono">{run.command}{run.args.length > 0 ? ` ${run.args.join(' ')}` : ''}</h4>
        <RunStatusBadge status={run.status} />
        {run.status === 'running' ? <span className="muted" role="status">{t('ws.following')}</span> : null}
      </div>
      <dl className="kv">
        <dt>{t('ws.runId')}</dt><dd className="ltr mono">{run.id}</dd>
        <dt>{t('ws.exitCode')}</dt><dd className="ltr">{run.exitCode ?? t('common.dash')}</dd>
        {run.startedAt ? <><dt>{t('ws.started')}</dt><dd><time dateTime={run.startedAt}>{dateTime(run.startedAt)}</time></dd></> : null}
        {run.finishedAt ? <><dt>{t('ws.finished')}</dt><dd><time dateTime={run.finishedAt}>{dateTime(run.finishedAt)}</time></dd></> : null}
      </dl>
      {run.status === 'running' ? (
        <div className="row">
          <button type="button" className="btn btn-danger" onClick={() => { void request({ method: 'ws.runCancel', runId }).then(setCancel); }}>{t('ws.cancelRun')}</button>
          {cancel ? <span role="status">{cancel.ok ? t(cancel.value.cancelled ? 'ws.cancelSent' : 'ws.cancelNot') : `${t('ws.refused')} ${cancel.error}`}</span> : null}
        </div>
      ) : null}
      {run.output ? <Untrusted text={run.output} label={t('ws.output')} /> : <p className="muted">{t('ws.noOutput')}</p>}
    </div>
  );
}

export function RunsPanel({ sessionId, info, commands, open, onChanged }: { sessionId: string; info: SessionInfo; commands: string[]; open: boolean; onChanged: () => void }): ReactNode {
  const { request, t, dateTime } = useApp();
  const [command, setCommand] = useState(commands[0] ?? '');
  const [argsText, setArgsText] = useState('');
  const [checks, setChecks] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<{ id: string; initial?: RunRecord } | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);

  const started = (reply: ApiReply<RunRecord>): void => {
    setBusy(false);
    if (!reply.ok) { setRefusal(reply.error); return; }
    setRefusal(null); setShown({ id: reply.value.id, initial: reply.value }); onChanged();
  };
  const run = (event: FormEvent): void => {
    event.preventDefault();
    if (!command) return;
    setBusy(true);
    void request({ method: 'ws.run', sessionId, command, args: argsFromText(argsText), waitSeconds: RUN_WAIT_SECONDS }).then(started);
  };
  const verify = (event: FormEvent): void => {
    event.preventDefault();
    if (checks.length === 0) return;
    setBusy(true);
    void request({ method: 'ws.verify', sessionId, checks, waitSeconds: RUN_WAIT_SECONDS }).then(started);
  };
  const last = info.lastVerification;

  return (
    <div className="stack">
      <section aria-labelledby="ws-verified" className="stack">
        <h4 id="ws-verified">{t('ws.verification')}</h4>
        <div className="row">
          <Badge tone={info.verified ? 'ok' : last ? 'warn' : 'idle'}>{t(info.verified ? 'ws.verifiedYes' : last ? (last.passed ? 'ws.verifiedStale' : 'ws.verifiedFailed') : 'ws.verifiedNever')}</Badge>
          {last ? <span className="muted">{t('ws.verifiedAt', { at: dateTime(last.at), checks: last.detail })}</span> : null}
        </div>
      </section>

      {open ? (
        commands.length === 0 ? <p className="notice" role="note">{t('ws.noCommands')}</p> : (
          <div className="ws-forms">
            <form className="stack" onSubmit={run} aria-labelledby="ws-run">
              <h4 id="ws-run">{t('ws.runCommand')}</h4>
              <label htmlFor="ws-command">{t('ws.command')}</label>
              <select id="ws-command" className="input ltr" value={command} onChange={(event) => setCommand(event.target.value)}>
                {commands.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
              <label htmlFor="ws-args">{t('ws.args')}</label>
              <textarea id="ws-args" className="input textarea ltr mono" rows={3} value={argsText} onChange={(event) => setArgsText(event.target.value)} spellCheck={false} aria-describedby="ws-args-hint" />
              <p id="ws-args-hint" className="muted">{t('ws.argsHint')}</p>
              <div><button type="submit" className="btn btn-primary" disabled={busy || !command}>{t('ws.run')}</button></div>
            </form>
            <form className="stack" onSubmit={verify} aria-labelledby="ws-verify">
              <h4 id="ws-verify">{t('ws.verify')}</h4>
              <fieldset className="ws-checks">
                <legend className="visually-hidden">{t('ws.verifyChecks')}</legend>
                {commands.map((name) => (
                  <label className="switch-row ltr" key={name}>
                    <input type="checkbox" checked={checks.includes(name)} onChange={(event) => setChecks((current) => (event.target.checked ? [...current, name] : current.filter((entry) => entry !== name)))} />{name}
                  </label>
                ))}
              </fieldset>
              <p className="muted">{t('ws.verifyHint')}</p>
              <div><button type="submit" className="btn btn-primary" disabled={busy || checks.length === 0}>{t('ws.verifyRun')}</button></div>
            </form>
          </div>
        )
      ) : null}
      {refusal ? <p className="notice" role="alert"><strong>{t('ws.refused')}</strong> <span className="ltr">{refusal}</span></p> : null}
      {shown ? <RunView key={shown.id} runId={shown.id} initial={shown.initial} onFinished={onChanged} /> : null}

      <section aria-labelledby="ws-recent" className="stack">
        <h4 id="ws-recent">{t('ws.recentRuns')}</h4>
        {info.recentRuns.length === 0 ? <p className="page-intro">{t('ws.noRuns')}</p> : (
          <ul className="plain-list">
            {info.recentRuns.map((entry) => (
              <li key={entry.id}>
                <button type="button" className="row-button ltr mono" onClick={() => setShown({ id: entry.id })} aria-label={`${t('ws.showRun')}: ${entry.command}`}>{entry.command}</button>
                <RunStatusBadge status={entry.status} />
                {entry.startedAt ? <span className="muted"><time dateTime={entry.startedAt}>{dateTime(entry.startedAt)}</time></span> : null}
                {entry.exitCode !== null ? <span className="muted ltr">{t('ws.exitShort', { code: entry.exitCode })}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
