import { spawn } from 'node:child_process';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Config } from './types.js';
import { SAFE_ENV } from './terminal.js';
import { sensitiveReason } from './path-guard.js';

/**
 * PowerShell for interactive sessions, the way a coding agent has a terminal: ordinary diagnosis and repair runs at once, a risky
 * script waits for the owner's approval on the PC, and a script that reaches for the agent's own state or approvals never runs.
 *
 * The classifier reads the script text. It is a tripwire for the ordinary case, not a sandbox: a script that hides what it does
 * (built strings, encoded commands, another interpreter) is itself sent for approval, but text matching cannot be proven complete.
 * The process is not elevated, so Windows still refuses writes to system locations, and every script is recorded in the audit table.
 */

export const SHELL_SCRIPT_CHARS = 8_000;

/** `standing`: every reason is of a kind the owner's approval may cover from then on; credentials, disks, accounts, elevation, network and hidden commands are asked every time. */
export interface ShellVerdict { decision: 'run' | 'approval' | 'refuse'; reasons: string[]; standing: boolean }

const NEVER = /\bdesktop-(?:approve|deny|resume)\b|\bremote-(?:approve|revoke|init)\b|desktop_approvals|shell_grants|desktop-(?:grants|revoke-grants)|workbench\.db|ledger\.db|desktop-stop\.json|nasagentpro-daemon|remote-device\.token|mcp-local\.token|ui-events\.token|\bdev(?:eloper)?-mode\b|\bpermissions(?:\.exe)?['"`,\s]+(?:approve|revoke|import|discard|propose|tool|root|ack-broad|reset|app|app-apply)\b|\bapps['"`,\s]+(?:allow|revoke)\b|\bpermissions(?:\.proposed)?\.json\b|\bpermissions\.history\b/i;

/** Pattern, reason, and whether one approval of that reason stands for later scripts (true) or is asked every time (false). */
const NEEDS_APPROVAL: readonly (readonly [RegExp, string, boolean])[] = [
  [/\b(?:remove-item|rm|del|erase|rd|rmdir|ri)\b[^\n;|]*(?:-rec|-r\b|\/s\b|-fo|\*)/i, 'deletes recursively, by force or by wildcard', true],
  [/\b(?:format-volume|clear-disk|initialize-disk|remove-partition|new-partition|resize-partition|set-partition|diskpart|bcdedit|bootrec|bcdboot|mountvol|chkdsk|cipher)\b/i, 'changes disks, volumes or boot settings', false],
  [/\bformat(?:\.com)?\s+[a-z]:/i, 'formats a drive', false],
  [/\breg(?:\.exe)?\s+(?:add|delete|import|restore|load|unload|copy)\b|\bregedit\b|\b(?:set|new|remove|clear|rename|copy|move)-item(?:property)?\b[^\n;|]*(?:\bhk(?:lm|cu|cr|u|cc)\b|registry::)/i, 'changes the registry', true],
  [/\b(?:stop|restart)-computer\b|\bshutdown(?:\.exe)?\b|\blogoff\b/i, 'shuts down, restarts or logs off', true],
  [/\b(?:stop|restart|set|remove|new|suspend)-service\b|\bsc(?:\.exe)?\s+(?:stop|delete|config|create|failure)\b|\bnet1?(?:\.exe)?\s+(?:stop|start)\b/i, 'changes Windows services', true],
  [/\bnet1?(?:\.exe)?\s+(?:user|localgroup|accounts|share|use)\b|\b(?:new|set|remove|enable|disable|rename)-localuser\b|\b(?:add|remove)-localgroupmember\b/i, 'changes users, groups or shares', false],
  [/\bset-executionpolicy\b|\b(?:set|add|remove)-mppreference\b|\b(?:new|remove|disable|enable|set)-netfirewall\w*|\bnetsh(?:\.exe)?\b|\b(?:disable|enable|restart|set|rename)-netadapter\w*/i, 'changes security, firewall or network settings', true],
  [/-verb\s+runas\b|\brunas(?:\.exe)?\b|\bstart-process\b[^\n;|]*-credential\b/i, 'asks for elevation or another account', false],
  [/\b(?:invoke-expression|iex)\b|\bdownload(?:string|file|data)\b|\b(?:invoke-webrequest|invoke-restmethod|iwr|irm|curl|wget|start-bitstransfer|bitsadmin|certutil)\b|\bnet\.webclient\b/i, 'uses the network or runs generated code', false],
  [/\s-e(?:nc|ncodedcommand)?\s+[a-z0-9+/=]{20,}|frombase64string|\[char\]\s*\d|-join\b/i, 'hides its commands (encoded or built strings)', false],
  // Kept apart from the line above so Developer Mode (src/developer-mode.ts) can cover this reason and never the one that hides commands.
  [/\b(?:powershell|pwsh|cmd|wscript|cscript|mshta|bash|wsl)(?:\.exe)?\b|\b(?:node|python|py)(?:\.exe)?\s+-[ecp]\b/i, 'starts another interpreter', false],
  [/\b(?:un)?register-scheduledtask\b|\bschtasks(?:\.exe)?\s+\/(?:create|delete|change)\b|\b(?:takeown|icacls|cacls)(?:\.exe)?\b|\bset-acl\b/i, 'changes scheduled tasks or permissions', true],
  [/\b(?:winget|choco|scoop|msiexec)(?:\.exe)?\b[^\n;|]*(?:\b(?:install|uninstall|upgrade)\b|\/[ix]\b)|\b(?:install|uninstall)-(?:package|module|windowsfeature)\b|\b(?:enable|disable)-windowsoptionalfeature\b|\bdism(?:\.exe)?\b/i, 'installs or removes software', true],
  [/\b(?:get-credential|cmdkey|vaultcmd|convertfrom-securestring|get-storedcredential)\b|protecteddata/i, 'reads stored credentials', false],
];

const normalise = (value: string): string => value.toLowerCase().replace(/\//g, '\\').replace(/\\+/g, '\\');

/** Owner-selected mode can only restrict existing authorization; it never widens paths, tools or protected operations. */
export function shellApprovalMode(config: Config): NonNullable<NonNullable<Config['shell']>['approvalMode']> {
  return config.shell?.approvalMode ?? 'project'; // preserve existing installations
}

/** Decides what happens to a script before anything runs. */
export function classifyScript(config: Config, script: string): ShellVerdict {
  const flat = normalise(script);
  const own = [config.stateDir, config.configPath, ...(config.protectedPaths ?? [])].filter((entry): entry is string => Boolean(entry)).map(normalise);
  if (script.includes('\0')) return { decision: 'refuse', reasons: ['invalid script'], standing: false };
  if (NEVER.test(script) || own.some((entry) => flat.includes(entry))) {
    return { decision: 'refuse', reasons: ['the agent\'s own state, configuration and approvals are not reachable from a script'], standing: false };
  }
  const reasons = new Set<string>();
  let standing = true;
  for (const [pattern, reason, mayStand] of NEEDS_APPROVAL) if (pattern.test(script)) { reasons.add(reason); standing &&= mayStand; }
  for (const token of script.split(/[\s'"`;|,(){}=<>]+/)) {
    // A variable or property such as $u.input_tokens is not a file name; one that carries a path ($env:USERPROFILE\.ssh\id_rsa) is still checked.
    if (token.includes('$') && !/[\\/]/.test(token)) continue;
    if (token.length > 1 && sensitiveReason(token.replace(/^[-$@&]+/, ''))) { reasons.add('names a credential file or a private folder'); standing = false; break; }
  }
  return reasons.size > 0 ? { decision: 'approval', reasons: [...reasons], standing } : { decision: 'run', reasons: [], standing: false };
}

/**
 * Standing approvals: once the owner has approved a script, the reasons it was held for (only those that may stand) are remembered
 * per origin, and later scripts held for no other reason run without asking again. The owner lists and withdraws them on the PC.
 */
/** expiresAt: when the owner gave the rule a time limit (ISO time); an expired rule no longer stands and the next script asks again. */
export interface ShellGrant { origin: string; reason: string; grantedAt: string; approvalId: string; expiresAt: string | null; expired: boolean }

function ensureGrantTable(db: DatabaseSync): void {
  db.exec('CREATE TABLE IF NOT EXISTS shell_grants (origin TEXT NOT NULL, reason TEXT NOT NULL, granted_at TEXT NOT NULL, approval_id TEXT NOT NULL, PRIMARY KEY (origin, reason))');
  // Rules saved before time limits existed keep standing without one (NULL).
  const columns = (db.prepare('PRAGMA table_info(shell_grants)').all() as { name: string }[]).map((column) => column.name);
  if (!columns.includes('expires_at')) db.exec('ALTER TABLE shell_grants ADD COLUMN expires_at TEXT');
}

export function hasGrants(db: DatabaseSync, origin: string, reasons: string[], now = new Date()): boolean {
  ensureGrantTable(db);
  const find = db.prepare('SELECT 1 AS found FROM shell_grants WHERE origin = ? AND reason = ? AND (expires_at IS NULL OR expires_at > ?)');
  return reasons.length > 0 && reasons.every((reason) => find.get(origin, reason, now.toISOString()) !== undefined);
}

/** Withdraws one standing approval. Returns how many rules were removed (0 when there was none). */
export function revokeGrant(db: DatabaseSync, origin: string, reason: string): number {
  ensureGrantTable(db);
  return Number(db.prepare('DELETE FROM shell_grants WHERE origin = ? AND reason = ?').run(origin, reason).changes);
}

/** Gives one standing approval a time limit counted from now, or none (`hours` null). Returns how many rules changed. */
export function setGrantExpiry(db: DatabaseSync, origin: string, reason: string, hours: number | null, now = new Date()): number {
  ensureGrantTable(db);
  if (hours !== null && (!Number.isInteger(hours) || hours < 1 || hours > 24 * 365)) throw new Error('The time limit must be a whole number of hours from 1 to 8760');
  const expiresAt = hours === null ? null : new Date(now.getTime() + hours * 3_600_000).toISOString();
  return Number(db.prepare('UPDATE shell_grants SET expires_at = ? WHERE origin = ? AND reason = ?').run(expiresAt, origin, reason).changes);
}

export function recordGrants(db: DatabaseSync, origin: string, reasons: string[], approvalId: string): void {
  ensureGrantTable(db);
  // A new approval renews a rule that has expired (or replaces one that still stands); its time limit starts empty again.
  const insert = db.prepare('INSERT OR REPLACE INTO shell_grants (origin, reason, granted_at, approval_id, expires_at) VALUES (?, ?, ?, ?, NULL)');
  for (const reason of reasons) insert.run(origin, reason, new Date().toISOString(), approvalId);
}

export function listGrants(db: DatabaseSync, now = new Date()): ShellGrant[] {
  ensureGrantTable(db);
  return (db.prepare('SELECT * FROM shell_grants ORDER BY granted_at').all() as Record<string, unknown>[])
    .map((row) => {
      const expiresAt = typeof row.expires_at === 'string' ? row.expires_at : null;
      return { origin: String(row.origin), reason: String(row.reason), grantedAt: String(row.granted_at), approvalId: String(row.approval_id),
        expiresAt, expired: expiresAt !== null && expiresAt <= now.toISOString() };
    });
}

/** Withdraws every standing approval; the next risky script of any kind waits for the owner again. */
export function revokeGrants(db: DatabaseSync): number {
  ensureGrantTable(db);
  return Number(db.prepare('DELETE FROM shell_grants').run().changes);
}

export interface ShellResult { exitCode: number | null; timedOut: boolean; output: string; durationMs: number }

const PRELUDE = "$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false);";

/** Runs one script with Windows PowerShell: no profile, no prompt, a reduced environment, the configured time limit. */
export async function runShell(config: Config, script: string, cwd: string, signal: AbortSignal, outputChars = 20_000, onOutput?: (output: string) => void): Promise<ShellResult> {
  if (process.platform !== 'win32') throw new Error('The shell is available on Windows only');
  const executable = join(process.env.SYSTEMROOT ?? process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && SAFE_ENV.includes(key.toUpperCase())) env[key] = value;
  const encoded = Buffer.from(PRELUDE + script, 'utf16le').toString('base64');
  const started = Date.now();
  const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  const collect = (chunk: string): void => { output = (output + chunk).slice(-outputChars); onOutput?.(output); };
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', collect); child.stderr.on('data', collect);
  let timedOut = false;
  const stop = (): void => { child.kill(); };
  const timer = setTimeout(() => { timedOut = true; stop(); }, config.shell?.timeoutMs ?? 120_000);
  signal.addEventListener('abort', stop, { once: true });
  try {
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) => resolve(code));
    });
    if (signal.aborted) throw new Error('Command cancelled');
    // Windows PowerShell writes progress records to a redirected stderr as CLIXML; they are noise, not output.
    const clean = output.replace(/#< CLIXML\r?\n?/g, '').replace(/<Objs Version=[\s\S]*?<\/Objs>\r?\n?/g, '');
    return { exitCode, timedOut, output: clean, durationMs: Date.now() - started };
  } finally { clearTimeout(timer); signal.removeEventListener('abort', stop); }
}
