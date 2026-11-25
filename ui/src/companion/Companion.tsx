import gsap from 'gsap';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import type { CompanionLayout } from '../../shared/contracts';
import { Icon } from '../components/Icon';
import { Mascot } from '../components/Mascot';
import { reducedMotion } from '../motion/mascot';
import { useApp } from '../state/app-state';
import { ApprovalsProvider, useApprovals } from '../state/approvals';
import { useClock } from '../state/clock';
import { deriveMascot, type MascotView } from '../state/mascot-state';
import { runCommand, type CommandEnv } from './commands';
import { useAnnouncements, useApprovalAnnouncement } from './speech';
import { PushToTalk } from '../voice/PushToTalk';
import { needsWindowsVoice, useVoice } from '../voice/useVoice';

const DRAG_THRESHOLD = 4;
const LOG_LIMIT = 40;

interface LogLine { id: number; tone: 'ok' | 'bad' | 'info' | 'echo'; text: string }

function Panel({ view, active, approvals, onClose }: { view: MascotView; active: { running: number; queued: number }; approvals: number | null; onClose: () => void }): ReactNode {
  const { state, t, num, request, bridge } = useApp();
  const [text, setText] = useState('');
  const [log, setLog] = useState<LogLine[]>([]);
  const [busy, setBusy] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const logEnd = useRef<HTMLDivElement>(null);
  const counter = useRef(0);

  useLayoutEffect(() => {
    const element = panel.current;
    if (!element || reducedMotion()) return;
    const tween = gsap.fromTo(element, { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.22, ease: 'power2.out', clearProps: 'opacity,transform' });
    return () => { tween.kill(); };
  }, []);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => { logEnd.current?.scrollIntoView({ block: 'end' }); }, [log]);

  const push = (lines: Omit<LogLine, 'id'>[]): void => setLog((current) => [...current, ...lines.map((entry) => ({ ...entry, id: ++counter.current }))].slice(-LOG_LIMIT));

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const command = text.trim();
    if (!command || busy) return;
    setText(''); setBusy(true);
    push([{ tone: 'echo', text: command }]);
    const env: CommandEnv = {
      state, t, num, request,
      control: (method) => (bridge ? bridge.control(method) : Promise.resolve({ ok: false as const, error: t('common.noBridge') })),
      openApp: (screen) => bridge?.openApp(screen),
    };
    void runCommand(command, env).then((result) => { push(result.lines.map((line) => ({ tone: result.tone, text: line }))); setBusy(false); input.current?.focus(); });
  };

  return (
    <div className="companion-panel" ref={panel} role="region" aria-label={t('app.name')}>
      <div className="companion-panel-head">
        <div>
          <strong>{t(view.heading)}</strong>
          <div className="muted">{active.running + active.queued > 0 ? t('companion.counts', { running: num(active.running), queued: num(active.queued) }) : t('companion.idleCounts')}</div>
          {approvals !== null && approvals > 0 ? <div className="companion-approvals">{t('approvals.waiting', { n: num(approvals) })} <button type="button" className="btn btn-ghost voice-link" onClick={() => bridge?.openApp('computer')}>{t('approvals.open')}</button></div> : null}
        </div>
        <div className="row">
          <button type="button" className="btn btn-ghost" onClick={() => bridge?.openApp()} aria-label={t('companion.openApp')} title={t('companion.openApp')}><Icon name="overview" size={18} /></button>
          <button type="button" className="btn btn-ghost" onClick={() => void bridge?.companion.dock()} aria-label={t('companion.dock')} title={t('companion.dock')}><Icon name="dock" size={18} /></button>
          <button type="button" className="btn btn-ghost" onClick={onClose} aria-label={t('companion.close')} title={t('companion.close')}><Icon name="close" size={18} /></button>
        </div>
      </div>
      <div className="companion-log" role="log" aria-label={t('companion.log')} aria-live="polite">
        {log.length === 0 ? <p className="muted log-hint">{t('companion.logHint')}</p> : log.map((entry) => <div key={entry.id} className={`log-line log-${entry.tone}`}>{entry.tone === 'echo' ? <span className="ltr mono">› {entry.text}</span> : entry.text}</div>)}
        <div ref={logEnd} />
      </div>
      <PushToTalk onCommand={(command) => { setText(command); input.current?.focus(); }} />
      <form className="companion-form" onSubmit={submit}>
        <label className="visually-hidden" htmlFor="companion-command">{t('companion.commandLabel')}</label>
        <input id="companion-command" ref={input} className="input wide ltr" value={text} placeholder={t('companion.commandPlaceholder')} autoComplete="off" spellCheck={false} onChange={(event) => setText(event.target.value)} />
        <button type="submit" className="btn" disabled={busy || text.trim() === ''}>{t('companion.run')}</button>
      </form>
    </div>
  );
}

/** The Mini & Pets window: the original character, driven by real daemon state, that can be dragged, docked, opened into a command panel, and (optionally) speaks. */
export function Companion(): ReactNode {
  return <ApprovalsProvider><CompanionWindow /></ApprovalsProvider>;
}

function CompanionWindow(): ReactNode {
  const { state, feed, settings, lang, t, num, bridge } = useApp();
  const approvals = useApprovals();
  const [layout, setLayout] = useState<CompanionLayout>({ mode: 'compact', edge: null });
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; moved: number; started: boolean } | null>(null);

  const now = useClock(feed);
  const view = deriveMascot(state, feed, now);
  const active = { running: state.counts.running ?? 0, queued: state.counts.queued ?? 0 };
  const voice = useVoice({ windows: needsWindowsVoice(settings.voice) });
  useAnnouncements(view, settings.companion.speak, lang, t, voice.say);
  useApprovalAnnouncement(approvals, settings.companion.speak, lang, (n) => t('approvals.spoken', { n }), voice.say);

  // The window title is how the operating system (and the checks) tell the companion apart from the main window.
  useEffect(() => { document.title = 'NAS Agent Pro Companion'; }, []);

  useEffect(() => {
    if (!bridge) return;
    let live = true;
    void bridge.companion.getLayout().then((value) => { if (live) setLayout(value); });
    const off = bridge.companion.onLayout(setLayout);
    return () => { live = false; off(); };
  }, [bridge]);

  const expanded = layout.mode === 'expanded';
  const setMode = (mode: 'compact' | 'expanded'): void => { void bridge?.companion.setMode(mode).then(setLayout); };

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => { if (event.key === 'Escape' && expanded) setMode('compact'); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // A docked companion leans toward its edge, so it reads as "tucked in" rather than as a smaller copy.
  useLayoutEffect(() => {
    const element = stage.current;
    if (!element || reducedMotion()) return;
    const rotation = layout.mode === 'docked' ? (layout.edge === 'left' ? -8 : layout.edge === 'right' ? 8 : 0) : 0;
    const tween = gsap.to(element, { rotation, duration: 0.3, ease: 'power2.out' });
    return () => { tween.kill(); };
  }, [layout.mode, layout.edge]);

  const down = (event: PointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.screenX, y: event.screenY, moved: 0, started: false };
  };
  const move = (event: PointerEvent<HTMLButtonElement>): void => {
    const current = drag.current;
    if (!current) return;
    const dx = event.screenX - current.x; const dy = event.screenY - current.y;
    if (dx === 0 && dy === 0) return;
    current.x = event.screenX; current.y = event.screenY; current.moved += Math.abs(dx) + Math.abs(dy);
    if (current.moved <= DRAG_THRESHOLD) return;
    if (!current.started) { current.started = true; if (stage.current && !reducedMotion()) gsap.to(stage.current, { scale: 1.08, duration: 0.12 }); }
    bridge?.companion.moveBy(dx, dy);
  };
  const up = (event: PointerEvent<HTMLButtonElement>): void => {
    const current = drag.current;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (!current) return;
    if (current.started) {
      void bridge?.companion.drop().then((next) => {
        setLayout(next);
        if (stage.current && !reducedMotion()) gsap.fromTo(stage.current, { scaleX: 1.08, scaleY: 0.9 }, { scaleX: 1, scaleY: 1, duration: 0.5, ease: 'elastic.out(1, 0.45)' });
      });
    } else setMode(expanded ? 'compact' : 'expanded');
  };
  const hover = (grow: boolean): void => { if (stage.current && !reducedMotion() && !drag.current) gsap.to(stage.current, { scale: grow ? 1.05 : 1, duration: 0.2, overwrite: 'auto' }); };
  // Keyboard users activate the button with Enter or Space; mouse clicks are handled by the pointer events above.
  const keyboardClick = (event: MouseEvent<HTMLButtonElement>): void => { if (event.detail === 0) setMode(expanded ? 'compact' : 'expanded'); };

  const counts = active.running + active.queued > 0 ? t('companion.counts', { running: num(active.running), queued: num(active.queued) }) : t('companion.idleCounts');
  const waiting = approvals !== null && approvals > 0 ? t('approvals.waiting', { n: num(approvals) }) : null;

  return (
    <div className="companion" data-mode={layout.mode} data-edge={layout.edge ?? ''}>
      <div className="companion-stage" ref={stage}>
        <button type="button" className="companion-character" aria-expanded={expanded} aria-label={t('companion.statusLabel', { text: `${t(view.heading)}. ${counts}${waiting ? `. ${waiting}` : ''}` })} title={t('companion.hint')}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerEnter={() => hover(true)} onPointerLeave={() => hover(false)} onClick={keyboardClick}>
          <Mascot pose={view.pose} enter={view.enter} loop={view.loop} />
          {active.running + active.queued > 0 ? <span className="companion-badge" aria-hidden="true">{num(active.running + active.queued)}</span> : null}
        </button>
        {layout.mode === 'compact' ? <div className="companion-status" data-tone={view.tone} role="status">{t(view.heading)}</div> : null}
        {layout.mode === 'compact' && waiting ? <div className="companion-status" data-tone="warn" role="status">{waiting}</div> : null}
      </div>
      {expanded ? <Panel view={view} active={active} approvals={approvals} onClose={() => setMode('compact')} /> : null}
    </div>
  );
}
