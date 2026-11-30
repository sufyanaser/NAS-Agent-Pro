import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ApiReply } from '../../shared/api';
import { Badge } from '../components/Badge';
import { ConfirmButton } from '../components/Confirm';
import { Mascot } from '../components/Mascot';
import { useApp } from '../state/app-state';
import type { Tone } from '../state/mascot-state';
import { useRemote, type Remote } from '../state/remote';
import { CopyCommand } from './CopyCommand';
import { useStepTransition } from './motion';
import { STEP_IDS, evaluateSteps, mascotFor, stepKey, type Fact, type Loaded, type StepId, type StepView, type Text, type WizardData } from './steps';
import '../design/workbench.css';

const loaded = <T,>(remote: Remote<T>): Loaded<T> =>
  remote.data !== undefined ? { status: 'ok', value: remote.data } : remote.error !== undefined ? { status: 'error', error: remote.error } : { status: 'loading' };

/** Opens the wizard once per start of the app while it has never been completed (the main process says so in the first snapshot). */
export function useFirstRunWizard(): void {
  const { firstRun, request } = useApp();
  const done = useRef(false);
  useEffect(() => {
    if (!firstRun || done.current) return;
    done.current = true;
    if (window.location.hash !== '#/setup') window.location.hash = '#/setup';
    // A copy made by the installer registers itself on the shared relay: the first thing its owner needs is the link for ChatGPT.
    void request({ method: 'setup.config' }).then((reply) => {
      if (reply.ok && reply.value.remote.enrolled && window.location.hash === '#/setup') window.location.hash = '#/connect';
    }).catch(() => undefined);
  }, [firstRun, request]);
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

function StepBody({ view, actions }: { view: StepView; actions?: ReactNode }): ReactNode {
  const { t } = useApp();
  return (
    <>
      <p className="muted">{t(`wizard.about.${view.id}`)}</p>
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
  const { state, request, t, num, dir, settings, setSettings, dateTime } = useApp();
  const link = state.link;
  const [index, setIndex] = useState(0);
  const [health, setHealth] = useState(false);
  const [finished, setFinished] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const stepButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const moveFocus = useRef<'heading' | 'step' | null>(null);
  const rtl = dir === 'rtl';

  // Every check repeats when the daemon connection changes, so the wizard follows a daemon that is started meanwhile.
  const local = useRemote(`setup.local:${link}`, () => request({ method: 'setup.local' }), true);
  const config = useRemote('setup.config', () => request({ method: 'setup.config' }), true);
  const remoteWanted = config.data?.remote.configured === true && config.data.cliBuilt;
  const remote = useRemote(`setup.remote:${link}`, () => request({ method: 'setup.remote' }), remoteWanted);
  const hub = useRemote(`setup.hub:${health}:${link}`, () => request({ method: 'setup.hub', health }), true);
  const desktop = useRemote(`setup.desktop:${link}`, () => request({ method: 'setup.desktop' }), true);
  const task = useRemote('setup.task', () => request({ method: 'setup.task' }), true);

  const data: WizardData = { state, local: loaded(local), config: loaded(config), remote: remoteWanted ? loaded(remote) : null, hub: loaded(hub), desktop: loaded(desktop), task: loaded(task) };
  const views = evaluateSteps(data);
  const id: StepId = STEP_IDS[index] ?? 'daemon';
  const view = id === 'finish' ? null : views[id];
  const reloadStep = (): void => {
    if (id === 'daemon' || id === 'access') local.reload();
    if (id === 'relay') { config.reload(); remote.reload(); }
    if (id === 'hub') hub.reload();
    if (id === 'computer') { local.reload(); desktop.reload(); config.reload(); }
    if (id === 'service') task.reload();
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
    setSettings({ ...settings, setup: { completedAt: new Date().toISOString() } });
    setFinished(true);
  };

  const summary = (Object.values(views) as StepView[]);
  const mascot = mascotFor(view?.tone ?? 'ok', view?.checking ?? false, id === 'finish' && finished);
  const title = t(`wizard.step.${id}`);
  const actions = id === 'daemon' && view?.verdict === 'wizard.daemon.halted' ? <ResumeAction onDone={local.reload} />
    : id === 'hub' && !health ? (
      <div className="stack stack-top">
        <p className="page-intro">{t('wizard.hub.healthHint')}</p>
        <div><button type="button" className="btn" onClick={() => setHealth(true)}>{t('wizard.hub.checkHealth')}</button></div>
      </div>
    ) : null;

  return (
    <div className="wizard">
      <p className="page-intro">{t('wizard.intro')}</p>
      <nav aria-label={t('wizard.stepsLabel')}>
        <ol className="wizard-steps">
          {STEP_IDS.map((step, position) => {
            const tone: Tone = step === 'finish' ? (settings.setup.completedAt ? 'ok' : 'idle') : views[step].checking ? 'idle' : views[step].tone;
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
              {view ? <Badge tone={view.tone}>{t(view.verdict)}</Badge> : <Badge tone={finished || settings.setup.completedAt ? 'ok' : 'idle'}>{t(finished ? 'wizard.finish.done' : 'wizard.finish.ready')}</Badge>}
            </div>
          </div>
        </div>

        {view ? <StepBody view={view} actions={actions} /> : (
          <>
            <p className="page-intro">{t(finished ? 'wizard.finish.doneText' : 'wizard.about.finish')}</p>
            <ul className="plain-list">
              {summary.map((item) => (
                <li key={item.id}><span className="grow">{t(`wizard.step.${item.id}`)}</span><Badge tone={item.checking ? 'idle' : item.tone}>{t(item.checking ? 'wizard.checking' : item.verdict)}</Badge></li>
              ))}
            </ul>
            {settings.setup.completedAt ? <p className="muted">{t('wizard.lastCompleted', { at: dateTime(settings.setup.completedAt) })}</p> : null}
          </>
        )}

        <div className="wizard-nav">
          <button type="button" className="btn" onClick={() => go(index - 1, 'heading')} disabled={index === 0}>{t('wizard.back')}</button>
          {view ? <button type="button" className="btn btn-ghost" onClick={reloadStep}>{t('wizard.again')}</button> : null}
          <span className="grow" />
          <a className="btn btn-ghost" href="#/overview">{t(finished ? 'wizard.toOverview' : 'wizard.later')}</a>
          {id === 'finish'
            ? (finished ? null : <button type="button" className="btn btn-primary" onClick={finish}>{t('wizard.finish')}</button>)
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
