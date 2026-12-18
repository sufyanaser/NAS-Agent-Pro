import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { Config, DesktopTier, JobOrigin } from './types.js';
import { recordGrants } from './shell.js';
import { recordAudit } from './store.js';

/**
 * The rules for desktop control in one place, used by every desktop tool and by the computer_task job:
 *
 * - Tiers per application and per connection: observe (list windows, pictures, read text) < interact (UI Automation actions and input
 *   inside the application's windows) < manage (launch, close, focus, move, resize). A tier never implies the one above it. They are
 *   enforced by narrowing the list of permitted applications handed to the existing per-process checks, so there is no second path.
 * - Denied applications (password managers and the Windows credential prompts, plus computerUse.deniedApps) can never be permitted, and
 *   their windows are blacked out of display and region pictures.
 * - The emergency stop: a file in the state directory, so the CLI, the companion and the daemon all see the same switch without a
 *   connection between them. While it exists every desktop call is refused and the desktop host is ended.
 * - Approvals: a remote call to a sensitive operation records a pending request and answers approval_required at once (the relay gives a
 *   call 25 seconds, so nothing waits); the owner decides on the PC; the same call repeated with the approval id runs once.
 */

export const TIERS: readonly DesktopTier[] = ['observe', 'interact', 'manage'];
const rank = (tier: DesktopTier): number => TIERS.indexOf(tier);

/** Never controllable, whatever the configuration says: credential stores and the Windows credential and elevation prompts. */
export const BUILT_IN_DENIED = ['1password.exe', 'bitwarden.exe', 'keepass.exe', 'keepassxc.exe', 'dashlane.exe', 'lastpass.exe', 'enpass.exe',
  'nordpass.exe', 'roboform.exe', 'credentialuibroker.exe', 'consent.exe', 'lockapp.exe', 'logonui.exe'];

export type ApprovalAction = 'launch' | 'close' | 'window' | 'act';
export const DEFAULT_APPROVE: readonly ApprovalAction[] = ['launch', 'close'];
const APPROVAL_TTL_MS = 15 * 60_000;

export interface StopState { stopped: boolean; at?: string; by?: string; reason?: string }
export interface Approval { id: string; origin: string; action: string; detail: string; status: 'pending' | 'approved' | 'denied' | 'used' | 'expired'; createdAt: string; decidedAt?: string }

/** Thrown when an operation needs the owner's approval; the tool turns it into an approval_required answer. */
export class ApprovalRequired extends Error {
  constructor(readonly approval: Approval, readonly reused = false) { super('approval_required'); }
}

/** Remote-access clients and servers: control of one would hand this PC, or another, to whoever is on the other end. */
export const REMOTE_ACCESS_APPS = ['mstsc.exe', 'msra.exe', 'quickassist.exe', 'teamviewer.exe', 'teamviewer_service.exe', 'anydesk.exe', 'rustdesk.exe',
  'vncviewer.exe', 'tvnviewer.exe', 'winvnc.exe', 'tvnserver.exe', 'remoting_host.exe', 'remoting_desktop.exe', 'parsecd.exe', 'splashtopstreamer.exe',
  'screenconnect.windowsclient.exe', 'ultraviewer_desktop.exe'];

/**
 * Never requestable and never allowed through `apps allow` or `permissions app-apply`: a terminal, script host or system console under desktop
 * control would be a shell without the shell's approval gate, and a remote-access tool would hand the PC to someone else. Owner decision of 2026-12-18:
 * they are also never controllable, even when the policy in force (config.json or permissions.json) lists them (see deniedApps).
 */
export const NOT_REQUESTABLE = ['powershell.exe', 'powershell_ise.exe', 'pwsh.exe', 'cmd.exe', 'windowsterminal.exe', 'wt.exe', 'conhost.exe', 'openconsole.exe', 'wscript.exe', 'cscript.exe',
  'mshta.exe', 'bash.exe', 'wsl.exe', 'regedit.exe', 'regedt32.exe', 'mmc.exe', 'taskmgr.exe', 'msconfig.exe', 'rundll32.exe', 'regsvr32.exe', 'eventvwr.exe', 'perfmon.exe', 'resmon.exe',
  ...REMOTE_ACCESS_APPS];

/**
 * The agent's own processes (daemon, desktop UI, installer). A connection that could act in them could press its own approval buttons, so
 * they are never controllable and their windows are masked in captures. Kept apart from BUILT_IN_DENIED on purpose: src/config.ts refuses a
 * configuration whose allowedApps lists a built-in denied name, and an installation that already lists one of these must not fall into lockdown.
 */
export const AGENT_OWN_APPS = ['nas agent pro.exe', 'nas agent pro ui.exe', 'nas-agent-ui.exe', 'electron.exe', 'node.exe'];

export function deniedApps(config: Config): string[] {
  return [...new Set([...BUILT_IN_DENIED, ...AGENT_OWN_APPS, ...NOT_REQUESTABLE, ...(config.computerUse?.deniedApps ?? [])].map((app) => app.toLowerCase()))];
}

export function stopFile(stateDir: string): string { return join(stateDir, 'desktop-stop.json'); }

export function readStop(stateDir: string): StopState {
  const file = stopFile(stateDir);
  if (!existsSync(file)) return { stopped: false };
  try { return { ...(JSON.parse(readFileSync(file, 'utf8')) as Omit<StopState, 'stopped'>), stopped: true }; } catch { return { stopped: true }; }
}

/** Throws while the emergency stop is on. */
export function assertNotStopped(stateDir: string): void {
  const state = readStop(stateDir);
  if (state.stopped) throw new Error(`Desktop control is stopped by the emergency stop${state.at ? ` (since ${state.at}${state.by ? `, by ${state.by}` : ''})` : ''}. Only the owner can resume it on the PC.`);
}

export interface EmergencyStopState {
  stopped: boolean;
  halted: boolean;
  desktopStopped: boolean;
  desktop: StopState;
}

/** Combined view of both emergency stop switches: the daemon halt switch and the desktop emergency stop file. */
export function isEmergencyStopped(stateDir?: string, isHalted?: () => boolean): EmergencyStopState {
  const desktop: StopState = stateDir ? readStop(stateDir) : { stopped: false };
  const halted = isHalted?.() === true;
  const desktopStopped = desktop.stopped;
  return { stopped: halted || desktopStopped, halted, desktopStopped, desktop };
}

/** Throws while either the daemon halt switch or the desktop emergency stop is active. */
export function assertNotEmergencyStopped(stateDir?: string, isHalted?: () => boolean): void {
  const state = isEmergencyStopped(stateDir, isHalted);
  if (!state.stopped) return;
  const detail = state.desktopStopped && state.desktop.at
    ? ` (since ${state.desktop.at}${state.desktop.by ? `, by ${state.desktop.by}` : ''})`
    : '';
  const switches: string[] = [];
  if (state.desktopStopped) switches.push(`desktop emergency stop${detail}`);
  if (state.halted) switches.push('halt');
  throw new Error(`Execution is stopped by the emergency stop (${switches.join(' and ')}). Only the owner can resume it on the PC.`);
}

export function setStop(stateDir: string, by: string, reason = ''): StopState {
  mkdirSync(stateDir, { recursive: true });
  const state = { at: new Date().toISOString(), by, reason: reason.slice(0, 200) };
  writeFileSync(stopFile(stateDir), JSON.stringify(state));
  return { stopped: true, ...state };
}

export function clearStop(stateDir: string): void { rmSync(stopFile(stateDir), { force: true }); }

/** The owner's stop and resume are audited like every other desktop operation. */
export function recordStopAudit(db: DatabaseSync, what: 'stop' | 'resume', reason: string): void {
  recordAudit(db, 'local', `desktop:${what}`, `owner on the PC (CLI)${reason ? `: ${reason}` : ''}`);
}

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function ensureApprovalTable(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS desktop_approvals (
    id TEXT PRIMARY KEY, origin TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, args_sha TEXT NOT NULL,
    status TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT, standing_reasons TEXT
  )`);
  const columns = (db.prepare('PRAGMA table_info(desktop_approvals)').all() as { name: string }[]).map((column) => column.name);
  if (!columns.includes('standing_reasons')) db.exec('ALTER TABLE desktop_approvals ADD COLUMN standing_reasons TEXT');
}

const toApproval = (row: Record<string, unknown>): Approval => {
  const status = String(row.status) as Approval['status'];
  const expired = status !== 'used' && status !== 'denied' && Date.now() - Date.parse(String(row.created_at)) > APPROVAL_TTL_MS;
  return { id: String(row.id), origin: String(row.origin), action: String(row.action), detail: String(row.detail), status: expired ? 'expired' : status,
    createdAt: String(row.created_at), ...(row.decided_at ? { decidedAt: String(row.decided_at) } : {}) };
};

export function listApprovals(db: DatabaseSync, onlyPending = false): Approval[] {
  ensureApprovalTable(db);
  // Filter before limiting: recent decided requests must never hide older live approvals.
  const rows = (onlyPending
    ? db.prepare("SELECT * FROM desktop_approvals WHERE status = 'pending' AND created_at >= ? ORDER BY created_at ASC, id ASC LIMIT 50").all(new Date(Date.now() - APPROVAL_TTL_MS).toISOString())
    : db.prepare('SELECT * FROM desktop_approvals ORDER BY created_at DESC LIMIT 50').all()) as Record<string, unknown>[];
  return rows.map(toApproval).filter((item) => !onlyPending || item.status === 'pending');
}

/** The owner's decision, from the PC only (CLI or companion). */
export function decideApproval(db: DatabaseSync, id: string, approve: boolean): Approval {
  ensureApprovalTable(db);
  const row = db.prepare('SELECT * FROM desktop_approvals WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) throw new Error('No such approval request');
  const current = toApproval(row);
  if (current.status !== 'pending') throw new Error(`The request is already ${current.status}`);
  const now = Date.now();
  const changed = db.prepare("UPDATE desktop_approvals SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending' AND created_at >= ?").run(approve ? 'approved' : 'denied', new Date(now).toISOString(), id, new Date(now - APPROVAL_TTL_MS).toISOString());
  if (Number(changed.changes) !== 1) throw new Error('The request was already decided or expired');
  // Persist standing approval rules immediately on owner approval so they survive restarts and take effect even if the caller moved on.
  if (approve && typeof row.standing_reasons === 'string' && row.standing_reasons.length > 0) {
    try {
      const parsed = JSON.parse(row.standing_reasons) as unknown;
      if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((item): item is string => typeof item === 'string' && item.length > 0)) {
        recordGrants(db, current.origin, parsed, id);
      }
    } catch { /* ignore malformed metadata */ }
  }
  recordAudit(db, 'local', 'desktop:approval', `${approve ? 'approved' : 'denied'} by the owner on the PC: ${id} (${current.action} ${current.detail})`);
  return toApproval(db.prepare('SELECT * FROM desktop_approvals WHERE id = ?').get(id) as Record<string, unknown>);
}

/**
 * The owner's approval for one exact operation. Without an id it reuses an unexpired approved request (consuming it once) or an
 * unexpired pending request (preventing duplicate popups) for the same origin, action and arguments; otherwise it records a new pending
 * request and throws ApprovalRequired. With an id it uses that approved request once and returns its id.
 */
export function takeApproval(db: DatabaseSync, origin: string, action: string, detail: string, args: unknown, approvalId?: string, detailChars = 200, standingReasons?: readonly string[]): string {
  ensureApprovalTable(db);
  const argsSha = hash({ action, args });
  const cutoff = new Date(Date.now() - APPROVAL_TTL_MS).toISOString();
  if (approvalId) {
    const row = db.prepare('SELECT * FROM desktop_approvals WHERE id = ?').get(approvalId) as Record<string, unknown> | undefined;
    if (!row) throw new Error('No such approval request');
    const approval = toApproval(row);
    if (row.origin !== origin || row.action !== action || row.args_sha !== argsSha) throw new Error('The approval was given for a different operation; ask again');
    if (approval.status === 'pending') throw new ApprovalRequired(approval, true);
    if (approval.status === 'used') throw new Error('The approval was already used; ask again');
    if (approval.status !== 'approved') throw new Error(`The approval request is ${approval.status}`);
    // Single use: the row moves to used inside the same statement that checks it is still approved.
    const taken = db.prepare("UPDATE desktop_approvals SET status = 'used' WHERE id = ? AND status = 'approved'").run(approvalId);
    if (Number(taken.changes) !== 1) throw new Error('The approval was already used');
    return approvalId;
  }
  // Consume an unexpired approved request for the exact same operation if the caller retried without passing approvalId.
  const existingApproved = db.prepare("SELECT * FROM desktop_approvals WHERE origin = ? AND action = ? AND args_sha = ? AND status = 'approved' AND created_at >= ? ORDER BY created_at DESC LIMIT 1")
    .get(origin, action, argsSha, cutoff) as Record<string, unknown> | undefined;
  if (existingApproved) {
    const existingId = String(existingApproved.id);
    const taken = db.prepare("UPDATE desktop_approvals SET status = 'used' WHERE id = ? AND status = 'approved'").run(existingId);
    if (Number(taken.changes) === 1) return existingId;
  }
  // Reuse an unexpired pending request for the exact same operation so retries never spawn duplicate approval popups.
  const existingPending = db.prepare("SELECT * FROM desktop_approvals WHERE origin = ? AND action = ? AND args_sha = ? AND status = 'pending' AND created_at >= ? ORDER BY created_at DESC LIMIT 1")
    .get(origin, action, argsSha, cutoff) as Record<string, unknown> | undefined;
  if (existingPending) {
    throw new ApprovalRequired(toApproval(existingPending), true);
  }
  const approval: Approval = { id: randomUUID(), origin, action, detail: detail.slice(0, detailChars), status: 'pending', createdAt: new Date().toISOString() };
  const serializedStanding = standingReasons && standingReasons.length > 0 ? JSON.stringify(standingReasons) : null;
  db.prepare('INSERT INTO desktop_approvals (id, origin, action, detail, args_sha, status, created_at, standing_reasons) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(approval.id, origin, action, approval.detail, argsSha, 'pending', approval.createdAt, serializedStanding);
  throw new ApprovalRequired(approval, false);
}

/** The tier an origin has on an application; undefined means not at all. */
export function tierFor(config: Config, origin: JobOrigin, app: string): DesktopTier | undefined {
  const settings = config.computerUse;
  const name = app.toLowerCase();
  const permitted = settings?.allowedApps.some((item) => item.toLowerCase() === name) ?? false;
  if (!settings?.enabled || !permitted || deniedApps(config).includes(name)) return undefined;
  const localApps = settings.apps ? Object.fromEntries(Object.entries(settings.apps).map(([key, value]) => [key.toLowerCase(), value])) : undefined;
  const local: DesktopTier = localApps?.[name] ?? (settings.manage ? 'manage' : 'interact');
  if (origin === 'local') return local;
  if (!config.remote?.interactive.computer) return undefined;
  // A remote client gets only what remote.interactive.desktop grants per application (observe when it names none), never above the PC's tier.
  const remoteApps = config.remote.interactive.desktop
    ? Object.fromEntries(Object.entries(config.remote.interactive.desktop).map(([key, value]) => [key.toLowerCase(), value]))
    : undefined;
  const granted = remoteApps?.[name] ?? 'observe';
  return rank(granted) < rank(local) ? granted : local;
}

/** The permitted applications an origin may use at the given tier or above. */
export function appsAt(config: Config, origin: JobOrigin, tier: DesktopTier): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of config.computerUse?.allowedApps ?? []) {
    const app = raw.toLowerCase();
    if (seen.has(app)) continue;
    seen.add(app);
    const has = tierFor(config, origin, app);
    if (has !== undefined && rank(has) >= rank(tier)) out.push(app);
  }
  return out;
}

/** The tier a computer-use step needs: reading needs observe, close_window needs manage, anything else needs interact. */
export function tierOfStep(action: string): DesktopTier {
  if (['list_windows', 'tree', 'read_text', 'screenshot'].includes(action)) return 'observe';
  if (action === 'close_window') return 'manage';
  return 'interact';
}

export class DesktopGuard {
  constructor(private config: Config, private readonly db: DatabaseSync, private readonly isHalted?: () => boolean) { ensureApprovalTable(db); }

  updateConfig(next: Config): void { this.config = next; }

  get stateDir(): string { return this.config.stateDir; }
  stop(): StopState { return readStop(this.config.stateDir); }
  assertRunning(): void { assertNotEmergencyStopped(this.config.stateDir, this.isHalted); }

  tierFor(origin: JobOrigin, app: string): DesktopTier | undefined { return tierFor(this.config, origin, app); }
  appsAt(origin: JobOrigin, tier: DesktopTier): string[] { return appsAt(this.config, origin, tier); }

  /** Remote calls to the configured operations need the owner's approval; a matching approved request is used once. */
  requireApproval(origin: JobOrigin, action: ApprovalAction, detail: string, args: unknown, approvalId?: string): string | undefined {
    if (origin === 'local') return undefined;
    const needed = this.config.computerUse?.approve ?? DEFAULT_APPROVE;
    if (!needed.includes(action)) return undefined;
    return takeApproval(this.db, origin, action, detail, args, approvalId);
  }
}

/** One request as its own connection may see it; undefined when it does not exist or belongs to another origin. */
export function approvalFor(db: DatabaseSync, origin: string, id: string): Approval | undefined {
  ensureApprovalTable(db);
  const row = db.prepare('SELECT * FROM desktop_approvals WHERE id = ? AND origin = ?').get(id, origin) as Record<string, unknown> | undefined;
  return row ? toApproval(row) : undefined;
}

/**
 * Waits for the owner to decide a pending request, at most waitSeconds (never more than 18: the relay gives a call 25 seconds), and
 * returns the request as it stands then. The decision is written by another process (the CLI behind the monitor), so the table is polled.
 */
export async function awaitDecision(db: DatabaseSync, origin: string, id: string, waitSeconds: number): Promise<Approval | undefined> {
  const until = Date.now() + Math.min(Math.max(waitSeconds, 0), 18) * 1_000;
  for (;;) {
    const approval = approvalFor(db, origin, id);
    if (!approval || approval.status !== 'pending' || Date.now() >= until) return approval;
    await new Promise((done) => setTimeout(done, Math.min(400, Math.max(until - Date.now(), 1))));
  }
}

/** What a client does next with a request in each state. The owner's continuity rule: an approval never ends the task. */
const APPROVAL_NEXT: Record<Approval['status'], string> = {
  pending: 'Not a failure and not the end of the task. Record this step as PENDING_APPROVAL and go on now with every part of the request that does not depend on it. '
    + 'Only the owner approves, by a click in the approval window on the PC; nothing approves by itself. A request the owner leaves undecided is denied (after 30 seconds if the owner turned that countdown on) or expires. '
    + 'Then call approval_wait with this approvalId (it waits up to 18 seconds; repeat it up to 6 times). When it answers approved, call the same tool again with exactly the same arguments and this approvalId. '
    + 'If it is still pending after that, finish with a report that lists this step as PENDING_APPROVAL with what it does and this approvalId. Never end your answer only because an approval is waiting.',
  approved: 'Approved by the owner. Call the same tool again now with exactly the same arguments and this approvalId; it runs once.',
  denied: 'The owner denied it. Record this step as BLOCKED (denied by the owner), do not ask for it again, and continue with the rest of the task.',
  used: 'This approval was already used. If the step still has to run, call the tool again without an approvalId to ask anew.',
  expired: 'The request expired before the owner decided. If the step is still needed, call the tool again without an approvalId to ask anew; otherwise record it as PENDING_APPROVAL (expired) and continue.',
};

/** A waiting or decided request as a tool result that is not an error: the state, and what the client does next. */
export function pendingApproval(approval: Approval): Record<string, unknown> {
  const minutesLeft = Math.max(0, Math.round((Date.parse(approval.createdAt) + APPROVAL_TTL_MS - Date.now()) / 60_000));
  return {
    status: approval.status === 'pending' ? 'pending_approval' : `approval_${approval.status}`, approvalId: approval.id, approvalStatus: approval.status,
    action: approval.action, detail: approval.detail.slice(0, 300), ...(approval.status === 'pending' ? { expiresInMinutes: minutesLeft } : {}),
    next: APPROVAL_NEXT[approval.status],
  };
}

/** The answer a tool gives for an operation that is waiting for the owner. */
export function approvalAnswer(approval: Approval): { content: { type: 'text'; text: string }[]; isError: true } {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({
    error: 'approval_required', approvalId: approval.id, action: approval.action, detail: approval.detail, status: approval.status,
    expiresInMinutes: Math.round(APPROVAL_TTL_MS / 60_000),
    howTo: 'Not the end of the task: the owner approves it on the PC (the live monitor shows it). Record this step as PENDING_APPROVAL and continue with every part that does not depend on it. '
      + 'Then call approval_wait with this approvalId (up to 6 times); when it answers approved, call the same tool again with the same arguments and this approvalId; it runs once. '
      + 'If it is still pending at the end, list it as PENDING_APPROVAL with this approvalId in your report.',
  }) }] };
}
