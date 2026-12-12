import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ApiReply } from '../../shared/api';
import { parsePermissionsStatus, type PermissionsView } from '../../shared/permissions';
import { Badge } from '../components/Badge';
import { ConfirmButton } from '../components/Confirm';
import { Mascot } from '../components/Mascot';
import { useApp } from '../state/app-state';
import type { Tone } from '../state/mascot-state';
import { useRemote, type Remote } from '../state/remote';
import { CopyCommand } from './CopyCommand';
import { useStepTransition } from './motion';
import { STEP_IDS, evaluateSteps, mascotFor, readiness, remoteMode, stepKey, type Fact, type Loaded, type RemoteChoice, type StepId, type StepView, type Text, type WizardData, type WorkspaceTestState } from './steps';
import '../design/workbench.css';

const CODE = /^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$/;

const loaded = <T,>(remote: Remote<T>): Loaded<T> =>
  remote.data !== undefined ? { status: 'ok', value: remote.data } : remote.error !== undefined ? { status: 'error', error: remote.error } : { status: 'loading' };

/** Opens the wizard once per start of the app while it has never been completed (the main process says so in the first snapshot). */
export function useFirstRunWizard(): void {
  const { firstRun } = useApp();
  const done = useRef(false);
  useEffect(() => {
    if (!firstRun || done.current) return;
    done.current = true;
    if (window.location.hash !== '#/setup') window.location.hash = '#/setup';
  }, [firstRun]);
}

function TextValue({ value }: { value: Text }): ReactNode {
  const { t } = useApp();
  return 'text' in value ? (value.ltr ? <bdi className="ltr mono">{value.text}</bdi> : <>{value.text}</>) : <>{t(value.key, value.params)}</>;
}

function Facts({ facts }: { facts: Fact[] }): ReactNode {
  const { t } = useApp();
  if (facts.length === 0) return null;
  return (
    <dl className="kv wizard-facts">
      {facts.map((fact, index) => (
        <div className="wizard-fact" key={`${fact.label}-${index}`} data-tone={fact.tone ?? 'idle'}>
          <dt>{t(fact.label)}</dt><dd><TextValue value={fact.value} /></dd>
        </div>
      ))}
    </dl>
  );
}

function ResumeAction({ onDone }: { onDone: () => void }): ReactNode {
  const { bridge, t } = useApp();
  const [reply, setReply] = useState<ApiReply<{ output: string }> | null>(null);
  const [busy, setBusy] = useState(false);
  if (!bridge) return null;
  const resume = (): void => { setBusy(true); void bridge.control('resume').then((answer) => { setReply(answer); setBusy(false); onDone(); }); };
  return (
    <div className="stack">
      <div><ConfirmButton label={t('wizard.resume')} question={t('wizard.resumeConfirm')} yes={t('wizard.resumeYes')} danger={false} className="btn" busy={busy} onConfirm={resume} /></div>
      {reply ? <p className="notice" data-tone={reply.ok ? 'ok' : undefined} role={reply.ok ? 'status' : 'alert'}>{reply.ok ? t('wizard.resumeDone') : `${t('common.error')} ${reply.error}`}</p> : null}
    </div>
  );
}

function DesktopResumeAction({ onDone }: { onDone: () => void }): ReactNode {
  const { bridge, t } = useApp();
  const [reply, setReply] = useState<ApiReply<{ output: string }> | null>(null);
  const [busy, setBusy] = useState(false);
  if (!bridge) return null;
  const resume = (): void => { setBusy(true); void bridge.control({ method: 'desktop-resume' }).then((answer) => { setReply(answer); setBusy(false); onDone(); }); };
  return (
    <div className="stack">
      <div><ConfirmButton label={t('wizard.desktopResumeBtn')} question={t('wizard.desktopResumeConfirm')} yes={t('wizard.desktopResumeYes')} danger={false} className="btn" busy={busy} onConfirm={resume} /></div>
      {reply ? <p className="notice" data-tone={reply.ok ? 'ok' : undefined} role={reply.ok ? 'status' : 'alert'}>{reply.ok ? t('wizard.desktopResumeDone') : `${t('common.error')} ${reply.error}`}</p> : null}
    </div>
  );
}

function StepBody({ view, actions }: { view: StepView; actions?: ReactNode }): ReactNode {
  const { t } = useApp();
  return (
    <>
      <p className="muted">{t(`wizard.about.${view.id}`)}</p>
      {view.id === 'welcome' ? (
        <ul className="plain-list">
          <li>{t('wizard.welcome.point1')}</li><li>{t('wizard.welcome.point2')}</li><li>{t('wizard.welcome.point3')}</li>
        </ul>
      ) : null}
      <Facts facts={view.facts} />
      {view.detail ? (<><h3>{t('wizard.answer')}</h3><pre className="code ltr">{view.detail}</pre></>) : null}
      {view.fixes.length > 0 ? (
        <>
          <h3>{t('wizard.whatToDo')}</h3>
          <ul className="wizard-fixes">
            {view.fixes.map((fix, index) => (
              <li key={`${fix.text}-${index}`}>
                <p>{t(fix.text, fix.params)}</p>
                {fix.command ? <CopyCommand command={fix.command} label={t(fix.text, fix.params)} /> : null}
              </li>
            ))}
          </ul>
          <p className="muted">{t('wizard.ownerOnly')}</p>
        </>
      ) : null}
      {actions}
    </>
  );
}

const TONE_TEXT: Record<Tone, 'wizard.tone.ok' | 'wizard.tone.warn' | 'wizard.tone.bad' | 'wizard.tone.idle'> = { ok: 'wizard.tone.ok', active: 'wizard.tone.idle', warn: 'wizard.tone.warn', bad: 'wizard.tone.bad', idle: 'wizard.tone.idle' };

export function Wizard(): ReactNode {
  const { state, request, bridge, t, num, dir, settings, setSettings, dateTime } = useApp();
  const link = state.link;
  const [index, setIndex] = useState(0);
  const [finished, setFinished] = useState(false);
  const [remoteChoice, setRemoteChoice] = useState<RemoteChoice>('undecided');
  const [workspaceTest, setWorkspaceTest] = useState<WorkspaceTestState>({ status: 'idle' });
  const [permissions, setPermissions] = useState<Loaded<PermissionsView>>({ status: 'loading' });
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const panel = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const stepButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const moveFocus = useRef<'heading' | 'step' | null>(null);
  const rtl = dir === 'rtl';

  // The permissions status comes from the daemon's own command line through the main process, never from a file this window reads.
  const readPermissions = useCallback(async (): Promise<Loaded<PermissionsView>> => {
    if (!bridge) return { status: 'error', error: 'This window has no bridge to the daemon.' };
    try {
      const reply = await bridge.control({ method: 'permissions-status' });
      if (!reply.ok) return { status: 'error', error: reply.error };
      return { status: 'ok', value: parsePermissionsStatus(reply.value.output) };
    } catch (error) {
      return { status: 'error', error: error instanceof Error ? error.message : String(error) };
    }
  }, [bridge]);
  const permissionRead = useRef(0);
  const loadPermissions = useCallback(async (): Promise<void> => {
    const seq = ++permissionRead.current;
    const result = await readPermissions();
    if (seq === permissionRead.current) setPermissions(result);
  }, [readPermissions]);
  useEffect(() => {
    const seq = ++permissionRead.current;
    let active = true;
    void readPermissions().then((result) => {
      if (active && seq === permissionRead.current) setPermissions(result);
    });
    return () => { active = false; };
  }, [readPermissions, link, state.diagnostics?.daemon?.permissions?.digest, state.diagnostics?.daemon?.permissions?.source]);

  const local = useRemote(`setup.local:${link}`, () => request({ method: 'setup.local' }), true);
  const config = useRemote('setup.config', () => request({ method: 'setup.config' }), true);
  const identity = useRemote(`setup.identity:${link}`, () => request({ method: 'connector.identity' }), true);
  const desktop = useRemote(`setup.desktop:${link}`, () => request({ method: 'setup.desktop' }), true);
  const base: WizardData = { state, local: loaded(local), config: loaded(config), identity: loaded(identity), permissions, desktop: loaded(desktop), remote: null, workspaceTest, remoteChoice };
  // An unlinked key install is never asked about the relay: the answer would be an error, and asking would be contact it must not make.
  const linked = remoteMode(base) === 'linked' && config.data?.cliBuilt === true;
  const remote = useRemote(`setup.remote:${link}:${linked}`, () => request({ method: 'setup.remote' }), linked);

  const data: WizardData = { ...base, remote: linked ? loaded(remote) : null };
  const views = evaluateSteps(data);
  const gate = readiness(views);
  const id: StepId = STEP_IDS[index] ?? 'welcome';
  const view = id === 'ready' ? null : views[id];
  const reloadStep = (): void => {
    if (id === 'install') config.reload();
    if (id === 'health') { local.reload(); desktop.reload(); }
    if (id === 'identity' || id === 'remote-link') { identity.reload(); config.reload(); }
    if (id === 'workspaces' || id === 'review' || id === 'consent') void loadPermissions();
    if (id === 'authorize' || id === 'connection-test') { remote.reload(); local.reload(); }
  };

  useStepTransition(panel, index, rtl);
  useEffect(() => {
    if (moveFocus.current === 'heading') heading.current?.focus();
    if (moveFocus.current === 'step') stepButtons.current[index]?.focus();
    moveFocus.current = null;
  }, [index]);

  const go = (next: number, focus: 'heading' | 'step'): void => { moveFocus.current = focus; setIndex(Math.max(0, Math.min(STEP_IDS.length - 1, next))); };
  const onStepKey = (event: KeyboardEvent<HTMLButtonElement>): void => {
    const next = stepKey(index, event.key, rtl);
    if (next === null) return;
    event.preventDefault();
    go(next, 'step');
  };
  const finish = (): void => {
    if (!gate.allowed) return;
    setSettings({ ...settings, setup: { completedAt: new Date().toISOString() } });
    setFinished(true);
  };

  const run = (work: () => Promise<void>): void => {
    setBusy(true); setNote(null);
    void work().catch((error: unknown) => setNote(error instanceof Error ? error.message : String(error))).finally(() => setBusy(false));
  };
  const control = async (request_: Parameters<NonNullable<typeof bridge>['control']>[0]): Promise<boolean> => {
    if (!bridge) { setNote('This window has no bridge to the daemon.'); return false; }
    const reply = await bridge.control(request_);
    if (!reply.ok) { setNote(reply.error); return false; }
    if (reply.value.canceled) { setNote(t('permissions.canceled')); return false; }
    return true;
  };
  const addFolder = (kind: 'read' | 'write'): void => run(async () => { await control({ method: 'permissions-root-add', kind, scope: 'both' }); await loadPermissions(); });
  const approve = (digest: string): void => run(async () => {
    if (await control({ method: 'permissions-approve', digest })) {
      // The running daemon picks the approved policy up by itself; look a few times before saying it has not.
      for (let attempt = 0; attempt < 4; attempt += 1) { await loadPermissions(); await new Promise((resolve) => setTimeout(resolve, 800)); }
    }
    await loadPermissions();
  });
  const testWorkspace = (): void => {
    setWorkspaceTest({ status: 'running' });
    void request({ method: 'setup.testWorkspace' }).then((reply) => setWorkspaceTest(reply.ok ? { status: 'done', result: reply.value } : { status: 'error', error: reply.error }));
  };
  const setLink = (on: boolean): void => run(async () => { await control({ method: on ? 'remote-link-on' : 'remote-link-off' }); identity.reload(); config.reload(); remote.reload(); });
  const approveCode = (): void => {
    if (!CODE.test(code.trim())) { setNote(t('wizard.authorize.codeInvalid')); return; }
    run(async () => {
      const reply = await request({ method: 'connector.approve', code: code.trim() });
      if (!reply.ok) { setNote(reply.error); return; }
      setNote(t('wizard.authorize.approved', { client: reply.value.client || 'ChatGPT' }));
      setCode(''); remote.reload();
    });
  };

  const relayHost = config.data?.remote.relayHost ?? null;
  const proposal = permissions.status === 'ok' ? permissions.value.proposal : null;
  const desktopStatus = desktop.data?.available ? desktop.data.status : undefined;

  let actions: ReactNode = null;
  if (id === 'health') {
    actions = (
      <div className="stack stack-top">
        {view?.verdict === 'wizard.health.halted' ? <ResumeAction onDone={local.reload} /> : null}
        {desktopStatus?.stop?.stopped ? <DesktopResumeAction onDone={desktop.reload} /> : null}
      </div>
    );
  } else if (id === 'workspaces') {
    actions = (
      <div className="row">
        <button type="button" className="btn" disabled={busy || !bridge} onClick={() => addFolder('write')}>{t('wizard.workspaces.addWrite')}</button>
        <button type="button" className="btn btn-ghost" disabled={busy || !bridge} onClick={() => addFolder('read')}>{t('wizard.workspaces.addRead')}</button>
        <a className="btn btn-ghost" href="#/permissions">{t('nav.permissions')}</a>
      </div>
    );
  } else if (id === 'consent') {
    actions = proposal ? (
      <div className="row"><button type="button" className="btn btn-primary" disabled={busy} onClick={() => approve(proposal.digest)}>{t('permissions.approve')}</button></div>
    ) : null;
  } else if (id === 'workspace-test') {
    actions = <div><button type="button" className="btn btn-primary" disabled={workspaceTest.status === 'running'} onClick={testWorkspace}>{t('wizard.test.run')}</button></div>;
  } else if (id === 'remote-link') {
    const mode = remoteMode(data);
    actions = (
      <div className="row">
        {mode === 'linked'
          ? <button type="button" className="btn" disabled={busy} onClick={() => setLink(false)}>{t('wizard.remote.unlinkBtn')}</button>
          : <button type="button" className="btn btn-primary" disabled={busy || identity.data?.deviceId === null} onClick={() => setLink(true)}>{t('wizard.remote.linkBtn')}</button>}
        {mode !== 'linked' ? <button type="button" className="btn btn-ghost" onClick={() => setRemoteChoice('local-only')}>{t('wizard.remote.localOnlyBtn')}</button> : null}
      </div>
    );
  } else if (id === 'authorize' && remoteMode(data) === 'linked') {
    actions = (
      <div className="stack">
        {relayHost ? (<><p className="muted">{t('wizard.authorize.urlLabel')}</p><CopyCommand command={`https://${relayHost}/mcp`} label={t('wizard.authorize.urlLabel')} /></>) : null}
        <form className="command-row" onSubmit={(event) => { event.preventDefault(); approveCode(); }}>
          <label className="visually-hidden" htmlFor="wizard-code">{t('wizard.authorize.codeLabel')}</label>
          <input id="wizard-code" className="input ltr mono" value={code} onChange={(event) => setCode(event.target.value)} autoComplete="off" spellCheck={false} placeholder="ABCD-2345" />
          <button type="submit" className="btn" disabled={busy}>{busy ? t('wizard.authorize.approving') : t('wizard.authorize.approveBtn')}</button>
        </form>
      </div>
    );
  }

  const mascot = mascotFor(view?.tone ?? (gate.allowed ? 'ok' : 'warn'), view?.checking ?? false, id === 'ready' && finished);
  const title = t(`wizard.step.${id}`);

  return (
    <div className="wizard">
      <p className="page-intro">{t('wizard.intro')}</p>
      <nav aria-label={t('wizard.stepsLabel')}>
        <ol className="wizard-steps">
          {STEP_IDS.map((step, position) => {
            const tone: Tone = step === 'ready' ? (settings.setup.completedAt ? 'ok' : gate.allowed ? 'ok' : 'idle') : views[step].checking ? 'idle' : views[step].tone;
            return (
              <li key={step}>
                <button type="button" ref={(element) => { stepButtons.current[position] = element; }} className="wizard-step" data-tone={tone}
                  aria-current={position === index ? 'step' : undefined} tabIndex={position === index ? 0 : -1} onKeyDown={onStepKey} onClick={() => go(position, 'heading')}>
                  <span className="wizard-step-number" aria-hidden="true">{num(position + 1)}</span>
                  <span className="wizard-step-label">{t(`wizard.step.${step}`)}</span>
                  <span className="visually-hidden">{t(TONE_TEXT[tone])}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>
      <p className="visually-hidden">{t('wizard.keysHint')}</p>

      <section className="card wizard-panel" ref={panel} aria-labelledby="wizard-step-title">
        <div className="wizard-head">
          <Mascot pose={mascot.pose} enter={mascot.enter} loop={mascot.loop} />
          <div className="stack">
            <p className="muted">{t('wizard.stepOf', { n: num(index + 1), total: num(STEP_IDS.length) })}</p>
            <h2 id="wizard-step-title" ref={heading} tabIndex={-1}>{title}</h2>
            <div aria-live="polite">
              {view ? <Badge tone={view.tone}>{t(view.verdict)}</Badge>
                : <Badge tone={finished || settings.setup.completedAt ? 'ok' : gate.allowed ? 'ok' : 'warn'}>{t(finished ? 'wizard.ready.done' : gate.allowed ? 'wizard.ready.pass' : 'wizard.ready.blocked')}</Badge>}
            </div>
          </div>
        </div>

        {view ? <StepBody view={view} actions={actions} /> : (
          <>
            <p className="page-intro">{t(finished ? 'wizard.ready.doneText' : 'wizard.about.ready')}</p>
            <h3>{t('wizard.ready.gatesHeading')}</h3>
            <ul className="plain-list">
              {STEP_IDS.filter((step): step is Exclude<StepId, 'ready'> => step !== 'ready').filter((step) => gate.failing.includes(step) || ['install', 'health', 'identity', 'workspaces', 'consent', 'workspace-test', 'remote-link', 'connection-test'].includes(step)).map((step) => {
                const item = views[step];
                return (
                  <li key={step}>
                    <span className="grow">{t(`wizard.step.${step}`)}</span>
                    <Badge tone={item.checking ? 'idle' : item.tone}>{t(item.checking ? 'wizard.checking' : item.verdict)}</Badge>
                    {gate.failing.includes(step) ? <button type="button" className="btn btn-ghost" onClick={() => go(STEP_IDS.indexOf(step), 'heading')}>{t('wizard.ready.jumpTo')}</button> : null}
                  </li>
                );
              })}
            </ul>
            {!gate.allowed ? <p className="notice" role="note">{t('wizard.ready.blockedHint')}</p> : null}
            {settings.setup.completedAt ? <p className="muted">{t('wizard.lastCompleted', { at: dateTime(settings.setup.completedAt) })}</p> : null}
          </>
        )}
        {note ? <p className="notice" role="status">{note}</p> : null}

        <div className="wizard-nav">
          <button type="button" className="btn" onClick={() => go(index - 1, 'heading')} disabled={index === 0}>{t('wizard.back')}</button>
          {view ? <button type="button" className="btn btn-ghost" onClick={reloadStep}>{t('wizard.again')}</button> : null}
          <span className="grow" />
          <a className="btn btn-ghost" href="#/overview">{t(finished ? 'wizard.toOverview' : 'wizard.later')}</a>
          {id === 'ready'
            ? (finished ? null : <button type="button" className="btn btn-primary" disabled={!gate.allowed} aria-disabled={!gate.allowed} onClick={finish}>{t('wizard.ready.finishBtn')}</button>)
            : <button type="button" className="btn btn-primary" onClick={() => go(index + 1, 'heading')}>{t('wizard.next')}</button>}
        </div>
      </section>
    </div>
  );
}

/** The Settings card that re-opens the wizard and says when it was last completed. */
export function SetupCard(): ReactNode {
  const { settings, t, dateTime } = useApp();
  return (
    <section className="card" aria-labelledby="set-setup">
      <h2 id="set-setup">{t('wizard.settingsTitle')}</h2>
      <p className="page-intro">{settings.setup.completedAt ? t('wizard.lastCompleted', { at: dateTime(settings.setup.completedAt) }) : t('wizard.neverCompleted')}</p>
      <div><a className="btn" href="#/setup">{t('wizard.runAgain')}</a></div>
    </section>
  );
}
