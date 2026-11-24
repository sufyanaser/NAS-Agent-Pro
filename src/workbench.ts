import type { DatabaseSync } from 'node:sqlite';
import type { Config, JobOrigin } from './types.js';
import type { ExecutionPolicy } from './policy.js';
import type { McpHub } from './mcp-hub.js';
import { openStore } from './store.js';
import { SessionService } from './sessions.js';
import { MemoryService } from './memory.js';
import { BrowserFacade, ComputerFacade } from './interactive.js';
import { BridgeService } from './bridge.js';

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
  bridge?: BridgeService;
}

export interface Workbenches {
  db: DatabaseSync;
  local: Workbench;
  remote?: Workbench;
  close(): Promise<void>;
}

const nonShell = (config: Config): string[] => Object.entries(config.commands ?? {}).filter(([, spec]) => !spec.shell).map(([name]) => name);

/** The names of the optional features a workbench offers, for capability discovery. */
export function featureNames(bench: Workbench | undefined): string[] {
  return bench ? [bench.browser && 'browser', bench.computer && 'computer', bench.bridge && 'bridge'].filter((name): name is string => Boolean(name)) : [];
}

export function createWorkbenches(config: Config, local: ExecutionPolicy, remote?: ExecutionPolicy, db: DatabaseSync = openStore(config.stateDir), hub?: McpHub): Workbenches {
  const gitReady = Boolean(config.gitExecutable);
  // One browser and one desktop exist, so one facade each serves both connections; its lease keeps the two apart.
  const browser = hub?.names().includes('playwright') ? new BrowserFacade(hub, db) : undefined;
  const computer = config.computerUse?.enabled && config.computerUse.allowedApps.length > 0 ? new ComputerFacade(config, db) : undefined;
  const bridgeOn = config.bridge?.enabled === true;
  const localBench: Workbench = {
    origin: 'local', config, policy: local, git: gitReady, browser, computer,
    sessions: new SessionService({ db, stateDir: config.stateDir, policy: local, config, origin: 'local', commands: nonShell(config) }),
    memory: new MemoryService(db, 'local'),
    bridge: bridgeOn ? new BridgeService({ db, config, policy: local, origin: 'local' }) : undefined,
  };
  let remoteBench: Workbench | undefined;
  if (config.remote && remote) {
    const switches = config.remote.interactive;
    remoteBench = {
      origin: 'remote', config, policy: remote, git: switches.git && gitReady,
      browser: switches.browser ? browser : undefined,
      computer: switches.computer ? computer : undefined,
      sessions: switches.sessions ? new SessionService({ db, stateDir: config.stateDir, policy: remote, config, origin: 'remote',
        commands: switches.commands.filter((name) => nonShell(config).includes(name)) }) : undefined,
      memory: switches.memory ? new MemoryService(db, 'remote') : undefined,
      bridge: bridgeOn && switches.bridge ? new BridgeService({ db, config, policy: remote, origin: 'remote' }) : undefined,
    };
  }
  return {
    db, local: localBench, remote: remoteBench,
    close: async () => {
      // Commands still running at shutdown are stopped, then given a moment to record their end.
      localBench.sessions?.cancelAll(); remoteBench?.sessions?.cancelAll();
      await Promise.all([localBench.sessions?.idle(), remoteBench?.sessions?.idle()]);
      db.close();
    },
  };
}
