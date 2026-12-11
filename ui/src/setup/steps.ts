// The setup wizard's checks as pure functions of what the daemon, its command line and the task scheduler really answered.
// Nothing here changes anything: a step that finds a problem describes it and gives the owner the exact command or setting to change.
import type { ConfigFlags, HubReport, LocalCapabilities, RemoteStatus, ScheduledTask, SetupDesktop } from '../../shared/api-workbench';
import type { DaemonState } from '../../shared/contracts';
import type { MessageKey } from '../i18n';
import type { Enter, Loop, Pose, Tone } from '../state/mascot-state';

export type Loaded<T> = { status: 'loading' } | { status: 'ok'; value: T } | { status: 'error'; error: string };

export interface WizardData {
  state: DaemonState;
  local: Loaded<LocalCapabilities>;
  config: Loaded<ConfigFlags>;
  remote: Loaded<RemoteStatus> | null; // null: not asked, because the relay is not configured or the command line is not built
  hub: Loaded<HubReport>;
  desktop: Loaded<SetupDesktop>;
  task: Loaded<ScheduledTask>;
}

export const STEP_IDS = ['daemon', 'access', 'relay', 'hub', 'computer', 'service', 'finish'] as const;
export type StepId = (typeof STEP_IDS)[number];

export type Text = { text: string; ltr?: boolean } | { key: MessageKey; params?: Record<string, string | number> };
export interface Fact { label: MessageKey; value: Text; tone?: Tone }
/** Something the owner can do. command: the exact text to run, shown copyable; the wizard never runs it. */
export interface Fix { text: MessageKey; params?: Record<string, string | number>; command?: string }
export interface StepView { id: StepId; tone: Tone; checking: boolean; verdict: MessageKey; facts: Fact[]; fixes: Fix[]; detail?: string }

export const TASK_NAME = 'NASAgentPro-Daemon';
const raw = (text: string): Text => ({ text, ltr: true });
const key = (name: MessageKey, params?: Record<string, string | number>): Text => ({ key: name, ...(params ? { params } : {}) });
const yesNo = (value: boolean): Text => key(value ? 'common.yes' : 'common.no');
const list = (items: string[]): Text => (items.length > 0 ? raw(items.join(', ')) : key('overview.none'));
const quote = (path: string): string => `"${path}"`;
/** A field the daemon did not report is said to be not reported; it is never filled in with a value that looks fine. */
const NOT_REPORTED: Text = { key: 'wizard.notReported' };

/** The daemon's own command line, as the owner would type it in the project folder. */
export function cli(flags: ConfigFlags | undefined, state: DaemonState, args: string): string {
  const cliPath = flags?.cliPath ?? 'dist\\src\\cli.js';
  const config = flags?.configPath ?? state.configPath ?? 'data\\config.json';
  return `node ${quote(cliPath)} ${args} --config ${quote(config)}`;
}

const value = <T,>(loaded: Loaded<T> | null): T | undefined => (loaded?.status === 'ok' ? loaded.value : undefined);
const RESTART = `Stop-ScheduledTask -TaskName ${TASK_NAME}; Start-ScheduledTask -TaskName ${TASK_NAME}`;

function daemonStep(data: WizardData): StepView {
  const { state } = data;
  const local = value(data.local);
  const facts: Fact[] = [
    { label: 'wizard.fact.link', value: key(`link.${state.link}`), tone: state.link === 'online' ? 'ok' : state.link === 'connecting' ? 'idle' : 'bad' },
  ];
  if (local) facts.push({ label: 'wizard.fact.version', value: raw(`${local.name} ${local.version}`) });
  else if (state.capabilities) facts.push({ label: 'wizard.fact.version', value: raw(`${state.capabilities.name} ${state.capabilities.version}`) });
  if (state.port !== undefined) facts.push({ label: 'overview.port', value: raw(`127.0.0.1:${state.port}`) });
  if (state.configPath) facts.push({ label: 'overview.config', value: raw(state.configPath) });
  const halted = local?.halted ?? state.halted;
  if (halted !== undefined && halted !== null) facts.push({ label: 'wizard.fact.halt', value: key(halted ? 'halt.on' : 'halt.off'), tone: halted ? 'warn' : 'ok' });

  if (state.link === 'connecting') return { id: 'daemon', tone: 'idle', checking: true, verdict: 'wizard.daemon.checking', facts, fixes: [] };
  if (state.link === 'unconfigured') return { id: 'daemon', tone: 'bad', checking: false, verdict: 'wizard.daemon.unconfigured', facts, detail: state.detail,
    fixes: [{ text: 'wizard.fix.setConfig' }] };
  if (state.link !== 'online') return { id: 'daemon', tone: 'bad', checking: false, verdict: 'wizard.daemon.offline', facts, detail: state.detail,
    fixes: [{ text: 'wizard.fix.startTask', command: `Start-ScheduledTask -TaskName ${TASK_NAME}` }, { text: 'wizard.fix.buildDaemon', command: 'npm run build' }] };
  if (halted) return { id: 'daemon', tone: 'warn', checking: false, verdict: 'wizard.daemon.halted', facts, fixes: [{ text: 'wizard.fix.resume', command: cli(value(data.config), state, 'resume') }] };
  return { id: 'daemon', tone: 'ok', checking: false, verdict: 'wizard.daemon.ok', facts, fixes: [] };
}

function accessStep(data: WizardData): StepView {
  const { state } = data;
  const eventsOk = state.link === 'online' && state.eventVersion === 1;
  const facts: Fact[] = [{ label: 'wizard.fact.events', value: key(eventsOk ? 'wizard.works' : state.link === 'unauthorized' ? 'wizard.refused' : 'wizard.notYet'), tone: eventsOk ? 'ok' : 'bad' }];
  if (state.eventVersion !== undefined) facts.push({ label: 'overview.eventVersion', value: raw(String(state.eventVersion)) });
  const fixes: Fix[] = [];
  let detail: string | undefined;
  if (data.local.status === 'ok') {
    const local = data.local.value;
    facts.push({ label: 'wizard.fact.local', value: key('wizard.worksIn', { ms: local.latencyMs }), tone: 'ok' });
    facts.push({ label: 'wizard.fact.connection', value: raw(local.connection) });
    facts.push({ label: 'overview.interactive', value: list([...(local.interactive.sessions ? ['sessions'] : []), ...(local.interactive.memory ? ['memory'] : []), ...(local.interactive.git ? ['git'] : []), ...local.interactive.features]) });
  } else if (data.local.status === 'error') {
    facts.push({ label: 'wizard.fact.local', value: key('wizard.failed'), tone: 'bad' });
    detail = data.local.error;
    fixes.push({ text: 'wizard.fix.localToken', command: RESTART });
  }
  if (!eventsOk && state.link === 'unauthorized') { detail ??= state.detail; fixes.push({ text: 'wizard.fix.eventToken', command: RESTART }); }
  const checking = data.local.status === 'loading' || state.link === 'connecting';
  const ok = eventsOk && data.local.status === 'ok';
  return { id: 'access', tone: checking ? 'idle' : ok ? 'ok' : 'bad', checking, verdict: checking ? 'wizard.checking' : ok ? 'wizard.access.ok' : 'wizard.access.bad', facts, fixes, detail };
}

function relayStep(data: WizardData): StepView {
  const flags = value(data.config);
  const { state } = data;
  if (data.config.status === 'loading') return { id: 'relay', tone: 'idle', checking: true, verdict: 'wizard.checking', facts: [], fixes: [] };
  if (flags && !flags.remote.configured) return { id: 'relay', tone: 'idle', checking: false, verdict: 'wizard.relay.off', facts: [], fixes: [] };
  const facts: Fact[] = [];
  if (flags?.remote.relayHost) facts.push({ label: 'wizard.fact.relayHost', value: raw(flags.remote.relayHost) });
  facts.push({ label: 'wizard.fact.tunnel', value: key(`relay.${state.relay}`), tone: state.relay === 'connected' ? 'ok' : state.relay === 'disconnected' ? 'bad' : 'idle' });
  const fixes: Fix[] = [];
  let detail: string | undefined = data.config.status === 'error' ? data.config.error : undefined;
  const remote = data.remote;
  if (remote?.status === 'ok') {
    facts.push({ label: 'wizard.fact.grants', value: raw(String(remote.value.grants)), tone: remote.value.grants > 0 ? 'ok' : 'warn' });
    if (remote.value.grants === 0) fixes.push(flags?.remote.enrolled ? { text: 'wizard.fix.connectScreen' } : { text: 'wizard.fix.approve', command: cli(flags, state, 'remote-approve <CODE>') });
  } else if (remote?.status === 'error') {
    facts.push({ label: 'wizard.fact.grants', value: key('wizard.failed'), tone: 'warn' });
    detail = remote.error;
    fixes.push(flags?.remote.enrolled ? { text: 'wizard.fix.connectScreen' } : { text: 'wizard.fix.remoteStatus', command: cli(flags, state, 'remote-status') });
  } else if (remote === null && flags && !flags.cliBuilt) {
    facts.push({ label: 'wizard.fact.grants', value: key('wizard.cliMissing'), tone: 'warn' });
    if (flags.remote.enrolled) fixes.push({ text: 'wizard.fix.connectScreen' });
    else fixes.push({ text: 'wizard.fix.buildDaemon', command: 'npm run build' });
  }
  if (flags) facts.push({ label: 'wizard.fact.remoteSwitches', value: list(Object.entries(flags.remote.interactive).filter(([, on]) => on).map(([name]) => name)) });
  if (state.relay === 'disconnected') fixes.unshift({ text: 'wizard.fix.relayDown', command: RESTART });
  const checking = remote?.status === 'loading';
  const tone: Tone = checking ? 'idle' : state.relay === 'disconnected' ? 'bad' : remote?.status === 'ok' && remote.value.grants > 0 && state.relay === 'connected' ? 'ok' : 'warn';
  const verdict: MessageKey = checking ? 'wizard.checking' : tone === 'ok' ? 'wizard.relay.ok' : state.relay === 'disconnected' ? 'wizard.relay.down' : 'wizard.relay.partial';
  return { id: 'relay', tone, checking, verdict, facts, fixes, detail };
}

function hubStep(data: WizardData): StepView {
  if (data.hub.status === 'loading') return { id: 'hub', tone: 'idle', checking: true, verdict: 'wizard.checking', facts: [], fixes: [] };
  if (data.hub.status === 'error') return { id: 'hub', tone: 'bad', checking: false, verdict: 'wizard.hub.error', facts: [], fixes: [], detail: data.hub.error };
  const report = data.hub.value;
  if (report.servers.length === 0) return { id: 'hub', tone: 'idle', checking: false, verdict: 'wizard.hub.none', facts: [], fixes: [] };
  if (report.kind === 'list') {
    const facts = report.servers.map((server): Fact => ({ label: 'wizard.fact.server', value: key(server.connected ? 'wizard.serverConnected' : 'wizard.serverIdle', { name: server.name, n: server.allowedTools.length }), tone: server.connected ? 'ok' : 'idle' }));
    return { id: 'hub', tone: 'idle', checking: false, verdict: report.healthUnavailable ? 'wizard.hub.noHealth' : 'wizard.hub.listed', facts, fixes: [], detail: report.healthUnavailable ?? undefined };
  }
  const facts = report.servers.map((server): Fact => ({
    label: 'wizard.fact.server',
    value: server.reachable
      ? key(server.missingTools.length > 0 ? 'wizard.serverMissing' : 'wizard.serverHealthy', { name: server.name, ms: server.latencyMs ?? 0, n: server.toolCount ?? 0, missing: server.missingTools.join(', ') })
      : key('wizard.serverDown', { name: server.name, error: server.lastError ?? '' }),
    tone: !server.reachable ? 'bad' : server.missingTools.length > 0 ? 'warn' : 'ok',
  }));
  const down = report.servers.filter((server) => !server.reachable).length;
  const missing = report.servers.some((server) => server.missingTools.length > 0);
  return { id: 'hub', tone: down > 0 ? 'bad' : missing ? 'warn' : 'ok', checking: false, verdict: down > 0 ? 'wizard.hub.down' : missing ? 'wizard.hub.missing' : 'wizard.hub.ok', facts, fixes: [] };
}

function computerStep(data: WizardData): StepView {
  const local = value(data.local);
  const flags = value(data.config);
  const setup = value(data.desktop);
  const desktop = setup?.available ? setup.status : undefined;
  const { state } = data;
  if (data.local.status === 'loading' || data.desktop.status === 'loading' || data.config.status === 'loading') return { id: 'computer', tone: 'idle', checking: true, verdict: 'wizard.checking', facts: [], fixes: [] };
  const apps = local?.computerUse ?? state.capabilities?.computerUse ?? [];
  const facts: Fact[] = [];
  const fixes: Fix[] = [];
  if (desktop && desktop.tiers.length > 0) facts.push({ label: 'wizard.fact.apps', value: raw(desktop.tiers.map(({ app, tier }) => `${app} (${tier ?? '-'})`).join(', ')) });
  else facts.push({ label: 'wizard.fact.apps', value: list(apps) });
  if (flags) {
    facts.push({ label: 'wizard.fact.screenCapture', value: yesNo(flags.computerUse.screenCapture) });
    facts.push({ label: 'wizard.fact.manage', value: yesNo(flags.computerUse.manage) });
    const remoteTiers = Object.entries(flags.remote.desktop);
    facts.push({ label: 'wizard.fact.chatgptDesktop', value: yesNo(flags.remote.configured && flags.remote.interactive.computer), tone: flags.remote.interactive.computer ? 'warn' : 'idle' });
    if (flags.remote.configured && flags.remote.interactive.computer) facts.push({ label: 'wizard.fact.remoteTiers', value: remoteTiers.length > 0 ? raw(remoteTiers.map(([app, tier]) => `${app} (${tier})`).join(', ')) : key('wizard.remoteObserveOnly') });
    fixes.push({ text: 'wizard.fix.switches', params: { path: flags.configPath }, command: RESTART });
  }
  if (apps.length === 0) return { id: 'computer', tone: 'idle', checking: false, verdict: 'wizard.computer.off', facts, fixes };
  let tone: Tone = 'ok'; let verdict: MessageKey = 'wizard.computer.ok';
  if (desktop) {
    const { host, stop, pendingApprovals } = desktop;
    const waiting = pendingApprovals?.length ?? null;
    facts.push({ label: 'wizard.fact.host', value: key(host.running ? 'wizard.hostRunning' : 'wizard.hostIdle', { starts: host.starts, restarts: host.restarts }) });
    facts.push(stop === null ? { label: 'wizard.fact.stop', value: NOT_REPORTED, tone: 'idle' }
      : { label: 'wizard.fact.stop', value: stop.stopped ? key('wizard.stopOn', { by: stop.by ?? '', at: stop.at ?? '' }) : key('common.no'), tone: stop.stopped ? 'bad' : 'ok' });
    facts.push(waiting === null ? { label: 'wizard.fact.approvals', value: NOT_REPORTED, tone: 'idle' }
      : { label: 'wizard.fact.approvals', value: raw(String(waiting)), tone: waiting > 0 ? 'warn' : 'ok' });
    facts.push({ label: 'wizard.fact.elevated', value: host.elevated === null ? NOT_REPORTED : yesNo(host.elevated), tone: host.elevated ? 'warn' : 'idle' });
    if (host.elevated === true) { tone = 'warn'; verdict = 'wizard.computer.elevated'; }
    if (waiting !== null && waiting > 0) { tone = 'warn'; verdict = 'wizard.computer.approvals'; fixes.unshift({ text: 'wizard.fix.approvals', command: cli(flags, state, 'desktop-approvals') }); }
    if (stop?.stopped) { tone = 'bad'; verdict = 'wizard.computer.stopped'; fixes.unshift({ text: 'wizard.fix.desktopResume', command: cli(flags, state, 'desktop-resume') }); }
  } else if (data.desktop.status === 'ok' && !data.desktop.value.available) {
    tone = 'warn'; verdict = 'wizard.computer.noStatus';
  } else if (data.desktop.status === 'error') {
    return { id: 'computer', tone: 'bad', checking: false, verdict: 'wizard.computer.error', facts, fixes, detail: data.desktop.error };
  }
  return { id: 'computer', tone, checking: false, verdict, facts, fixes, detail: data.desktop.status === 'ok' && !data.desktop.value.available ? data.desktop.value.reason : undefined };
}

/** A repeating trigger (ISO 8601 interval such as PT5M) is the watchdog that starts a killed daemon again. */
export const watchdogOf = (task: Extract<ScheduledTask, { found: true }>): string | null => task.triggers.find((trigger) => trigger.enabled && trigger.interval)?.interval ?? null;

export const taskResultText = (code: number | null): string => (code === null ? '-' : `0x${(code >>> 0).toString(16).toUpperCase().padStart(8, '0')}`);

function serviceStep(data: WizardData): StepView {
  const flags = value(data.config);
  const install = `powershell -NoProfile -File ${quote(`${flags?.projectRoot ?? '.'}\\scripts\\install-windows-task.ps1`)} -ConfigPath ${quote(flags?.configPath ?? data.state.configPath ?? 'data\\config.json')} -StartNow`;
  const manual: Fix = { text: 'wizard.fix.checkTask', command: `Get-ScheduledTask -TaskName ${TASK_NAME}; Get-ScheduledTaskInfo -TaskName ${TASK_NAME}` };
  if (data.task.status === 'loading') return { id: 'service', tone: 'idle', checking: true, verdict: 'wizard.checking', facts: [], fixes: [] };
  if (data.task.status === 'error') return { id: 'service', tone: 'warn', checking: false, verdict: 'wizard.service.unreadable', facts: [], fixes: [manual], detail: data.task.error };
  const task = data.task.value;
  if (!task.found) return { id: 'service', tone: 'bad', checking: false, verdict: 'wizard.service.missing', facts: [], fixes: [{ text: 'wizard.fix.install', command: install }, manual], detail: task.reason };
  const watchdog = watchdogOf(task);
  const atLogon = task.triggers.some((trigger) => trigger.enabled && /Logon/i.test(trigger.kind));
  const facts: Fact[] = [
    { label: 'wizard.fact.taskState', value: raw(task.state), tone: task.state === 'Running' ? 'ok' : task.state === 'Disabled' ? 'bad' : 'idle' },
    { label: 'wizard.fact.taskEnabled', value: yesNo(task.enabled), tone: task.enabled ? 'ok' : 'bad' },
    { label: 'wizard.fact.atLogon', value: yesNo(atLogon), tone: atLogon ? 'ok' : 'warn' },
    { label: 'wizard.fact.watchdog', value: watchdog ? key('wizard.every', { interval: watchdog }) : key('common.no'), tone: watchdog ? 'ok' : 'warn' },
    { label: 'wizard.fact.runLevel', value: raw(task.runLevel || '-'), tone: task.runLevel === 'Limited' ? 'ok' : 'warn' },
  ];
  if (task.lastRunTime) facts.push({ label: 'wizard.fact.lastRun', value: raw(`${task.lastRunTime} (${taskResultText(task.lastTaskResult)})`) });
  if (!task.enabled || task.state === 'Disabled') return { id: 'service', tone: 'bad', checking: false, verdict: 'wizard.service.disabled', facts, fixes: [{ text: 'wizard.fix.enableTask', command: `Enable-ScheduledTask -TaskName ${TASK_NAME}` }] };
  if (!watchdog || !atLogon) return { id: 'service', tone: 'warn', checking: false, verdict: 'wizard.service.noWatchdog', facts, fixes: [{ text: 'wizard.fix.reinstall', command: install }] };
  return { id: 'service', tone: 'ok', checking: false, verdict: 'wizard.service.ok', facts, fixes: [] };
}

export function evaluateSteps(data: WizardData): Record<Exclude<StepId, 'finish'>, StepView> {
  return { daemon: daemonStep(data), access: accessStep(data), relay: relayStep(data), hub: hubStep(data), computer: computerStep(data), service: serviceStep(data) };
}

/** The original NASai pose and sequence for a step: checking thinks, a problem asks for attention, a clean step floats, the end celebrates. */
export function mascotFor(tone: Tone, checking: boolean, finish: boolean): { pose: Pose; enter: Enter; loop: Loop } {
  if (finish) return { pose: 'success', enter: 'celebrate', loop: 'none' };
  if (checking) return { pose: 'thinking', enter: 'arrive', loop: 'breathe' };
  if (tone === 'bad' || tone === 'warn') return { pose: 'attention', enter: 'arrive', loop: 'none' };
  return { pose: 'mascot', enter: 'arrive', loop: 'float' };
}

/** Index of the step a key press moves to in the step list. Arrow keys follow the reading direction. */
export function stepKey(current: number, keyName: string, rtl: boolean, count = STEP_IDS.length): number | null {
  const next = rtl ? 'ArrowLeft' : 'ArrowRight';
  const previous = rtl ? 'ArrowRight' : 'ArrowLeft';
  if (keyName === next || keyName === 'ArrowDown') return Math.min(count - 1, current + 1);
  if (keyName === previous || keyName === 'ArrowUp') return Math.max(0, current - 1);
  if (keyName === 'Home') return 0;
  if (keyName === 'End') return count - 1;
  return null;
}
