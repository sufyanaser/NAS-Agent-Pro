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
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ROOT_SCOPES, TOOL_NAMES, applyAppPermissionDirect, applyApproved, approveProposal, discardProposal, editPolicy, extractPolicy, permissionsStatus, readProposal, revokeApproved, stageProposal, type PermissionPolicy, type RootScope, type ToolName } from './permissions.js';
import { DEVICE_TOKEN_FILE, readDeviceToken, tokenFingerprint } from './relay-client.js';
import { connectorUrl, deviceQuery, enrollWithKey, readLink, registerDevice, remoteMode, setLink, signedCall } from './enroll.js';
import { commitRotation, describeIdentity, discardRotation, loadIdentity, loadOrCreateIdentity, loadPendingRotation, prepareRotation, resetIdentity, type DeviceIdentity } from './device-identity.js';
import type { Config } from './types.js';
import { clearStop, decideApproval, listApprovals, readStop, recordStopAudit, setStop, tierFor } from './desktop-guard.js';
import { openStore, recordAudit } from './store.js';
import { listGrants, revokeGrant, revokeGrants, setGrantExpiry } from './shell.js';
import { developerModeStatus, eligibleDeveloperWorkspaces, setDeveloperMode } from './developer-mode.js';
import { discoverInstalledApps, windowsProbe } from './app-probe.js';
import { buildInfo } from './build-info.js';
import { AGENT_EVENT_VERSION } from './events.js';
import { stampLogLine } from './log-format.js';
import { parseAliasArgument } from './relay-alias.js';
import { UPDATE_POLICIES, artifactFor, checkForUpdate, checkPublisher, currentPlatform, downloadInstaller, isUpdatePolicy, readInstalled, readUpdateState, recordFailure, resolveInstallRoot, setUpdatePolicy, settlePending, startInstaller, tooManyFailures, verifyMacDmgUpdate, writeUpdateState } from './updater.js';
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
      case 'desktop-revoke-grant': {
        const [origin, ...reason] = rest;
        if (!origin || reason.length === 0) throw new Error('desktop-revoke-grant needs <local|remote> <reason>');
        console.log(JSON.stringify({ revoked: revokeGrant(db, origin, reason.join(' ')) }));
        break;
      }
      case 'desktop-grant-expiry': {
        const [origin, limit, ...reason] = rest;
        if (!origin || !limit || reason.length === 0 || !(limit === 'never' || /^\d+$/.test(limit))) throw new Error('desktop-grant-expiry needs <local|remote> <hours|never> <reason>');
        console.log(JSON.stringify({ changed: setGrantExpiry(db, origin, reason.join(' '), limit === 'never' ? null : Number(limit)) }));
        break;
      }
      // What was approved and what ran: the owner's record, newest first. Details are cut short; nothing here is a secret the scripts could not see.
      case 'desktop-history': {
        const limit = Math.min(Math.max(Number(rest[0] ?? 100) || 100, 1), 500);
        const rows = db.prepare("SELECT at, origin, tool, detail FROM interactive_audit WHERE tool LIKE 'shell:%' OR tool LIKE 'desktop:%' OR tool LIKE 'computer%' ORDER BY id DESC LIMIT ?").all(limit) as { at: string; origin: string; tool: string; detail: string }[];
        console.log(JSON.stringify(rows.map((row) => ({ at: row.at, origin: row.origin, tool: row.tool, detail: String(row.detail ?? '').slice(0, 300) }))));
        break;
      }
      default: throw new Error('Desktop commands: desktop-stop [reason], desktop-resume, desktop-status, desktop-approvals, desktop-approve <id>, desktop-deny <id>, desktop-grants, desktop-revoke-grants, desktop-revoke-grant <origin> <reason>, desktop-grant-expiry <origin> <hours|never> <reason>, desktop-history [limit]');
    }
  } finally { db.close(); }
}

const APPS_USAGE = 'apps list | apps allow <name.exe> [--tier observe|interact] [--via cli|ui] | apps revoke <name.exe> [--via cli|ui]';

/**
 * The owner's desktop app allowlist, on the PC only. A thin wrapper over the approved permissions (applyAppPermissionDirect in
 * src/permissions.ts), so permissions.json stays the one source of truth and its digest covers every change. An allowed application is granted at
 * once (the daemon hot-reloads permissions.json, no restart) and desktop_request_app then answers it without a prompt, for this PC and for
 * remote connections. The tier is observe or interact; manage stays a decision written into config.json. Terminals, script hosts, consoles,
 * remote-access tools, credential stores and the agent's own processes are refused (editPolicy). No connection has a tool for any of it, and a
 * session script that names it is refused (src/shell.ts).
 */
function appsCommand(rest: string[], config: Config): void {
  const [action = 'list', name, ...flags] = rest;
  const list = (): unknown => {
    const live = config.configPath ? loadConfig(config.configPath) : config;
    const apps = [...new Set((live.computerUse?.allowedApps ?? []).map((app) => app.toLowerCase()))];
    return { source: live.permissions?.source ?? 'config', ...(live.permissions?.error ? { error: live.permissions.error } : {}),
      apps: apps.map((app) => ({ app, local: tierFor(live, 'local', app) ?? 'none', remote: tierFor(live, 'remote', app) ?? 'none' })) };
  };
  if (action === 'list' && name === undefined) { console.log(JSON.stringify(list(), null, 2)); return; }
  if ((action !== 'allow' && action !== 'revoke') || !name || name.startsWith('--')) throw new Error(`Usage: nas-agent ${APPS_USAGE}`);
  let tier: 'observe' | 'interact' = 'observe';
  let via: 'cli' | 'ui' = 'cli';
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i];
    const value = flags[++i];
    if (flag === '--tier' && action === 'allow') {
      if (value === 'manage') throw new Error('manage (launch, close, move windows) is granted only in config.json by the owner');
      if (value !== 'observe' && value !== 'interact') throw new Error('--tier must be observe or interact');
      tier = value;
    } else if (flag === '--via') {
      if (value !== 'cli' && value !== 'ui') throw new Error('--via must be cli or ui');
      via = value;
    } else throw new Error(`Unknown flag ${String(flag)}; usage: nas-agent ${APPS_USAGE}`);
  }
  if (!config.configPath) throw new Error('apps needs a configuration file');
  const app = name.toLowerCase();
  if (action === 'revoke' && !(config.computerUse?.allowedApps ?? []).some((item) => item.toLowerCase() === app)) throw new Error(`${app} is not allowed; nothing to revoke`);
  const base: unknown = JSON.parse(readFileSync(config.configPath, 'utf8'));
  const ctx = { stateDir: config.stateDir, configPath: config.configPath, protectedPaths: config.protectedPaths ?? [] };
  const record = applyAppPermissionDirect(ctx, base, app, action === 'allow' ? tier : 'remove', via);
  const db = openStore(config.stateDir);
  try { recordAudit(db, 'local', `desktop:apps-${action}`, `${app}${action === 'allow' ? ` at ${tier}` : ''} via ${via}, policy ${record.digest.slice(0, 12)}`); }
  finally { db.close(); }
  console.log(JSON.stringify({ [action === 'allow' ? 'allowed' : 'revoked']: app, ...(action === 'allow' ? { tier } : {}), digest: record.digest, ...(list() as object) }, null, 2));
}

const PERMISSIONS_USAGE ='permissions status | import <config.json> | tool <sessions|memory|git|browser|computer|bridge|shell> on|off | root add|remove read|write <folder> [--scope both|local|remote] | ack-broad <folder> | approve <digest> [--via cli|ui] | discard | revoke';

/**
 * The owner's permission management, on the PC only (src/permissions.ts): edits build a proposal, `approve` makes it the approved policy.
 * No connection has a tool for any of it, and a session script that names these commands or files is refused (src/shell.ts).
 */
function permissionsCommand(rest: string[], config: Config): void {
  if (!config.configPath) throw new Error('permissions needs a configuration file');
  const configPath = config.configPath;
  const base: unknown = JSON.parse(readFileSync(configPath, 'utf8'));
  const ctx = { stateDir: config.stateDir, configPath, protectedPaths: config.protectedPaths ?? [] };
  const status = (): void => console.log(JSON.stringify(permissionsStatus(ctx, base, undefined), null, 2));
  /** The proposal being edited, or the permissions in force when there is none yet. */
  const working = (): PermissionPolicy => readProposal(config.stateDir)?.policy ?? extractPolicy(applyApproved(base, configPath).raw);
  const stage = (policy: PermissionPolicy, source: string): void => { stageProposal(config.stateDir, policy, source); status(); };
  const [action = 'status', ...actionArgs] = rest;
  const [a, b] = actionArgs;
  switch (action) {
    case 'status': status(); break;
    case 'import': {
      if (!a) throw new Error('permissions import needs the path of the earlier config.json');
      const earlier: unknown = JSON.parse(readFileSync(a, 'utf8'));
      if (!earlier || typeof earlier !== 'object' || Array.isArray(earlier)) throw new Error('The file is not a configuration');
      stage(extractPolicy(earlier), `import:${basename(a)}`);
      break;
    }
    case 'app': {
      if (!a || (b !== 'observe' && b !== 'interact' && b !== 'remove')) throw new Error('Usage: permissions app <name.exe> observe|interact|remove');
      stage(editPolicy(working(), { op: 'app', name: a, tier: b }), 'cli');
      break;
    }
    case 'app-apply': {
      if (!a || (b !== 'observe' && b !== 'interact' && b !== 'remove')) throw new Error('Usage: permissions app-apply <name.exe> observe|interact|remove [--via ui|cli]');
      let via: 'cli' | 'ui' = 'cli';
      for (let i = 2; i < actionArgs.length; i++) {
        if (actionArgs[i] === '--via') {
          const val = actionArgs[++i];
          if (val !== 'cli' && val !== 'ui') throw new Error('--via must be cli or ui');
          via = val;
        }
      }
      const record = applyAppPermissionDirect(ctx, base, a, b, via);
      const db = openStore(config.stateDir);
      try { recordAudit(db, 'local', 'desktop:app-apply', `${a.toLowerCase()} ${b} via ${via}, policy ${record.digest.slice(0, 12)}`); }
      finally { db.close(); }
      status();
      break;
    }
    case 'tool': {
      if (!(TOOL_NAMES as readonly string[]).includes(a ?? '') || (b !== 'on' && b !== 'off')) throw new Error(`Usage: permissions tool <${TOOL_NAMES.join('|')}> on|off`);
      stage(editPolicy(working(), { op: 'tool', name: a as ToolName, on: b === 'on' }), 'cli');
      break;
    }
    case 'root': {
      const positional: string[] = [];
      let scope: RootScope = 'both';
      for (let i = 0; i < actionArgs.length; i += 1) {
        const arg = actionArgs[i]!;
        if (arg === '--scope') {
          const val = actionArgs[i + 1];
          if (!val || !(ROOT_SCOPES as readonly string[]).includes(val)) throw new Error('Usage: permissions root add|remove read|write <folder> [--scope both|local|remote]');
          scope = val as RootScope;
          i += 1;
        } else if (arg.startsWith('--')) {
          throw new Error(`Unknown flag ${arg}; usage: permissions root add|remove read|write <folder> [--scope both|local|remote]`);
        } else {
          positional.push(arg);
        }
      }
      const [p0, p1, p2, extra] = positional;
      let kind: 'read' | 'write';
      let add: boolean;
      if ((p0 === 'add' || p0 === 'remove') && (p1 === 'read' || p1 === 'write') && p2 && !extra) {
        add = p0 === 'add'; kind = p1;
      } else if ((p0 === 'read' || p0 === 'write') && (p1 === 'add' || p1 === 'remove') && p2 && !extra) {
        kind = p0; add = p1 === 'add';
      } else {
        throw new Error('Usage: permissions root add|remove read|write <folder> [--scope both|local|remote]');
      }
      stage(editPolicy(working(), { op: 'root', kind, add, folder: p2, scope }), 'cli');
      break;
    }
    case 'ack-broad': {
      if (!a) throw new Error('Usage: permissions ack-broad <folder>');
      stage(editPolicy(working(), { op: 'ack-broad', folder: a }), 'cli');
      break;
    }
    case 'approve': {
      const positional: string[] = [];
      let via: 'cli' | 'ui' = 'cli';
      for (let i = 0; i < actionArgs.length; i += 1) {
        const arg = actionArgs[i]!;
        if (arg === '--via') {
          const val = actionArgs[i + 1];
          if (val !== 'cli' && val !== 'ui') throw new Error('Usage: permissions approve <digest> [--via cli|ui]');
          via = val;
          i += 1;
        } else if (arg.startsWith('--')) {
          throw new Error(`Unknown flag ${arg}; usage: permissions approve <digest> [--via cli|ui]`);
        } else {
          positional.push(arg);
        }
      }
      const [digest, extra] = positional;
      if (!digest || extra) throw new Error('permissions approve needs the digest shown by `permissions status`');
      const record = approveProposal(ctx, base, digest, via);
      console.log(JSON.stringify({ approved: true, digest: record.digest, approvedAt: record.approvedAt, approvedVia: record.approvedVia, note: 'The running daemon hot-reloads approved permissions automatically; GET /health reports this digest.' }));
      break;
    }
    case 'discard': discardProposal(config.stateDir); status(); break;
    case 'revoke': revokeApproved(config.stateDir); console.log(JSON.stringify({ revoked: true, note: 'The running daemon hot-reloads config.json automatically.' })); break;
    default: throw new Error(`Usage: ${PERMISSIONS_USAGE}`);
  }
}

/**
 * Updates, run by the owner: `update-check` asks the channel of this installed copy whether a newer signed release exists;
 * `update-apply` downloads it, checks it against the signed manifest and the pinned publisher, and starts the installer.
 * Nothing here runs by itself, and a copy never changes channel.
 */
async function updateCommand(command: string, rest: string[], config: Config): Promise<void> {
  // An installed copy keeps cli.js at <root>\app\resources\daemon\dist\src (Windows) or Contents/Resources/daemon/dist/src (macOS). Tests point at a folder of their own.
  const installRoot = resolveInstallRoot(import.meta.dirname, process.platform, process.env.NAS_AGENT_INSTALL_ROOT);
  if (command === 'update-policy') {
    const requested = rest[0];
    if (!requested) { console.log(JSON.stringify({ policy: readUpdateState(config.stateDir).policy, allowed: UPDATE_POLICIES })); return; }
    if (!isUpdatePolicy(requested)) throw new Error(`Usage: update-policy [${UPDATE_POLICIES.join('|')}]`);
    const next = setUpdatePolicy(config.stateDir, requested);
    console.log(JSON.stringify({ policy: next.policy }));
    return;
  }
  if (command === 'update-status') {
    const state = readUpdateState(config.stateDir);
    let installed: { version: string; channel: string; commit: string; signed: boolean } | null = null;
    try { installed = readInstalled(installRoot); } catch { installed = null; }
    const lastInstall = installed ? settlePending(config.stateDir, installed.version) : 'none';
    console.log(JSON.stringify({ installed, platform: currentPlatform(), lastInstall, state }));
    return;
  }
  const baseIndex = rest.indexOf('--base');
  const base = baseIndex >= 0 ? rest[baseIndex + 1] : undefined;
  const installed = readInstalled(installRoot);
  const settled = settlePending(config.stateDir, installed.version);
  const prevState = readUpdateState(config.stateDir);
  if (command === 'update-apply' && prevState.policy === 'paused' && !rest.includes('--force')) {
    throw new Error('Updates are currently paused by policy. Change policy with "update-policy manual" or pass --force.');
  }
  const check = await checkForUpdate(installed, base ? { base } : {});
  const nowIso = new Date().toISOString();
  writeUpdateState(config.stateDir, {
    ...prevState,
    lastCheckAt: nowIso,
    lastResult: check.available ? `${check.manifest!.version} available` : (check.reason ?? 'none'),
    ...(check.manifest ? { latestVersion: check.manifest.version, ...(check.manifest.releaseNotes ? { releaseNotes: check.manifest.releaseNotes } : {}) } : {}),
    history: [...prevState.history, { version: check.manifest?.version ?? installed.version, at: nowIso, outcome: 'checked' as const, detail: check.available ? 'update available' : (check.reason ?? 'up to date') }].slice(-20),
  });
  const summary = { installed: { version: installed.version, channel: installed.channel }, platform: currentPlatform(), policy: prevState.policy, lastInstall: settled, available: check.available,
    ...(check.manifest ? { release: { version: check.manifest.version, channel: check.manifest.channel, publishedAt: check.manifest.publishedAt, signedBy: check.manifest.keyId, ...(check.manifest.releaseNotes ? { releaseNotes: check.manifest.releaseNotes } : {}) } } : {}),
    ...(check.reason ? { reason: check.reason } : {}) };
  if (command === 'update-check' || !check.available || !check.manifest) { console.log(JSON.stringify(summary)); return; }
  const manifest = check.manifest;
  if (settled === 'waiting') throw new Error('An installer started earlier may still be running; try again in a few minutes.');
  if (tooManyFailures(readUpdateState(config.stateDir), manifest.version) && !rest.includes('--retry')) {
    throw new Error(`Version ${manifest.version} failed to install before and is not tried again by itself. To try once more: update-apply --retry`);
  }
  const file = await downloadInstaller(manifest, join(config.stateDir, 'updates'), base ? { base } : {});
  if (process.platform === 'darwin') {
    const artifact = artifactFor(manifest, currentPlatform());
    const macResult = verifyMacDmgUpdate(file, artifact.sha256);
    const latestState = readUpdateState(config.stateDir);
    writeUpdateState(config.stateDir, {
      ...latestState,
      history: [...latestState.history, { version: manifest.version, at: new Date().toISOString(), outcome: 'started' as const, detail: 'verified macOS DMG downloaded' }].slice(-20),
    });
    console.log(JSON.stringify({ ...summary, ...macResult }));
    return;
  }
  if (process.platform === 'win32') {
    const publisher = checkPublisher(file);
    if (!publisher.ok) {
      rmSync(file, { force: true });
      recordFailure(config.stateDir, manifest.version, publisher.reason ?? 'publisher check failed');
      throw new Error(`The update was refused and deleted: ${publisher.reason ?? 'publisher check failed'}`);
    }
  }
  const latestState = readUpdateState(config.stateDir);
  writeUpdateState(config.stateDir, {
    ...latestState,
    history: [...latestState.history, { version: manifest.version, at: new Date().toISOString(), outcome: 'started' as const }].slice(-20),
  });
  startInstaller(file, installRoot, config.stateDir, manifest.version);
  console.log(JSON.stringify({ ...summary, started: true, note: 'the installer is running; the program restarts when it finishes. Run update-check afterwards to confirm.' }));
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
  const mode = remoteMode(config.stateDir);
  // The device's public facts and the owner's link switch. No key is opened and nothing is sent anywhere.
  if (command === 'remote-identity') {
    console.log(JSON.stringify({ mode, identity: describeIdentity(config.stateDir) ?? null, link: mode === 'key' ? readLink(config.stateDir) : null, connectorUrl: connectorUrl(config.remote) }));
    return;
  }
  // The owner's consent to connect this PC to the relay. The running daemon follows the switch within seconds, with no restart.
  if (command === 'remote-link') {
    if (mode !== 'key') throw new Error('This install uses a device token from an earlier version; it has no link switch.');
    if (rest[0] === 'status' || rest[0] === undefined) { console.log(JSON.stringify(readLink(config.stateDir))); return; }
    if (rest[0] !== 'on' && rest[0] !== 'off') throw new Error('Usage: remote-link on|off|status');
    console.log(JSON.stringify(setLink(config.stateDir, rest[0] === 'on')));
    return;
  }
  if (command === 'remote-enroll') {
    // Running this command is the owner's request to enroll. A legacy install registers with its token as before.
    if (mode === 'legacy') { console.log(JSON.stringify(await registerDevice(config))); return; }
    const result = await enrollWithKey(config, loadOrCreateIdentity(config.stateDir));
    if (result.registered) setLink(config.stateDir, true);
    console.log(JSON.stringify(result));
    return;
  }
  // Sets the identity aside so this PC gets a new one. Only the owner runs it, by name and with the word "yes"; nothing does it automatically.
  if (command === 'remote-reset-identity') {
    if (mode !== 'key') throw new Error('This install uses a device token from an earlier version; it has no key pair to reset.');
    if (rest[0] !== 'yes') throw new Error('This ends the current identity: its registration and every ChatGPT or Claude connector linked to it stop working. To go ahead: remote-reset-identity yes');
    // Leaving the relay is tried first, and only when this PC is linked and the key still opens. A failure does not stop the reset.
    let unregistered = false;
    if (readLink(config.stateDir).enabled) {
      try { const old = loadIdentity(config.stateDir); if (old) unregistered = (await signedCall(config, old, '/device/unregister', {})).ok; } catch { unregistered = false; }
    }
    setLink(config.stateDir, false);
    console.log(JSON.stringify({ ...resetIdentity(config.stateDir), unregistered, link: 'off', note: 'the daemon makes a new identity within seconds (or at its next start); turn the link on to enroll it' }));
    return;
  }
  // From here on every command talks to the relay as this device. On a key install that needs the owner's consent first: while the link
  // is off nothing is sent, not even a status question, because any signed request tells the relay this device exists.
  if (mode === 'key' && !readLink(config.stateDir).enabled) {
    throw new Error('This PC is not linked to the relay, so nothing was sent. Turn the link on first: remote-link on (or remote-enroll).');
  }
  const identity = mode === 'key' ? loadIdentity(config.stateDir) : undefined;
  if (mode === 'key' && !identity) throw new Error('This PC has no device identity yet; start the daemon once, or run remote-enroll.');
  const call = async (path: string, body?: unknown, as: DeviceIdentity | undefined = identity): Promise<unknown> => {
    // A key device signs every call; a legacy install sends its token, as it always did.
    const reply = as ? await signedCall(config, as, path, body) : await fetch(new URL(`${path}${deviceQuery(config.stateDir)}`, config.remote!.relayUrl), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${readDeviceToken(config.stateDir)}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await reply.text();
    if (!reply.ok) throw new Error(`Relay answered ${reply.status}: ${text.slice(0, 300)}`);
    return JSON.parse(text) as unknown;
  };
  // Leaves the relay: the device, its grants and its tokens are removed there, and the link switch goes off. The local key is kept, so
  // linking again later needs no new identity.
  if (command === 'remote-unregister') {
    const outcome = await call('/device/unregister', {});
    if (mode === 'key') setLink(config.stateDir, false);
    // A rotated key cannot enroll under its id again, so linking later needs a new identity.
    console.log(JSON.stringify({ ...(outcome as object), ...(identity?.rotated ? { note: 'this key was rotated: run "remote-reset-identity yes" before linking this PC again' } : {}) }));
    return;
  }
  // A new key for the same device. The old key signs the request, the new key proves itself, and the new key replaces the old one on
  // this PC only after the relay accepted it. An interrupted rotation is settled on the next run by asking the relay which key it knows.
  if (command === 'remote-rotate-key') {
    if (!identity) throw new Error('Only an install with its own key pair can rotate its key.');
    const origin = new URL(config.remote.relayUrl).origin;
    const waiting = loadPendingRotation(config.stateDir);
    if (waiting) {
      const accepted = await call('/device/status', undefined, waiting).then(() => true, () => false);
      if (accepted) { commitRotation(config.stateDir); console.log(JSON.stringify({ rotated: true, note: 'an earlier rotation the relay had accepted was completed' })); return; }
      discardRotation(config.stateDir);
    }
    const { next, proofText } = prepareRotation(config.stateDir);
    try { await call('/device/rotate', { newPublicKey: next.publicKey, proof: next.sign(proofText(origin)) }); }
    catch (error) {
      // A refusal means the relay still holds the old key, so the prepared one is dropped. Anything else (a lost reply) keeps it for the next run.
      if (/^Relay answered 4\d\d/.test(error instanceof Error ? error.message : '')) discardRotation(config.stateDir);
      throw error;
    }
    commitRotation(config.stateDir);
    console.log(JSON.stringify({ rotated: true, deviceId: identity.deviceId, note: 'the running daemon notices the new key within seconds and reconnects with it' }));
    return;
  }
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
  if (command === 'update-check' || command === 'update-apply' || command === 'update-status' || command === 'update-policy') { await updateCommand(command, rest, config); return; }
  if (command === 'desktop-installed-apps') {
    console.log(JSON.stringify(await discoverInstalledApps(windowsProbe, config.computerUse?.deniedApps)));
    return;
  }
  if (command?.startsWith('desktop-')) { desktopCommand(command, rest, config); return; }
  if (command === 'permissions') { permissionsCommand(rest, config); return; }
  if (command === 'apps') { appsCommand(rest, config); return; }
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
    else if (action === 'status') console.log(JSON.stringify({ ...developerModeStatus(config), eligible: eligibleDeveloperWorkspaces(config) }));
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
      default: throw new Error('Commands: daemon, submit, status, list, events, cancel, halt, resume, mcp-server, mcp-servers, mcp-tools, mcp-call, remote-init, remote-identity, remote-link, remote-enroll, remote-status, remote-approve, remote-alias, remote-revoke, remote-unregister, remote-rotate-key, remote-reset-identity, update-check, update-apply, desktop-stop, desktop-resume, desktop-status, desktop-approvals, desktop-approve, desktop-deny, dev-mode, permissions, models, engines, bridge-login');
    }
  } finally { ledger.close(); }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
