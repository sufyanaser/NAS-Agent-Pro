import type { DatabaseSync } from 'node:sqlite';
import type { Config, JobOrigin } from './types.js';
import type { ExecutionPolicy } from './policy.js';
import type { McpHub } from './mcp-hub.js';
import { openStore } from './store.js';
import { SessionService } from './sessions.js';
import { SessionReadActivity } from './session-read-activity.js';
import { MemoryService } from './memory.js';
import { BrowserFacade, ComputerFacade, VisionFacade } from './interactive.js';
import { BridgeService } from './bridge.js';
import { BridgeMonitor } from './bridge-monitor.js';
import { createDesktopHost } from './host-lanes.js';
import { Vision } from './vision.js';
import { WindowManager } from './window-manager.js';
import { InputControl } from './input-control.js';
import { hostDriver } from './host-driver.js';
import type { ComputerDriver } from './computer-use.js';
import { assertNotEmergencyStopped, isEmergencyStopped } from './desktop-guard.js';
import { Integrations } from './integrations.js';
import { SkillsService } from './skills.js';
import { TaskOrchestrator } from './orchestrator.js';
import { desktopCaller } from './mcp-orchestrator.js';

/**
 * Everything the interactive tools need for one kind of connection. The PC (local) gets every configured feature; a
 * relay client (remote) gets only what `remote.interactive` switched on, and works under the narrower remote policy.
 * Records are partitioned by origin, so the two never see each other's sessions, notes or conversations.
 */
export interface Workbench {
  origin: JobOrigin;
  config: Config;
  policy: ExecutionPolicy;
  sessions?: SessionService;
  memory?: MemoryService;
  /** Git operations are available (git.exe is configured and the connection may use them). */
  git: boolean;
  browser?: BrowserFacade;
  computer?: ComputerFacade;
  /** False after a desktop permission change until the owner restarts this daemon. */
  desktopPolicyCurrent?: () => boolean;
  bridge?: BridgeService;
  /** Screen Vision (Windows): fitted, tiled pictures for the browser and desktop tools. Present when either of them is. */
  vision?: VisionFacade;
  /** Integration registry and MCP hub health (PC only: they name installed programs and the hosted servers). */
  integrations?: Integrations;
  /** Skills Manager (PC only: skills are instructions local agents follow with the owner's permissions; see src/skills.ts). */
  skills?: SkillsService;
  /** Task Orchestrator (multi-step desktop plans with evidence); present exactly when computer is, and runs through this connection's own desktop tools. */
  orchestrator?: TaskOrchestrator;
}

const callerClosers = new WeakMap<Workbench, () => Promise<void>>();

/** Gives a workbench with the computer facade its orchestrator; plan steps call the same tools this origin's connections have. */
export function attachOrchestrator(bench: Workbench, db: DatabaseSync, isHalted?: () => boolean): void {
  if (!bench.computer) return;
  const caller = desktopCaller(bench);
  callerClosers.set(bench, () => caller.close());
  bench.orchestrator = new TaskOrchestrator({ db, origin: bench.origin, stateDir: bench.config.stateDir, caller, isHalted });
}

export interface WorkbenchOptions {
  /** Returns true when the daemon halt switch is set. */
  isHalted?: () => boolean;
}

export interface Workbenches {
  db: DatabaseSync;
  readActivity: SessionReadActivity;
  local: Workbench;
  remote?: Workbench;
  /** Live bridge monitoring; the daemon starts it, other processes only read what it recorded. */
  monitor?: BridgeMonitor;
  /** The computer-use driver on the shared desktop host, for computer_task jobs (absent without a host: not Windows, or desktop control off). */
  computerDriver?: ComputerDriver;
  /** Attaches a built-in Playwright MCP hub when config.mcpServers does not list one. */
  attachBrowser(browserHub: McpHub): void;
  /** Live-synchronizes desktop control facades, host, and orchestrators with an updated approved policy without restarting the daemon. */
  syncDesktopPolicy(next: Config): boolean;
  invalidateDesktopPolicy(next: Config): boolean;
  close(): Promise<void>;
}

const nonShell = (config: Config): string[] => Object.entries(config.commands ?? {}).filter(([, spec]) => !spec.shell).map(([name]) => name);

/** The names of the optional features a workbench offers, for capability discovery. */
export function featureNames(bench: Workbench | undefined): string[] {
  return bench ? [bench.browser && 'browser', bench.computer && bench.desktopPolicyCurrent?.() !== false && 'computer', bench.bridge && 'bridge'].filter((name): name is string => Boolean(name)) : [];
}

export function createWorkbenches(config: Config, local: ExecutionPolicy, remote?: ExecutionPolicy, db: DatabaseSync = openStore(config.stateDir), hub?: McpHub, options?: WorkbenchOptions): Workbenches {
  const readActivity = new SessionReadActivity(db);
  // Facades are constructed with one policy snapshot. Never execute against an obsolete scope.
  const desktopSignature = (value: Config): string => JSON.stringify({
    local: value.computerUse ?? null,
    remote: value.remote?.interactive.computer === true,
    tiers: value.remote?.interactive.desktop ?? null,
    source: value.permissions?.source ?? 'config',
    locked: value.permissions?.lockdown === true,
    stateDir: value.stateDir,
  });
  let currentConfig = config;
  let desktopRestartRequired = false;
  const desktopPolicyCurrent = (): boolean => !desktopRestartRequired;
  const gitReady = Boolean(config.gitExecutable);
  const isHalted = options?.isHalted;
  // One browser and one desktop exist, so one facade each serves both connections; its lease keeps the two apart.
  const wantsBrowser = hub?.names().includes('playwright') === true;
  const wantsComputer = config.computerUse?.enabled === true && config.computerUse.allowedApps.length > 0;
  // One long-running desktop host serves both connections; it is started on first use, not here.
  let host = process.platform === 'win32' && (wantsBrowser || wantsComputer) ? createDesktopHost(undefined, { allowElevated: config.computerUse?.allowElevated === true }) : undefined;
  let vision = host ? new VisionFacade(new Vision(host), host, db, config, isHalted, desktopPolicyCurrent) : undefined;
  const activeBenches: { local?: Workbench; remote?: Workbench } = {};
  let extraBrowserHub: McpHub | undefined;
  let browser: BrowserFacade | undefined;
  let computerDriver: ComputerDriver | undefined;
  let computer: ComputerFacade | undefined;
  const cancelActiveWork = (): void => {
    browser?.cancelActive();
    computer?.cancelActive();
    hub?.cancelActive?.();
    extraBrowserHub?.cancelActive?.();
    if (host?.telemetry().running) host.stop();
    activeBenches.local?.sessions?.cancelAll();
    activeBenches.remote?.sessions?.cancelAll();
    activeBenches.local?.orchestrator?.cancelActive();
    activeBenches.remote?.orchestrator?.cancelActive();
  };
  // Both owner switches invalidate queued work and request cancellation of active local calls within one polling interval.
  const stopWatch = setInterval(() => {
    if (isEmergencyStopped(currentConfig.stateDir, isHalted).stopped) cancelActiveWork();
  }, 1_000);
  stopWatch.unref();
  browser = wantsBrowser && hub ? new BrowserFacade(hub, db, 'playwright', vision?.vision,
    { assertRunning: () => assertNotEmergencyStopped(currentConfig.stateDir, isHalted) }) : undefined;
  // The computer_* steps run on the same host as the desktop tools; the old per-call driver remains only where no host exists.
  computerDriver = host && wantsComputer ? hostDriver(host, () => currentConfig) : undefined;
  computer = wantsComputer ? new ComputerFacade(config, db, computerDriver, vision?.vision, host ? new WindowManager(host, config) : undefined,
    host ? new InputControl(host, config) : undefined, host, { isHalted, onEmergencyStop: cancelActiveWork, isPolicyCurrent: desktopPolicyCurrent }) : undefined;
  const bridgeOn = config.bridge?.enabled === true;
  const monitor = bridgeOn ? new BridgeMonitor(db) : undefined;
  const localBench: Workbench = {
    origin: 'local', config, policy: local, git: gitReady, browser, computer, vision, desktopPolicyCurrent,
    sessions: new SessionService({ db, readActivity, stateDir: config.stateDir, policy: local, config, origin: 'local', commands: nonShell(config), shell: config.shell?.enabled === true }),
    memory: new MemoryService(db, 'local'),
    bridge: bridgeOn ? new BridgeService({ db, config, policy: local, origin: 'local', monitor }) : undefined,
    integrations: new Integrations({ config, db, hub }),
    skills: new SkillsService({ config, db, policy: local, hub }),
  };
  activeBenches.local = localBench;
  let remoteBench: Workbench | undefined;
  if (config.remote && remote) {
    const switches = config.remote.interactive;
    remoteBench = {
      origin: 'remote', config, policy: remote, git: switches.git && gitReady, desktopPolicyCurrent,
      browser: switches.browser ? browser : undefined,
      computer: switches.computer ? computer : undefined,
      vision: (switches.browser && browser) || (switches.computer && computer) ? vision : undefined,
      sessions: switches.sessions ? new SessionService({ db, readActivity, stateDir: config.stateDir, policy: remote, config, origin: 'remote',
        commands: switches.commands.filter((name) => nonShell(config).includes(name)), shell: config.shell?.enabled === true && switches.shell === true }) : undefined,
      memory: switches.memory ? new MemoryService(db, 'remote') : undefined,
      bridge: bridgeOn && switches.bridge ? new BridgeService({ db, config, policy: remote, origin: 'remote', monitor }) : undefined,
    };
    activeBenches.remote = remoteBench;
  }
  attachOrchestrator(localBench, db, isHalted);
  if (remoteBench) attachOrchestrator(remoteBench, db, isHalted);
  const result: Workbenches = {
    db, readActivity, local: localBench, remote: remoteBench, monitor, computerDriver,
    attachBrowser: (browserHub) => {
      if (localBench.browser || !browserHub.names().includes('playwright')) return;
      extraBrowserHub = browserHub;
      browser = new BrowserFacade(browserHub, db, 'playwright', vision?.vision,
        { assertRunning: () => assertNotEmergencyStopped(currentConfig.stateDir, isHalted) });
      localBench.browser = browser;
      if (remoteBench && remoteBench.config.permissions?.lockdown !== true && remoteBench.config.remote?.interactive.browser === true) {
        remoteBench.browser = browser;
        if (vision) remoteBench.vision = vision;
      }
    },
    syncDesktopPolicy: (next) => {
      const changed = desktopSignature(currentConfig) !== desktopSignature(next);
      if (!changed) return false;
      const prevApps = new Set((currentConfig.computerUse?.allowedApps ?? []).map((a) => a.toLowerCase()));
      const nextApps = new Set((next.computerUse?.allowedApps ?? []).map((a) => a.toLowerCase()));
      const removedAny = [...prevApps].some((a) => !nextApps.has(a));
      currentConfig = next;
      const locked = next.permissions?.lockdown === true;
      const wantsNow = !locked && next.computerUse?.enabled === true && next.computerUse.allowedApps.length > 0;
      const wantsRemote = wantsNow && next.remote?.interactive.computer === true;
      if (wantsNow) {
        if (!host && process.platform === 'win32') {
          host = createDesktopHost(undefined, { allowElevated: next.computerUse?.allowElevated === true });
        }
        if (host && !vision) {
          vision = new VisionFacade(new Vision(host), host, db, next, isHalted, desktopPolicyCurrent);
        } else {
          vision?.updateConfig(next);
        }
        if (host && !computerDriver) {
          computerDriver = hostDriver(host, () => currentConfig);
        }
        if (!computer) {
          computer = new ComputerFacade(next, db, computerDriver, vision?.vision, host ? new WindowManager(host, next) : undefined,
            host ? new InputControl(host, next) : undefined, host, { isHalted, onEmergencyStop: cancelActiveWork, isPolicyCurrent: desktopPolicyCurrent });
        } else {
          if (removedAny) computer.cancelActive();
          computer.updateConfig(next);
        }
        result.computerDriver = computerDriver;
        localBench.computer = computer;
        localBench.vision = vision;
        if (!localBench.orchestrator) attachOrchestrator(localBench, db, isHalted);
        if (remoteBench) {
          if (wantsRemote) {
            remoteBench.computer = computer;
            remoteBench.vision = vision;
            if (!remoteBench.orchestrator) attachOrchestrator(remoteBench, db, isHalted);
          } else {
            remoteBench.orchestrator?.cancelActive();
            remoteBench.orchestrator = undefined;
            remoteBench.computer = undefined;
            remoteBench.vision = remoteBench.browser ? vision : undefined;
          }
        }
      } else {
        computer?.cancelActive();
        localBench.orchestrator?.cancelActive();
        remoteBench?.orchestrator?.cancelActive();
        if (host?.telemetry().running) host.stop();
        computer?.updateConfig(next);
        vision?.updateConfig(next);
        result.computerDriver = undefined;
        localBench.computer = undefined;
        localBench.orchestrator = undefined;
        if (remoteBench) {
          remoteBench.computer = undefined;
          remoteBench.orchestrator = undefined;
          remoteBench.vision = !locked && remoteBench.browser ? vision : undefined;
        }
      }
      desktopRestartRequired = false;
      return true;
    },
    invalidateDesktopPolicy: (next) => {
      if (desktopRestartRequired || (!config.computerUse?.enabled && !next.computerUse?.enabled) || desktopSignature(config) === desktopSignature(next)) return false;
      desktopRestartRequired = true;
      computer?.cancelActive();
      localBench.orchestrator?.cancelActive(); remoteBench?.orchestrator?.cancelActive();
      if (host?.telemetry().running) host.stop();
      return true;
    },
    close: async () => {
      // Desktop plans still running become interrupted; they can be continued after the restart.
      localBench.orchestrator?.close(); remoteBench?.orchestrator?.close();
      await Promise.all([callerClosers.get(localBench)?.(), remoteBench ? callerClosers.get(remoteBench)?.() : undefined].map((p) => p?.catch(() => undefined)));
      // Commands still running at shutdown are stopped, then given a moment to record their end.
      localBench.sessions?.cancelAll(); remoteBench?.sessions?.cancelAll();
      monitor?.stop();
      clearInterval(stopWatch);
      host?.stop(true);
      try {
        await Promise.all([localBench.sessions?.idle(), remoteBench?.sessions?.idle()]);
      } finally {
        try { readActivity.close(); } finally { db.close(); }
      }
    },
  };
  return result;
}
