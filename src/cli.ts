import { resolve } from 'node:path';
import { activityLogDir } from './activity-log.js';
import { loadConfig } from './config.js';
import { Daemon } from './daemon.js';
import { Ledger } from './ledger.js';
import type { JobInput } from './types.js';
import { runNasMcpServer } from './mcp-server.js';
import { McpHub } from './mcp-hub.js';
import { ExecutionPolicy } from './policy.js';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEVICE_TOKEN_FILE, readDeviceToken, tokenFingerprint } from './relay-client.js';
import { deviceQuery, registerDevice } from './enroll.js';
import type { Config } from './types.js';
import { clearStop, decideApproval, listApprovals, readStop, recordStopAudit, setStop } from './desktop-guard.js';
import { openStore } from './store.js';
import { listGrants, revokeGrants } from './shell.js';
import { developerModeStatus, setDeveloperMode } from './developer-mode.js';
import { buildInfo } from './build-info.js';
import { AGENT_EVENT_VERSION } from './events.js';
import { stampLogLine } from './log-format.js';
import { parseAliasArgument } from './relay-alias.js';
import { acquireInstance, DaemonAlreadyRunning, instanceDir, newInstanceRecord, type InstanceHandle } from './instance.js';

/** Exit code of a second daemon start that was refused because one already runs; the Scheduled Task and the launcher treat it as "nothing to do". */
export const DAEMON_ALREADY_RUNNING_EXIT = 3;

/** The owner's desktop controls, on the PC only: the emergency stop and approvals. No connection can resume or approve. */
function desktopCommand(command: string, rest: string[], config: Config): void {
  const db = openStore(config.stateDir);
  try {
    switch (command) {
      case 'desktop-stop': console.log(JSON.stringify(setStop(config.stateDir, 'owner (CLI)', rest.join(' ')))); recordStopAudit(db, 'stop', rest.join(' ')); break;
      case 'desktop-resume': clearStop(config.stateDir); recordStopAudit(db, 'resume', ''); console.log(JSON.stringify(readStop(config.stateDir))); break;
      case 'desktop-status': console.log(JSON.stringify({ stop: readStop(config.stateDir), pending: listApprovals(db, true) })); break;
      case 'desktop-approvals': console.log(JSON.stringify(listApprovals(db))); break;
      case 'desktop-approve': case 'desktop-deny':
        if (!rest[0]) throw new Error(`${command} needs the approval id`);
        console.log(JSON.stringify(decideApproval(db, rest[0], command === 'desktop-approve')));
        break;
      case 'desktop-grants': console.log(JSON.stringify(listGrants(db))); break;
      case 'desktop-revoke-grants': console.log(JSON.stringify({ revoked: revokeGrants(db) })); break;
      default: throw new Error('Desktop commands: desktop-stop [reason], desktop-resume, desktop-status, desktop-approvals, desktop-approve <id>, desktop-deny <id>, desktop-grants, desktop-revoke-grants');
    }
  } finally { db.close(); }
}

async function remoteCommand(command: string, rest: string[], config: Config): Promise<void> {
  if (command === 'remote-init') {
    const path = join(config.stateDir, DEVICE_TOKEN_FILE);
    if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
    // Only the SHA-256 fingerprint is printed; the relay stores it and never sees the token at rest.
    console.log(JSON.stringify({ deviceTokenSha256: tokenFingerprint(readDeviceToken(config.stateDir)) }));
    return;
  }
  if (!config.remote) throw new Error('Remote control is not configured');
  if (command === 'remote-enroll') {
    // An installed copy: make the id and token if needed and register on the relay. The connector URL is the same for every install.
    console.log(JSON.stringify(await registerDevice(config)));
    return;
  }
  const call = async (path: string, body?: unknown): Promise<unknown> => {
    const reply = await fetch(new URL(`${path}${deviceQuery(config.stateDir)}`, config.remote!.relayUrl), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${readDeviceToken(config.stateDir)}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await reply.text();
    if (!reply.ok) throw new Error(`Relay answered ${reply.status}: ${text.slice(0, 300)}`);
    return JSON.parse(text) as unknown;
  };
  if (command === 'remote-status') console.log(JSON.stringify(await call('/device/status')));
  else if (command === 'remote-approve') {
    if (!rest[0]) throw new Error('remote-approve requires the code shown on the authorization page');
    console.log(JSON.stringify(await call('/device/approve', { code: rest[0] })));
  } else if (command === 'remote-alias') {
    // Owner only (the relay refuses any other token): serve this PC's existing connectors from an installed device, with no re-link.
    const request = parseAliasArgument(rest[0]);
    console.log(JSON.stringify(await call('/device/alias', request.action === 'status' ? undefined : { deviceId: request.deviceId })));
  } else if (command === 'remote-revoke') console.log(JSON.stringify(await call('/device/revoke', {})));
  else throw new Error('Unknown remote command');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const configIndex = args.indexOf('--config');
  if (configIndex < 0 || !args[configIndex + 1]) {
    throw new Error('Usage: nas-agent <command> [arguments] --config <absolute-config.json>');
  }
  const configPath = args[configIndex + 1];
  if (!configPath) throw new Error('Missing config path');
  const config = loadConfig(resolve(configPath));
  args.splice(configIndex, 2);
  const [command, ...rest] = args;
  if (command === 'daemon') {
    // One daemon per user on this PC: the fixed instance record decides before anything of this copy's own state is opened.
    const build = buildInfo();
    let instance: InstanceHandle;
    try {
      instance = await acquireInstance(instanceDir(), newInstanceRecord({ version: build.version, commit: build.commit, eventVersion: AGENT_EVENT_VERSION, configPath: resolve(configPath), stateDir: config.stateDir }));
    } catch (error) {
      if (error instanceof DaemonAlreadyRunning) { console.error(`[nas-agent] ${error.message}`); process.exitCode = DAEMON_ALREADY_RUNNING_EXIT; return; }
      throw error;
    }
    console.error(stampLogLine(`daemon ${build.version} (${build.commit.slice(0, 7)}) instance ${instance.record.instanceId} pid ${process.pid}`));
    try { await new Daemon(config, { log: (message) => console.error(stampLogLine(message)), activityLogDir: activityLogDir(config), instance }).run(); }
    finally { instance.release(); }
    return;
  }
  if (command === 'mcp-server') { await runNasMcpServer(config); return; }
  if (command?.startsWith('remote-')) { await remoteCommand(command, rest, config); return; }
  if (command?.startsWith('desktop-')) { desktopCommand(command, rest, config); return; }
  if (command === 'dev-mode') {
    // The owner's switch, on the PC only: no connection has a tool for it. `dev-mode on [hours] [--workspace <folder>]...`, `dev-mode off` (at once), `dev-mode status`.
    const action = rest[0] ?? 'status';
    if (action === 'on') {
      const folders: string[] = []; let hours: number | undefined;
      for (let i = 1; i < rest.length; i += 1) {
        if (rest[i] === '--workspace') { const folder = rest[i + 1]; if (!folder) throw new Error('--workspace needs a folder'); folders.push(folder); i += 1; }
        else if (hours === undefined && /^\d+(?:\.\d+)?$/.test(rest[i]!)) hours = Number(rest[i]);
        else throw new Error('Usage: dev-mode on [hours] [--workspace <folder>]...');
      }
      console.log(JSON.stringify(setDeveloperMode(config, true, hours, undefined, folders)));
    }
    else if (action === 'off') console.log(JSON.stringify(setDeveloperMode(config, false)));
    else if (action === 'status') console.log(JSON.stringify(developerModeStatus(config)));
    else throw new Error('Usage: dev-mode on [hours] [--workspace <folder>]... | off | status');
    return;
  }
  if (command === 'engines') {
    const { detectEngines } = await import('./agent-adapters.js');
    console.log(JSON.stringify(detectEngines(config), null, 2));
    return;
  }
  if (command === 'models') {
    const { discoverModels } = await import('./model.js');
    console.log(JSON.stringify(await discoverModels(config.models ?? []), null, 2));
    return;
  }
  if (command === 'bridge-login') {
    // The owner signs in to chatgpt.com or claude.ai by hand in a visible browser; nothing is typed or read by this program.
    if (rest[0] !== 'chatgpt' && rest[0] !== 'claude') throw new Error('Usage: bridge-login chatgpt|claude');
    const { bridgeLogin } = await import('./bridge-web.js');
    await bridgeLogin(config, rest[0]);
    return;
  }
  if (command === 'mcp-servers') { console.log(JSON.stringify(config.mcpServers.map((server) => server.name))); return; }
  if (command === 'mcp-tools' || command === 'mcp-call') {
    const hub = new McpHub(config.mcpServers, { policy: new ExecutionPolicy(config) });
    if (!rest[0]) throw new Error('MCP server name required');
    try {
      if (command === 'mcp-tools') console.log(JSON.stringify(await hub.listTools(rest[0])));
      else {
        if (!rest[1]) throw new Error('MCP tool name required');
        const callArgs = rest[2] ? JSON.parse(rest[2]) as Record<string, unknown> : {};
        console.log(JSON.stringify(await hub.callTool(rest[0], rest[1], callArgs)));
      }
    } finally { await hub.close(); }
    return;
  }
  const ledger = new Ledger(config.stateDir, { maxAttempts: config.maxAttempts });
  try {
    switch (command) {
      case 'submit': {
        if (!rest[0]) throw new Error('submit requires a JSON job');
        const input = JSON.parse(rest[0]) as JobInput;
        console.log(JSON.stringify({ id: ledger.submit(input) }));
        break;
      }
      case 'status': console.log(JSON.stringify(rest[0] ? ledger.get(rest[0]) : { halted: ledger.halted() })); break;
      case 'list': console.log(JSON.stringify(ledger.list())); break;
      case 'events': console.log(JSON.stringify(ledger.events(rest[0]))); break;
      case 'cancel': if (!rest[0] || !ledger.cancel(rest[0])) throw new Error('Job not found or terminal'); break;
      case 'halt': ledger.setHalted(true); break;
      case 'resume': ledger.setHalted(false); break;
      default: throw new Error('Commands: daemon, submit, status, list, events, cancel, halt, resume, mcp-server, mcp-servers, mcp-tools, mcp-call, remote-init, remote-enroll, remote-status, remote-approve, remote-alias, remote-revoke, desktop-stop, desktop-resume, desktop-status, desktop-approvals, desktop-approve, desktop-deny, dev-mode, models, engines, bridge-login');
    }
  } finally { ledger.close(); }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
