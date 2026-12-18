import { copyFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type { Config, DesktopTier, JobOrigin } from './types.js';
import { NOT_REQUESTABLE, TIERS, assertNotStopped, deniedApps, takeApproval, tierFor } from './desktop-guard.js';
import { recordAudit } from './store.js';

/**
 * Lets a connection ask for one more application for desktop control. Nothing is granted by asking: the request waits for the owner's
 * approval on the PC, is used once, and only then is the application added, both to the running daemon and to the configuration file.
 * The tier is observe or interact; manage (launch, close, move windows) stays a decision the owner writes into the configuration himself.
 */

/** A Windows process name; it may contain spaces ("DeepSeek Harness.exe"), never a path. The same pattern as in src/config.ts. */
export const APP_NAME = /^[a-z0-9][a-z0-9 ._-]{0,59}\.exe$/i;

// The hard-deny lists live in src/desktop-guard.ts (deniedApps uses them); re-exported here for existing importers.
export { NOT_REQUESTABLE, REMOTE_ACCESS_APPS } from './desktop-guard.js';

export type RequestableTier = 'observe' | 'interact';
export interface AppGrant { app: string; tier: DesktopTier; changed: boolean; persisted: boolean; note: string }

const rank = (tier: DesktopTier): number => TIERS.indexOf(tier);

/** Writes the two entries into the configuration file, keeping everything else as it is. The previous file is kept beside it. */
function persist(config: Config, app: string, origin: JobOrigin, tier: RequestableTier): boolean {
  if (!config.configPath) return false;
  try {
    const raw = JSON.parse(readFileSync(config.configPath, 'utf8')) as Record<string, unknown>;
    const computerUse = raw.computerUse as Record<string, unknown> | undefined;
    if (!computerUse || !Array.isArray(computerUse.allowedApps)) return false;
    const listed = computerUse.allowedApps as string[];
    if (!listed.some((item) => typeof item === 'string' && item.toLowerCase() === app)) {
      listed.push(app);
      computerUse.apps = { ...(computerUse.apps as Record<string, string> | undefined), [app]: tier };
    }
    if (origin === 'remote') {
      const remote = raw.remote as Record<string, unknown> | undefined;
      if (!remote) return false;
      const interactive = (remote.interactive ??= {}) as Record<string, unknown>;
      const desktop = (interactive.desktop ??= {}) as Record<string, unknown>;
      for (const key of Object.keys(desktop)) if (key.toLowerCase() === app) delete desktop[key];
      desktop[app] = tier;
    }
    copyFileSync(config.configPath, `${config.configPath}.before-app-grant`);
    const temporary = `${config.configPath}.writing`;
    writeFileSync(temporary, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, config.configPath);
    return true;
  } catch { return false; }
}

export function requestApp(config: Config, db: DatabaseSync, origin: JobOrigin, name: string, tier: RequestableTier, approvalId?: string): AppGrant {
  if (config.permissions?.lockdown) throw new Error('Permissions are in lockdown. Review the policy locally before requesting application access.');
  const settings = config.computerUse;
  if (!settings?.enabled) throw new Error('Desktop control is not enabled on this PC');
  if (origin === 'remote' && !config.remote?.interactive.computer) throw new Error('Desktop control is not enabled for this connection');
  assertNotStopped(config.stateDir);
  if (!APP_NAME.test(name)) throw new Error('Give the process name of the application, for example illustrator.exe');
  const app = name.toLowerCase();
  if (NOT_REQUESTABLE.includes(app)) throw new Error('Terminals, script hosts, system consoles and remote-access tools cannot be requested or controlled');
  if (deniedApps(config).includes(app)) throw new Error('This application is on the denied list and can never be permitted');
  const current = tierFor(config, origin, app);
  if (current !== undefined && rank(current) >= rank(tier)) {
    // The owner's allowlist answers here with no prompt (nas-agent apps allow, App Manager); the grant is recorded like an approved one.
    recordAudit(db, origin, 'desktop:request-app', `${app} at ${tier} granted without a prompt: already permitted at ${current} (${config.permissions?.source ?? 'config'})`);
    return { app, tier: current, changed: false, persisted: true, note: 'The application is already permitted at this tier or above.' };
  }

  // An approved policy overrides config.json at every reload. Never mutate the base file or
  // claim a durable grant that the effective owner-approved policy does not contain.
  if (config.permissions?.source === 'approved') throw new Error('An approved permissions policy is in force. The owner must review and approve application-scope changes locally in Permissions & Access.');
  if (tierFor(config, 'local', app) === 'observe' && tier === 'interact') throw new Error('The local application is limited to observation.');
  const used = takeApproval(db, origin, 'permit-app', `Permit ${app} for desktop control at tier "${tier}" for ${origin === 'remote' ? 'remote connections (ChatGPT)' : 'this PC'}`, { app, tier }, approvalId);

  if (!settings.allowedApps.some((item) => item.toLowerCase() === app)) {
    settings.allowedApps.push(app);
    settings.apps = { ...settings.apps, [app]: tier };
  }
  if (origin === 'remote' && config.remote) config.remote.interactive.desktop = { ...(config.remote.interactive.desktop ?? {}), [app]: tier };
  const persisted = persist(config, app, origin, tier);
  recordAudit(db, origin, 'desktop:permit-app', `${app} at ${tier}, approval ${used}${persisted ? '' : ' (not written to the configuration file)'}`);
  return { app, tier: tierFor(config, origin, app) ?? tier, changed: true, persisted,
    note: persisted ? 'Permitted now and written to the configuration.' : 'Permitted until the daemon restarts; the configuration file could not be updated, so the owner must add it there.' };
}
