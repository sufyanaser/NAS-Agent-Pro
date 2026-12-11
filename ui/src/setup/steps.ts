// The setup wizard's twelve steps as pure functions of what the daemon, its command line and the permissions status really answered.
// Nothing here changes anything: a step that finds a problem describes it, and the wizard offers only the owner's own native actions.
// Ready is a gate: it is allowed only when every required step has passed with a real check, never because a step was not asked.
import type { ConfigFlags, ConnectorIdentity, LocalCapabilities, RemoteStatus, SetupDesktop, WorkspaceTestResult } from '../../shared/api-workbench';
import type { DaemonState } from '../../shared/contracts';
import type { PermissionsView } from '../../shared/permissions';
import type { MessageKey } from '../i18n';
import type { Enter, Loop, Pose, Tone } from '../state/mascot-state';

export type Loaded<T> = { status: 'loading' } | { status: 'ok'; value: T } | { status: 'error'; error: string };

/** The owner's explicit choice in the remote step. `undecided` keeps Ready closed. */
export type RemoteChoice = 'undecided' | 'local-only';
export type WorkspaceTestState = { status: 'idle' } | { status: 'running' } | { status: 'done'; result: WorkspaceTestResult } | { status: 'error'; error: string };

export interface WizardData {
  state: DaemonState;
  local: Loaded<LocalCapabilities>;
  config: Loaded<ConfigFlags>;
  identity: Loaded<ConnectorIdentity>;
  permissions: Loaded<PermissionsView>;
  desktop: Loaded<SetupDesktop>;
  /** null: not asked, because the PC is not linked (asking an unlinked key install would fail) */
  remote: Loaded<RemoteStatus> | null;
  workspaceTest: WorkspaceTestState;
  remoteChoice: RemoteChoice;
}

export const STEP_IDS = ['welcome', 'install', 'health', 'identity', 'workspaces', 'review', 'consent', 'workspace-test', 'remote-link', 'authorize', 'connection-test', 'ready'] as const;
export type StepId = (typeof STEP_IDS)[number];
/** Steps that must have passed before setup may be marked ready. Authorization is inside the connection test (it needs a grant when linked). */
export const REQUIRED_GATES: readonly StepId[] = ['install', 'health', 'identity', 'workspaces', 'consent', 'workspace-test', 'remote-link', 'connection-test'];

export type Text = { text: string; ltr?: boolean } | { key: MessageKey; params?: Record<string, string | number> };
export interface Fact { label: MessageKey; value: Text; tone?: Tone }
/** Something the owner can do. command: the exact text to run, shown copyable; the wizard never runs it. */
export interface Fix { text: MessageKey; params?: Record<string, string | number>; command?: string }
export interface StepView { id: Exclude<StepId, 'ready'>; tone: Tone; checking: boolean; verdict: MessageKey; facts: Fact[]; fixes: Fix[]; detail?: string }
export interface Readiness { allowed: boolean; failing: StepId[] }

export const TASK_NAME = 'NASAgentPro-Daemon';
const raw = (text: string): Text => ({ text, ltr: true });
const key = (name: MessageKey, params?: Record<string, string | number>): Text => ({ key: name, ...(params ? { params } : {}) });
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
const view = (id: StepView['id'], tone: Tone, verdict: MessageKey, facts: Fact[] = [], fixes: Fix[] = [], detail?: string, checking = false): StepView =>
  ({ id, tone, checking, verdict, facts, fixes, ...(detail !== undefined ? { detail } : {}) });
const checkingView = (id: StepView['id']): StepView => view(id, 'idle', 'wizard.checking', [], [], undefined, true);

/** The state of the PC's remote link as the owner set it: linked, or deliberately local-only. */
export function remoteMode(data: WizardData): 'linked' | 'local-only' | 'undecided' {
  const identity = value(data.identity);
  const flags = value(data.config);
  if (identity?.mode === 'key' && identity.linked === true) return 'linked';
  if (identity?.mode === 'legacy' && flags?.remote.configured) return 'linked';
  if (flags && !flags.remote.configured) return 'local-only';
  return data.remoteChoice === 'local-only' ? 'local-only' : 'undecided';
}

/** The running daemon's permissions digest, from /health first, then from the permissions status. */
function runningDigest(data: WizardData): string | null {
  return data.state.diagnostics?.daemon?.permissions?.digest ?? value(data.permissions)?.runningDigest ?? null;
}

function installStep(data: WizardData): StepView {
  if (data.config.status === 'loading') return checkingView('install');
  if (data.config.status === 'error') return view('install', 'bad', 'wizard.install.configError', [], [{ text: 'wizard.fix.setConfig' }], data.config.error);
  const flags = data.config.value;
  const issues = data.state.diagnostics?.issues ?? [];
  const facts: Fact[] = [
    { label: 'wizard.fact.cli', value: key(flags.cliBuilt ? 'wizard.present' : 'wizard.missing'), tone: flags.cliBuilt ? 'ok' : 'bad' },
    { label: 'wizard.fact.config', value: raw(flags.configPath) },
  ];
  const stateDir = data.state.diagnostics?.stateDir;
  if (stateDir) facts.push({ label: 'wizard.fact.stateDir', value: raw(stateDir) });
  facts.push({ label: 'wizard.fact.diagnostics', value: issues.length === 0 ? key('wizard.clean') : raw(issues.join(', ')), tone: issues.length === 0 ? 'ok' : 'warn' });
  if (!flags.cliBuilt) return view('install', 'bad', 'wizard.install.cliMissing', facts, [{ text: 'wizard.fix.buildDaemon', command: 'npm run build' }]);
  if (flags.permissionsError) return view('install', 'bad', 'wizard.install.permissionsError', facts, [{ text: 'wizard.fix.goToConsent' }], flags.permissionsError);
  if (issues.some((issue) => issue === 'version-mismatch' || issue === 'commit-mismatch' || issue === 'event-protocol')) return view('install', 'bad', 'wizard.install.mismatch', facts);
  if (issues.length > 0) return view('install', 'warn', 'wizard.install.bad', facts);
  return view('install', 'ok', 'wizard.install.ok', facts);
}

function healthStep(data: WizardData): StepView {
  const { state } = data;
  const local = value(data.local);
  const setup = value(data.desktop);
  const facts: Fact[] = [{ label: 'wizard.fact.link', value: key(`link.${state.link}`), tone: state.link === 'online' ? 'ok' : state.link === 'connecting' ? 'idle' : 'bad' }];
  if (local) facts.push({ label: 'wizard.fact.version', value: raw(`${local.name} ${local.version}`) });
  if (state.link === 'connecting' || data.local.status === 'loading') return checkingView('health');
  if (state.link === 'unconfigured') return view('health', 'bad', 'wizard.health.unconfigured', facts, [{ text: 'wizard.fix.setConfig' }], state.detail);
  if (state.link !== 'online') return view('health', 'bad', 'wizard.health.offline', facts,
    [{ text: 'wizard.fix.startTask', command: `Start-ScheduledTask -TaskName ${TASK_NAME}` }, { text: 'wizard.fix.buildDaemon', command: 'npm run build' }], state.detail);
  if (data.local.status === 'error') return view('health', 'bad', 'wizard.health.localError', facts, [{ text: 'wizard.fix.startTask', command: RESTART }], data.local.error);
  const halted = local?.halted ?? state.halted;
  if (halted !== undefined && halted !== null) facts.push({ label: 'wizard.fact.halt', value: key(halted ? 'halt.on' : 'halt.off'), tone: halted ? 'warn' : 'ok' });
  // Emergency stop: a state the daemon did not report is shown as not reported and keeps the step from passing when desktop control exists.
  const desktop = setup?.available ? setup.status : undefined;
  if (desktop) {
    const stop = desktop.stop;
    facts.push(stop === null ? { label: 'wizard.fact.stop', value: NOT_REPORTED, tone: 'warn' }
      : { label: 'wizard.fact.stop', value: stop.stopped ? raw(`${stop.by ?? ''} ${stop.at ?? ''}`.trim() || 'stopped') : key('common.no'), tone: stop.stopped ? 'bad' : 'ok' });
  }
  const permissions = state.diagnostics?.daemon?.permissions;
  const lockdown = permissions?.lockdown === true || permissions?.source === 'lockdown' || value(data.permissions)?.lockdown === true;
  facts.push({ label: 'wizard.fact.policyState', value: permissions ? raw(permissions.source) : NOT_REPORTED, tone: lockdown ? 'bad' : permissions ? 'ok' : 'idle' });
  if (lockdown) return view('health', 'bad', 'wizard.health.lockdown', facts, [{ text: 'wizard.fix.goToConsent' }], permissions?.error);
  if (desktop?.stop?.stopped) return view('health', 'bad', 'wizard.health.stopped', facts, [{ text: 'wizard.fix.desktopResume', command: cli(value(data.config), state, 'desktop-resume') }]);
  if (halted) return view('health', 'warn', 'wizard.health.halted', facts, [{ text: 'wizard.fix.resume', command: cli(value(data.config), state, 'resume') }]);
  if (desktop && desktop.stop === null) return view('health', 'warn', 'wizard.health.ok', facts);
  return view('health', 'ok', 'wizard.health.ok', facts);
}

/** The key protection name a person recognises; anything else is shown as the daemon reported it. */
export function protectionText(protection: string | null): Text {
  if (protection === null) return key('wizard.keyProtection.pending');
  if (protection === 'dpapi-current-user') return key('wizard.keyProtection.dpapi');
  if (protection === 'macos-keychain') return key('wizard.keyProtection.keychain');
  return raw(protection);
}

function identityStep(data: WizardData): StepView {
  if (data.identity.status === 'loading') return checkingView('identity');
  if (data.identity.status === 'error') return view('identity', 'bad', 'wizard.identity.error', [], [], data.identity.error);
  const id = data.identity.value;
  const facts: Fact[] = [
    { label: 'wizard.fact.identityMode', value: raw(id.mode) },
    { label: 'wizard.fact.deviceId', value: id.deviceId ? raw(id.deviceId.slice(0, 8)) : key('wizard.keyProtection.pending'), tone: id.deviceId ? 'ok' : 'warn' },
    { label: 'wizard.fact.keyProtection', value: protectionText(id.protection) },
  ];
  if (id.mode === 'legacy') return view('identity', 'warn', 'wizard.identity.legacy', facts);
  if (id.deviceId === null) return view('identity', 'warn', 'wizard.identity.pending', facts, [{ text: 'wizard.fix.startTask', command: `Start-ScheduledTask -TaskName ${TASK_NAME}` }]);
  return view('identity', 'ok', 'wizard.identity.ok', facts);
}

function rootsOf(view_: PermissionsView): { localRead: string[]; localWrite: string[]; remoteRead: string[]; remoteWrite: string[] } {
  const summary = view_.effective;
  return {
    localRead: summary.localReadRoots ?? summary.readRoots, localWrite: summary.localWriteRoots ?? summary.writeRoots,
    remoteRead: summary.remoteReadRoots ?? summary.readRoots, remoteWrite: summary.remoteWriteRoots ?? summary.writeRoots,
  };
}

function workspacesStep(data: WizardData): StepView {
  if (data.permissions.status === 'loading') return checkingView('workspaces');
  if (data.permissions.status === 'error') return view('workspaces', 'bad', 'wizard.workspaces.error', [], [], data.permissions.error);
  const roots = rootsOf(data.permissions.value);
  const facts: Fact[] = [
    { label: 'wizard.fact.localRoots', value: list([...new Set([...roots.localRead, ...roots.localWrite])]) },
    { label: 'wizard.fact.remoteRoots', value: list([...new Set([...roots.remoteRead, ...roots.remoteWrite])]) },
  ];
  const any = roots.localRead.length + roots.localWrite.length > 0;
  return any ? view('workspaces', 'ok', 'wizard.workspaces.ok', facts) : view('workspaces', 'warn', 'wizard.workspaces.empty', facts);
}

function reviewStep(data: WizardData): StepView {
  if (data.permissions.status === 'loading') return checkingView('review');
  if (data.permissions.status === 'error') return view('review', 'bad', 'wizard.review.error', [], [], data.permissions.error);
  const permissions = data.permissions.value;
  const enabled = Object.entries(permissions.effective.tools).filter(([, on]) => on).map(([name]) => name);
  const facts: Fact[] = [
    { label: 'wizard.fact.enabledTools', value: list(enabled) },
    { label: 'wizard.fact.policyDigest', value: permissions.digest ? raw(permissions.digest.slice(0, 12)) : key('overview.none') },
  ];
  if (permissions.lockdown || permissions.source === 'lockdown') return view('review', 'bad', 'wizard.review.lockdown', facts, [{ text: 'wizard.fix.goToConsent' }], permissions.error ?? undefined);
  const proposal = permissions.proposal;
  if (proposal) {
    const unacked = proposal.broad.filter((folder) => !proposal.acknowledged.some((entry) => entry.toLowerCase() === folder.toLowerCase()));
    if (proposal.errors.length > 0 || unacked.length > 0) return view('review', 'bad', 'wizard.review.problems', facts, [], [...proposal.errors, ...unacked].join('\n'));
    return view('review', 'warn', 'wizard.review.pending', facts, [], proposal.diff.join('\n') || undefined);
  }
  return view('review', 'ok', 'wizard.review.ok', facts);
}

function consentStep(data: WizardData): StepView {
  if (data.permissions.status === 'loading') return checkingView('consent');
  if (data.permissions.status === 'error') return view('consent', 'bad', 'wizard.consent.error', [], [], data.permissions.error);
  const permissions = data.permissions.value;
  const running = runningDigest(data);
  const facts: Fact[] = [
    { label: 'wizard.fact.policyState', value: raw(permissions.source) },
    { label: 'wizard.fact.policyDigest', value: permissions.digest ? raw(permissions.digest.slice(0, 12)) : key('overview.none') },
    { label: 'wizard.fact.runningDigest', value: running ? raw(running.slice(0, 12)) : NOT_REPORTED },
  ];
  if (permissions.lockdown || permissions.source === 'lockdown') return view('consent', 'bad', 'wizard.consent.lockdown', facts, [], permissions.error ?? undefined);
  if (permissions.proposal) return view('consent', 'warn', 'wizard.consent.pending', facts);
  if (permissions.source === 'approved') {
    const synced = running !== null && running === permissions.digest;
    facts.push({ label: 'wizard.fact.policyState', value: key(synced ? 'wizard.synced' : 'wizard.notSynced'), tone: synced ? 'ok' : 'warn' });
    return synced ? view('consent', 'ok', 'wizard.consent.ok', facts) : view('consent', 'warn', 'wizard.consent.syncPending', facts);
  }
  return view('consent', 'ok', 'wizard.consent.configOk', facts);
}

function workspaceTestStep(data: WizardData): StepView {
  const test = data.workspaceTest;
  if (test.status === 'running') return checkingView('workspace-test');
  if (test.status === 'idle') return view('workspace-test', 'idle', 'wizard.test.idle');
  if (test.status === 'error') return view('workspace-test', 'bad', 'wizard.test.failed', [], [], test.error);
  const { result } = test;
  const facts: Fact[] = [
    { label: 'wizard.test.authorizedLabel', value: key(result.authorized.passed ? 'wizard.test.pass' : 'wizard.test.fail'), tone: result.authorized.passed ? 'ok' : 'bad' },
    { label: 'wizard.test.protectedLabel', value: key(result.protectedDenied.passed ? 'wizard.test.pass' : 'wizard.test.fail'), tone: result.protectedDenied.passed ? 'ok' : 'bad' },
  ];
  const detail = [result.authorized.detail, result.protectedDenied.detail].filter(Boolean).join('\n');
  return result.passed ? view('workspace-test', 'ok', 'wizard.test.ok', facts, [], detail) : view('workspace-test', 'bad', 'wizard.test.failed', facts, [], detail);
}

function remoteLinkStep(data: WizardData): StepView {
  if (data.identity.status === 'loading' || data.config.status === 'loading') return checkingView('remote-link');
  const mode = remoteMode(data);
  const flags = value(data.config);
  const facts: Fact[] = [{ label: 'wizard.fact.remoteMode', value: raw(mode) }];
  if (flags?.remote.relayHost) facts.push({ label: 'wizard.fact.relayHost', value: raw(flags.remote.relayHost) });
  if (flags && !flags.remote.configured) return view('remote-link', 'ok', 'wizard.remote.notConfigured', facts);
  if (mode === 'linked') return view('remote-link', 'ok', 'wizard.remote.linked', facts);
  if (mode === 'local-only') return view('remote-link', 'ok', 'wizard.remote.localOnly', facts);
  return view('remote-link', 'warn', 'wizard.remote.undecided', facts);
}

function authorizeStep(data: WizardData): StepView {
  const mode = remoteMode(data);
  if (mode !== 'linked') return view('authorize', 'ok', 'wizard.authorize.skipped');
  if (!data.remote || data.remote.status === 'loading') return checkingView('authorize');
  if (data.remote.status === 'error') return view('authorize', 'warn', 'wizard.authorize.needed', [], [], undefined, false);
  const { grants } = data.remote.value;
  const facts: Fact[] = [{ label: 'wizard.fact.grants', value: raw(String(grants)), tone: grants > 0 ? 'ok' : 'warn' }];
  return grants > 0 ? view('authorize', 'ok', 'wizard.authorize.ok', facts) : view('authorize', 'warn', 'wizard.authorize.needed', facts);
}

function connectionStep(data: WizardData): StepView {
  const { state } = data;
  const mode = remoteMode(data);
  if (state.link === 'connecting' || data.local.status === 'loading') return checkingView('connection-test');
  const eventsOk = state.link === 'online' && state.eventVersion === 1;
  const localOk = data.local.status === 'ok';
  const permissions = value(data.permissions);
  const running = runningDigest(data);
  const policySynced = permissions === undefined ? false : permissions.source !== 'approved' || (running !== null && running === permissions.digest);
  const facts: Fact[] = [
    { label: 'wizard.fact.link', value: key(eventsOk ? 'wizard.works' : 'wizard.notYet'), tone: eventsOk ? 'ok' : 'bad' },
    { label: 'wizard.fact.local', value: key(localOk ? 'wizard.works' : 'wizard.failed'), tone: localOk ? 'ok' : 'bad' },
    { label: 'wizard.fact.policyDigest', value: key(policySynced ? 'wizard.synced' : 'wizard.notSynced'), tone: policySynced ? 'ok' : 'bad' },
  ];
  if (!eventsOk || !localOk || !policySynced) return view('connection-test', 'bad', 'wizard.connection.bad', facts, [{ text: 'wizard.fix.goToConsent' }], data.local.status === 'error' ? data.local.error : undefined);
  if (mode !== 'linked') return view('connection-test', 'ok', 'wizard.connection.localOk', facts);
  facts.push({ label: 'wizard.fact.tunnel', value: key(`relay.${state.relay}`), tone: state.relay === 'connected' ? 'ok' : 'bad' });
  if (state.relay !== 'connected') return view('connection-test', 'bad', 'wizard.connection.tunnelDown', facts, [{ text: 'wizard.fix.relayDown', command: RESTART }]);
  const grants = data.remote?.status === 'ok' ? data.remote.value.grants : 0;
  facts.push({ label: 'wizard.fact.grants', value: raw(String(grants)), tone: grants > 0 ? 'ok' : 'warn' });
  if (grants === 0) return view('connection-test', 'warn', 'wizard.connection.noGrants', facts, [{ text: 'wizard.fix.goToAuthorize' }]);
  return view('connection-test', 'ok', 'wizard.connection.ok', facts);
}

export function evaluateSteps(data: WizardData): Record<Exclude<StepId, 'ready'>, StepView> {
  return {
    welcome: view('welcome', 'ok', 'wizard.welcome.ready'),
    install: installStep(data),
    health: healthStep(data),
    identity: identityStep(data),
    workspaces: workspacesStep(data),
    review: reviewStep(data),
    consent: consentStep(data),
    'workspace-test': workspaceTestStep(data),
    'remote-link': remoteLinkStep(data),
    authorize: authorizeStep(data),
    'connection-test': connectionStep(data),
  };
}

/** Setup may be marked ready only when every required step is `ok` and none is still being checked. An untested step is not a passed step. */
export function readiness(views: Record<Exclude<StepId, 'ready'>, StepView>): Readiness {
  const failing = REQUIRED_GATES.filter((id) => {
    const step = views[id as Exclude<StepId, 'ready'>];
    return step.checking || step.tone !== 'ok';
  });
  return { allowed: failing.length === 0, failing };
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
