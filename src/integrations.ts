import type { McpServer } from '@modelcontextprotocol/server';
import type { DatabaseSync } from 'node:sqlite';
import * as z from 'zod/v4';
import type { Config, DesktopTier, McpServerConfig } from './types.js';
import type { SystemProbe, SystemSnapshot } from './app-probe.js';
import { windowsProbe } from './app-probe.js';
import { HubHealth, type HubHealthReport, type HubProbeTarget, type HubServerHealth } from './hub-health.js';
import { deniedApps, readStop, tierFor } from './desktop-guard.js';
import { failure, response } from './mcp-workbench.js';

/**
 * The integration registry (Universal Desktop Control, phase 5). For each application it records the ways NAS Agent Pro could operate
 * it, in the required order: a native API, then an MCP server, then Windows UI Automation, then visual computer use (pictures and
 * input). For every route it says whether it can be used on this PC now and whether it has been TESTED, with the evidence (date and
 * what was checked). Nothing is claimed as supported without a recorded test: a route without evidence is NOT VERIFIED.
 *
 * Detection is read-only: installed (App Paths, uninstall registry keys, packaged apps, known install folders), running (process
 * list), related hub MCP servers (by name and command line), and the application's place in `computerUse.allowedApps` with its tier.
 * Test evidence recorded by the owner is kept in the workbench database (`integration_evidence`) so a later phase can mark a route
 * verified; the evidence from the live runs of phases 1 to 3 on Notepad is built in.
 */

export const ROUTES = ['native', 'mcp', 'uia', 'visual'] as const;
export type Route = typeof ROUTES[number];
export type RouteStatus = 'VERIFIED' | 'PARTLY VERIFIED' | 'FAILED' | 'NOT VERIFIED';

export interface Evidence {
  app: string;
  route: Route;
  /** The part of the route that was exercised, for example tree, read_text, capture, keys. */
  capability: string;
  result: 'passed' | 'failed';
  /** What was checked, in a sentence. */
  checked: string;
  /** Day or time of the test (ISO 8601). */
  at: string;
  /** Where the record comes from: a script and its result, a document section. */
  source: string;
  recordedBy: string;
}

export interface AppDefinition {
  id: string;
  name: string;
  /** Process image names (lower case) that identify the application. */
  exes: string[];
  /** Matches process names the exact list cannot (Cubase14.exe, Cubase13.exe...). */
  processPattern?: RegExp;
  /** A process whose path matches this is another program with the same image name (the Claude Code CLI is also claude.exe). */
  excludePath?: RegExp;
  uninstall?: RegExp;
  appx?: RegExp;
  /** Known install locations; %VAR% is an environment variable, * matches inside one folder name. */
  folders: string[];
  /** Paths from the configuration that point at the program. */
  configPaths?: (config: Config) => string[];
  /** Hub servers that relate to the application, matched against the server name and its command line or URL. */
  hub: RegExp;
  routes: Record<Route, string>;
  notes?: string[];
}

const FIGMA = /figwright|figma|figjam/i;

/** The owner's target applications (all untested) and the test application Notepad. */
export const APPS: AppDefinition[] = [
  { id: 'figma', name: 'Figma', exes: ['figma.exe'], uninstall: /^Figma\b/i, appx: /figma/i,
    folders: ['%LOCALAPPDATA%\\Figma\\Figma.exe', '%LOCALAPPDATA%\\Figma\\app-*\\Figma.exe'], hub: FIGMA,
    routes: {
      native: 'Figma REST API (personal access token) and the Plugin API (code running inside Figma). NAS Agent Pro has no adapter for either.',
      mcp: 'An MCP server for Figma hosted in the hub, such as Figwright (talks to its plugin open in Figma) or Figma\'s own MCP server.',
      uia: 'Windows UI Automation on the Figma desktop window (an Electron app; how much of the canvas is exposed is untested).',
      visual: 'Window pictures and input through the desktop tools, when figma.exe is a permitted application.',
    } },
  { id: 'photoshop', name: 'Adobe Photoshop', exes: ['photoshop.exe'], uninstall: /Adobe Photoshop/i,
    folders: ['%ProgramFiles%\\Adobe\\Adobe Photoshop*\\Photoshop.exe'], hub: /photoshop|adobe/i,
    routes: {
      native: 'Photoshop scripting (UXP and ExtendScript) and COM automation (Photoshop.Application). NAS Agent Pro has no adapter.',
      mcp: 'An MCP server for Photoshop hosted in the hub.',
      uia: 'Windows UI Automation on the Photoshop window (untested).',
      visual: 'Window pictures and input through the desktop tools, when photoshop.exe is a permitted application.',
    } },
  { id: 'illustrator', name: 'Adobe Illustrator', exes: ['illustrator.exe'], uninstall: /Adobe Illustrator/i,
    folders: ['%ProgramFiles%\\Adobe\\Adobe Illustrator*\\Support Files\\Contents\\Windows\\Illustrator.exe'], hub: /illustrator|adobe/i,
    routes: {
      native: 'Illustrator scripting (ExtendScript) and COM automation (Illustrator.Application). NAS Agent Pro has no adapter.',
      mcp: 'An MCP server for Illustrator hosted in the hub.',
      uia: 'Windows UI Automation on the Illustrator window (untested).',
      visual: 'Window pictures and input through the desktop tools, when illustrator.exe is a permitted application.',
    } },
  { id: 'premiere', name: 'Adobe Premiere Pro', exes: ['adobe premiere pro.exe'], uninstall: /Adobe Premiere Pro/i,
    folders: ['%ProgramFiles%\\Adobe\\Adobe Premiere Pro*\\Adobe Premiere Pro.exe'], hub: /premiere|adobe/i,
    routes: {
      native: 'Premiere Pro scripting (UXP and ExtendScript). NAS Agent Pro has no adapter.',
      mcp: 'An MCP server for Premiere Pro hosted in the hub.',
      uia: 'Windows UI Automation on the Premiere Pro window (untested).',
      visual: 'Window pictures and input through the desktop tools, when "adobe premiere pro.exe" is a permitted application.',
    } },
  { id: 'after-effects', name: 'Adobe After Effects', exes: ['afterfx.exe'], uninstall: /Adobe After Effects/i,
    folders: ['%ProgramFiles%\\Adobe\\Adobe After Effects*\\Support Files\\AfterFX.exe'], hub: /after[-_ ]?effects|afterfx|adobe/i,
    routes: {
      native: 'After Effects scripting (ExtendScript) and the aerender command-line renderer. NAS Agent Pro has no adapter.',
      mcp: 'An MCP server for After Effects hosted in the hub.',
      uia: 'Windows UI Automation on the After Effects window (untested).',
      visual: 'Window pictures and input through the desktop tools, when afterfx.exe is a permitted application.',
    } },
  { id: 'davinci-resolve', name: 'DaVinci Resolve', exes: ['resolve.exe'], uninstall: /DaVinci Resolve/i,
    folders: ['%ProgramFiles%\\Blackmagic Design\\DaVinci Resolve\\Resolve.exe'], hub: /resolve|davinci/i,
    routes: {
      native: 'The Resolve scripting API (Python and Lua); what it allows depends on the edition and the external scripting preference. NAS Agent Pro has no adapter.',
      mcp: 'An MCP server for DaVinci Resolve hosted in the hub.',
      uia: 'Windows UI Automation on the Resolve window (untested).',
      visual: 'Window pictures and input through the desktop tools, when resolve.exe is a permitted application.',
    } },
  { id: 'cubase', name: 'Cubase Pro', exes: ['cubase.exe'], processPattern: /^cubase\d*\.exe$/i, uninstall: /Cubase/i,
    folders: ['%ProgramFiles%\\Steinberg\\Cubase*\\Cubase*.exe'], hub: /cubase|steinberg/i,
    routes: {
      native: 'The MIDI Remote API (JavaScript control-surface scripts); there is no general document API. NAS Agent Pro has no adapter.',
      mcp: 'An MCP server for Cubase hosted in the hub.',
      uia: 'Windows UI Automation on the Cubase window (untested).',
      visual: 'Window pictures and input through the desktop tools, when the Cubase executable is a permitted application.',
    } },
  { id: 'vscode', name: 'Visual Studio Code', exes: ['code.exe'], uninstall: /Microsoft Visual Studio Code/i,
    folders: ['%LOCALAPPDATA%\\Programs\\Microsoft VS Code\\Code.exe', '%ProgramFiles%\\Microsoft VS Code\\Code.exe'], hub: /vs-?code|visual[-_ ]?studio[-_ ]?code/i,
    routes: {
      native: 'The code command line and the extension API. NAS Agent Pro has no adapter (its session, file and Git tools work on the files, not on the editor).',
      mcp: 'An MCP server for VS Code hosted in the hub.',
      uia: 'Windows UI Automation on the VS Code window (an Electron app; untested).',
      visual: 'Window pictures and input through the desktop tools, when code.exe is a permitted application.',
    } },
  { id: 'claude-desktop', name: 'Claude Desktop', exes: ['claude.exe'], excludePath: /claude-code|[\\/]npm[\\/]|node_modules/i, uninstall: /^Claude$/i, appx: /^(?:Anthropic|Claude)/i,
    folders: ['%LOCALAPPDATA%\\AnthropicClaude\\claude.exe', '%LOCALAPPDATA%\\AnthropicClaude\\app-*\\claude.exe'], hub: /claude[-_ ]?desktop/i,
    routes: {
      native: 'No public automation API for the desktop app. NAS Agent Pro has none.',
      mcp: 'None that drives the app: Claude Desktop is itself an MCP client.',
      uia: 'Windows UI Automation on the Claude window (an Electron app; untested).',
      visual: 'Window pictures and input through the desktop tools, when claude.exe is a permitted application.',
    },
    notes: ['The Claude Code CLI also runs as claude.exe; processes under its install folder are not counted as Claude Desktop.'] },
  { id: 'codex', name: 'Codex', exes: ['codex.exe'], uninstall: /\bCodex\b/i, appx: /codex/i,
    folders: ['%LOCALAPPDATA%\\Programs\\OpenAI\\Codex\\bin\\codex.exe'], hub: /codex/i,
    configPaths: (config) => (config.agentExecutables?.codex ? [config.agentExecutables.codex] : []),
    routes: {
      native: 'The Codex command line (codex exec). NAS Agent Pro already runs it as the read-only codex engine of agent_task, which is work on a folder, not control of the app.',
      mcp: 'Codex as an MCP server (codex mcp-server) hosted in the hub.',
      uia: 'Windows UI Automation on a Codex window (untested).',
      visual: 'Window pictures and input through the desktop tools, when codex.exe is a permitted application.',
    },
    notes: ['codex.exe can be the command line or the desktop app; the install evidence names which path was found.'] },
  { id: 'notepad', name: 'Notepad (test application)', exes: ['notepad.exe'], appx: /^Microsoft\.WindowsNotepad$/i,
    folders: ['%SystemRoot%\\System32\\notepad.exe', '%SystemRoot%\\notepad.exe'], hub: /notepad/i,
    routes: {
      native: 'None: Notepad has no automation API.',
      mcp: 'None known.',
      uia: 'Windows UI Automation through computer_tree and computer_act (tree, read_text, set_value, invoke).',
      visual: 'Window pictures, input and window management through the desktop tools and the desktop host.',
    } },
];

const DOCS = 'docs/DESKTOP-CONTROL.md';
const BUILT_IN = 'live runs of phases 1-3';

/** Evidence from the live runs recorded in docs/DESKTOP-CONTROL.md sections 7 to 9. Only Notepad has been tested. */
export const BUILT_IN_EVIDENCE: Evidence[] = [
  { app: 'notepad', route: 'uia', capability: 'tree', result: 'passed', at: '2026-11-25', recordedBy: BUILT_IN,
    checked: 'computer_tree listed the editor control of a fresh Notepad window', source: `scripts/verify-interactive-local.mjs (7/8), ${DOCS} sections 7 and 9` },
  { app: 'notepad', route: 'uia', capability: 'read_text', result: 'passed', at: '2026-11-25', recordedBy: BUILT_IN,
    checked: 'computer_act read_text returned the text typed into the window', source: `scripts/verify-interactive-local.mjs (7/8), ${DOCS} sections 7 and 9` },
  { app: 'notepad', route: 'visual', capability: 'capture', result: 'passed', at: '2026-11-25', recordedBy: BUILT_IN,
    checked: 'a fitted picture of the Notepad window came back through the MCP tools', source: `scripts/verify-windows.mjs (16/16), ${DOCS} section 8` },
  { app: 'notepad', route: 'visual', capability: 'window', result: 'passed', at: '2026-11-25', recordedBy: BUILT_IN,
    checked: 'launch, exact placement read-back, maximise and restore, minimise and focus, every display, polite close', source: `scripts/verify-windows.mjs (16/16), ${DOCS} section 8` },
  { app: 'notepad', route: 'visual', capability: 'type_text', result: 'passed', at: '2026-11-25', recordedBy: BUILT_IN,
    checked: 'computer_act type_text put the test text into the window (read back through UI Automation)', source: `scripts/verify-interactive-local.mjs (7/8), ${DOCS} section 9` },
  { app: 'notepad', route: 'visual', capability: 'keys', result: 'failed', at: '2026-11-25', recordedBy: BUILT_IN,
    checked: 'press_key ^a typed a literal "a" instead of selecting all (SendKeys); verify-local keyboard read-back also failed', source: `scripts/verify-interactive-local.mjs (7/8), scripts/verify-local.mjs, ${DOCS} sections 7 and 9` },
];

// ---- evidence store ------------------------------------------------------------------------------------------------

export function ensureIntegrationTables(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS integration_evidence (
    id INTEGER PRIMARY KEY AUTOINCREMENT, app TEXT NOT NULL, route TEXT NOT NULL, capability TEXT NOT NULL, result TEXT NOT NULL,
    checked TEXT NOT NULL, at TEXT NOT NULL, source TEXT NOT NULL, recorded_by TEXT NOT NULL, recorded_at TEXT NOT NULL
  )`);
}

/**
 * Records the result of a real test of one route. For the owner and later phases (a CLI or a verification script), never for an MCP
 * client: an AI saying that something works is not a test.
 */
export function recordEvidence(db: DatabaseSync, evidence: Evidence): Evidence {
  ensureIntegrationTables(db);
  if (!APPS.some((app) => app.id === evidence.app)) throw new Error(`Unknown application: ${evidence.app}`);
  if (!ROUTES.includes(evidence.route)) throw new Error(`Unknown route: ${evidence.route}`);
  if (evidence.result !== 'passed' && evidence.result !== 'failed') throw new Error('result must be passed or failed');
  if (!/^[a-z0-9_-]{1,40}$/.test(evidence.capability)) throw new Error('capability must be a short lower-case name');
  if (Number.isNaN(Date.parse(evidence.at))) throw new Error('at must be a date');
  for (const key of ['checked', 'source', 'recordedBy'] as const) {
    if (!evidence[key].trim() || evidence[key].length > 500) throw new Error(`${key} must be 1 to 500 characters`);
  }
  db.prepare('INSERT INTO integration_evidence (app, route, capability, result, checked, at, source, recorded_by, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(evidence.app, evidence.route, evidence.capability, evidence.result, evidence.checked.trim(), evidence.at, evidence.source.trim(), evidence.recordedBy.trim(), new Date().toISOString());
  return evidence;
}

export function storedEvidence(db: DatabaseSync, app?: string): Evidence[] {
  ensureIntegrationTables(db);
  const rows = (app ? db.prepare('SELECT * FROM integration_evidence WHERE app = ? ORDER BY id').all(app) : db.prepare('SELECT * FROM integration_evidence ORDER BY id').all()) as Record<string, unknown>[];
  return rows.map((row) => ({ app: String(row.app), route: row.route as Route, capability: String(row.capability), result: row.result as Evidence['result'],
    checked: String(row.checked), at: String(row.at), source: String(row.source), recordedBy: String(row.recorded_by) }));
}

/**
 * The status of a route from its evidence: the latest result per capability counts. All passed is VERIFIED, all failed is FAILED, a
 * mix is PARTLY VERIFIED (with the lists), none is NOT VERIFIED.
 */
export function routeStatus(evidence: Evidence[]): { status: RouteStatus; passed: string[]; failed: string[] } {
  const latest = new Map<string, Evidence>();
  // Stable order: built-in first, then stored in insertion order; a later record with the same or a later date replaces an earlier one.
  for (const item of evidence) {
    const seen = latest.get(item.capability);
    if (!seen || Date.parse(item.at) >= Date.parse(seen.at)) latest.set(item.capability, item);
  }
  const passed = [...latest.values()].filter((item) => item.result === 'passed').map((item) => item.capability);
  const failed = [...latest.values()].filter((item) => item.result === 'failed').map((item) => item.capability);
  const status: RouteStatus = latest.size === 0 ? 'NOT VERIFIED' : failed.length === 0 ? 'VERIFIED' : passed.length === 0 ? 'FAILED' : 'PARTLY VERIFIED';
  return { status, passed, failed };
}

// ---- detection -----------------------------------------------------------------------------------------------------

export interface InstallEvidence { source: 'app-paths' | 'uninstall' | 'appx' | 'folder' | 'config'; detail: string; path?: string; version?: string }

/** Expands %VAR% and * (inside one folder or file name) into the existing files. */
export function resolveFolderPattern(pattern: string, probe: SystemProbe): string[] {
  let missing = false;
  const expanded = pattern.replace(/%([^%]+)%/g, (_, name: string) => {
    const value = probe.env(name) ?? (name === 'SystemRoot' ? probe.env('SYSTEMROOT') : undefined);
    if (!value) missing = true;
    return value ?? '';
  });
  if (missing) return [];
  const parts = expanded.split(/[\\/]+/);
  let current = [parts[0]!];
  for (const part of parts.slice(1)) {
    if (!part.includes('*')) { current = current.map((base) => `${base}\\${part}`); continue; }
    const matcher = new RegExp(`^${part.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');
    current = current.flatMap((base) => probe.list(base.endsWith(':') ? `${base}\\` : base).filter((name) => matcher.test(name)).map((name) => `${base}\\${name}`));
  }
  return current.filter((path) => probe.isFile(path));
}

const serverText = (server: McpServerConfig): string => [server.name, ...(server.transport === 'stdio' ? [server.command, ...server.args] : [server.url])].join(' ');

/** Hub servers whose name, command line or URL names the application. */
export function relatedServers(app: AppDefinition, servers: McpServerConfig[]): string[] {
  return servers.filter((server) => app.hub.test(serverText(server))).map((server) => server.name);
}

export interface AppReport {
  id: string;
  name: string;
  installed: boolean | 'unknown';
  installEvidence: InstallEvidence[];
  running: boolean | 'unknown';
  /** Running processes of the application, one entry per executable path with how many processes run from it. */
  processes: { name: string; path?: string; count: number }[];
  computerUse: { permitted: boolean; denied: boolean; localTier: DesktopTier | null; remoteTier: DesktopTier | null; processNames: string[] };
  hubServers: { name: string; health?: Pick<HubServerHealth, 'reachable' | 'toolCount' | 'latencyMs' | 'lastError' | 'checkedAt'> }[];
  routes: {
    route: Route; order: number; mechanism: string; available: boolean; availability: string;
    status: RouteStatus; passed: string[]; failed: string[]; evidence: Evidence[];
  }[];
  recommended: { route: Route; status: RouteStatus; label: string } | null;
  recommendation: string;
  notes: string[];
}

/** Electron applications run many processes from one executable; group them by path. */
function groupProcesses(processes: { name: string; path?: string }[]): AppReport['processes'] {
  const groups = new Map<string, AppReport['processes'][number]>();
  for (const proc of processes) {
    const key = (proc.path ?? proc.name).toLowerCase();
    const seen = groups.get(key);
    if (seen) seen.count += 1; else groups.set(key, { name: proc.name, ...(proc.path ? { path: proc.path } : {}), count: 1 });
  }
  return [...groups.values()].slice(0, 10);
}

const rankTier = (tier: DesktopTier | null | undefined): number => (tier ? ['observe', 'interact', 'manage'].indexOf(tier) : -1);

/** Builds the report for one application from a snapshot; pure, so tests drive it with fake probes. */
export function assessApp(app: AppDefinition, input: { config: Config; snapshot: SystemSnapshot; probe: SystemProbe; evidence: Evidence[]; health?: HubHealthReport }): AppReport {
  const { config, snapshot, probe } = input;
  const unknown = Boolean(snapshot.error);
  const installEvidence: InstallEvidence[] = [];
  const add = (item: InstallEvidence): void => { if (!installEvidence.some((seen) => seen.source === item.source && seen.path === item.path && seen.detail === item.detail)) installEvidence.push(item); };
  for (const exe of app.exes) {
    const path = snapshot.appPaths[exe];
    if (path && probe.isFile(path)) add({ source: 'app-paths', detail: `App Paths registers ${exe}`, path });
  }
  for (const item of snapshot.uninstall) if (app.uninstall?.test(item.name)) add({ source: 'uninstall', detail: item.name, path: item.location, version: item.version });
  for (const item of snapshot.appx) if (app.appx?.test(item.name)) add({ source: 'appx', detail: item.name, path: item.location, version: item.version });
  for (const pattern of app.folders) for (const path of resolveFolderPattern(pattern, probe)) add({ source: 'folder', detail: 'known install folder', path });
  for (const path of app.configPaths?.(config) ?? []) if (probe.isFile(path)) add({ source: 'config', detail: 'path named in the configuration', path });
  const processes = snapshot.processes.filter((proc) => {
    const name = proc.name.toLowerCase();
    if (!app.exes.includes(name) && !app.processPattern?.test(name)) return false;
    return !(app.excludePath && proc.path && app.excludePath.test(proc.path));
  });
  const matchesExe = (exe: string): boolean => {
    const lower = exe.toLowerCase();
    return app.exes.includes(lower) || (app.processPattern?.test(lower) ?? false);
  };
  const configuredAllowed = (config.computerUse?.allowedApps ?? []).map((exe) => exe.toLowerCase());
  const matchingAllowed = configuredAllowed.filter(matchesExe);
  const matchingRunning = processes.map((proc) => proc.name.toLowerCase()).filter(matchesExe);
  const names = [...new Set([...app.exes, ...matchingAllowed, ...matchingRunning])];
  const allowed = config.computerUse?.enabled === true ? names.filter((exe) => configuredAllowed.includes(exe)) : [];
  const denied = names.some((exe) => deniedApps(config).includes(exe));
  const localTier = allowed.map((exe) => tierFor(config, 'local', exe)).find(Boolean) ?? null;
  const remoteTier = allowed.map((exe) => tierFor(config, 'remote', exe)).find(Boolean) ?? null;
  const servers = relatedServers(app, config.mcpServers);
  const healthOf = (name: string) => input.health?.servers.find((server) => server.name === name);
  const hubServers = servers.map((name) => {
    const health = healthOf(name);
    return { name, ...(health ? { health: { reachable: health.reachable, toolCount: health.toolCount, latencyMs: health.latencyMs, lastError: health.lastError, checkedAt: health.checkedAt } } : {}) };
  });
  const installed = installEvidence.length > 0 ? true : unknown ? 'unknown' : false;
  const notInstalled = installed === false ? ' (the application was not found on this PC)' : '';
  const availability: Record<Route, { available: boolean; why: string }> = {
    native: app.id === 'codex' && app.configPaths?.(config).some((path) => probe.isFile(path))
      ? { available: true, why: 'The configured Codex command line runs as the codex engine of agent_task (folder work, not app control).' }
      : { available: false, why: /^(?:None|No public)/.test(app.routes.native) ? 'There is no such API for this application.' : 'NAS Agent Pro has no adapter for this API yet.' },
    mcp: servers.length === 0
      ? { available: false, why: 'No hosted MCP server in the hub relates to this application.' }
      : servers.every((name) => healthOf(name)?.reachable === false)
        ? { available: false, why: `Related hub server(s) ${servers.join(', ')} did not answer the last health check.` }
        : { available: true, why: `Related hub server(s): ${servers.join(', ')}${servers.some((name) => healthOf(name)?.reachable) ? '' : ' (health not checked yet; see mcp_hub_status)'}.` },
    uia: localTier
      ? { available: true, why: `Permitted on the PC at tier ${localTier}${rankTier(localTier) < 1 ? ' (reading only; actions need interact)' : ''}${notInstalled}.` }
      : { available: false, why: denied ? 'The application is on the denied list.' : 'Not in computerUse.allowedApps (or computer use is off).' },
    visual: localTier
      ? { available: true, why: `Permitted on the PC at tier ${localTier}${rankTier(localTier) < 1 ? ' (pictures only; input needs interact)' : ''}${notInstalled}.` }
      : { available: false, why: denied ? 'The application is on the denied list.' : 'Not in computerUse.allowedApps (or computer use is off).' },
  };
  const routes = ROUTES.map((route, index) => {
    const evidence = input.evidence.filter((item) => item.app === app.id && item.route === route);
    const { status, passed, failed } = routeStatus(evidence);
    return { route, order: index + 1, mechanism: app.routes[route], available: availability[route].available, availability: availability[route].why, status, passed, failed, evidence };
  });
  const pick = (test: (route: AppReport['routes'][number]) => boolean) => routes.find((route) => route.available && test(route));
  const verified = pick((route) => route.status === 'VERIFIED');
  const partly = pick((route) => route.status === 'PARTLY VERIFIED');
  const untested = pick((route) => route.status === 'NOT VERIFIED');
  const failedOnly = pick((route) => route.status === 'FAILED');
  let recommended: AppReport['recommended'] = null;
  let recommendation: string;
  if (verified) {
    recommended = { route: verified.route, status: 'VERIFIED', label: `VERIFIED: ${verified.passed.join(', ')} passed a real test` };
    recommendation = `Use ${verified.route}: the first route in the order that is available and tested.`;
  } else if (partly) {
    recommended = { route: partly.route, status: 'PARTLY VERIFIED', label: `PARTLY VERIFIED: ${partly.passed.join(', ')} passed; ${partly.failed.join(', ')} failed` };
    recommendation = `Use ${partly.route} only for what passed (${partly.passed.join(', ')}); no available route is fully tested.`;
  } else if (untested) {
    recommended = { route: untested.route, status: 'NOT VERIFIED', label: 'NOT VERIFIED: available on this PC but never tested; treat every result as unconfirmed' };
    recommendation = `${untested.route} is the first available route, but it has never been tested on this application.`;
  } else if (failedOnly) {
    recommended = { route: failedOnly.route, status: 'FAILED', label: `FAILED: ${failedOnly.failed.join(', ')} failed its test` };
    recommendation = `The only available route failed its test (${failedOnly.failed.join(', ')}).`;
  } else {
    recommendation = 'No route is available on this PC. Each needs the owner: an adapter or MCP server in the hub, or the application added to computerUse.allowedApps.';
  }
  return {
    id: app.id, name: app.name, installed, installEvidence, running: unknown ? 'unknown' : processes.length > 0,
    processes: groupProcesses(processes),
    computerUse: { permitted: allowed.length > 0, denied, localTier, remoteTier, processNames: names },
    hubServers, routes, recommended, recommendation,
    notes: [...(app.notes ?? []), ...(snapshot.error ? [snapshot.error] : [])],
  };
}

// ---- service and tools ---------------------------------------------------------------------------------------------

export interface IntegrationsOptions {
  config: Config;
  db: DatabaseSync;
  hub?: HubProbeTarget;
  probe?: SystemProbe;
  /** How long a detection snapshot is reused. Default 60 s. */
  detectCacheMs?: number;
  health?: HubHealth;
  now?: () => number;
}

const READ = { readOnlyHint: true, openWorldHint: false } as const;

export class Integrations {
  readonly health?: HubHealth;
  private snapshot?: { at: number; value: Promise<SystemSnapshot> };
  private readonly probe: SystemProbe;
  private readonly cacheMs: number;
  private readonly now: () => number;

  constructor(private readonly options: IntegrationsOptions) {
    ensureIntegrationTables(options.db);
    this.probe = options.probe ?? windowsProbe;
    this.cacheMs = options.detectCacheMs ?? 60_000;
    this.now = options.now ?? Date.now;
    this.health = options.health ?? (options.hub ? new HubHealth(options.hub) : undefined);
  }

  private detect(refresh: boolean): Promise<SystemSnapshot> {
    if (refresh || !this.snapshot || this.now() - this.snapshot.at >= this.cacheMs) {
      const exes = [...new Set(APPS.flatMap((app) => app.exes))];
      const pending = this.probe.snapshot(exes).then(
        (snapshot) => {
          if (snapshot.error && this.snapshot?.value === pending) this.snapshot = undefined;
          return snapshot;
        },
        (error: unknown) => {
          if (this.snapshot?.value === pending) this.snapshot = undefined;
          throw error;
        },
      );
      this.snapshot = { at: this.now(), value: pending };
    }
    return this.snapshot.value;
  }

  evidence(app?: string): Evidence[] {
    return [...BUILT_IN_EVIDENCE.filter((item) => !app || item.app === app), ...storedEvidence(this.options.db, app)];
  }

  async report(options: { app?: string; refresh?: boolean } = {}): Promise<Record<string, unknown>> {
    const wanted = options.app?.toLowerCase();
    const apps = wanted ? APPS.filter((app) => app.id === wanted || app.name.toLowerCase() === wanted || app.exes.includes(wanted)) : APPS;
    if (wanted && apps.length === 0) throw new Error(`Unknown application. Known: ${APPS.map((app) => app.id).join(', ')}`);
    const started = this.now();
    const snapshot = await this.detect(options.refresh === true);
    const health = this.health?.cachedReport();
    const evidence = this.evidence();
    const stop = readStop(this.options.config.stateDir);
    return {
      order: ['native', 'mcp', 'uia', 'visual'],
      statusLabels: { VERIFIED: 'every tested part passed a real test', 'PARTLY VERIFIED': 'some tested parts passed, some failed', FAILED: 'tested and failed', 'NOT VERIFIED': 'never tested; no support is claimed' },
      notice: 'Support is claimed only where a real test is recorded. Detection is read-only and reflects this PC at checkedAt. Owner approval is needed before any target application is tested.',
      checkedAt: new Date(this.now()).toISOString(), detectionMs: this.now() - started,
      desktopStopped: stop.stopped,
      hubHealthCheckedAt: health?.checkedAt ?? null,
      apps: apps.map((app) => assessApp(app, { config: this.options.config, snapshot, probe: this.probe, evidence, health })),
    };
  }

  /** PC connections only: the report names installed programs and the hosted MCP servers, which the remote control plane must never see. */
  register(server: McpServer): void {
    const run = async <T>(action: () => Promise<T>) => { try { return response(await action()); } catch (error) { return failure(error); } };
    server.registerTool('desktop_integrations', {
      description: 'Integration registry for desktop applications (Figma, Photoshop, Illustrator, Premiere Pro, After Effects, DaVinci Resolve, Cubase, VS Code, Claude Desktop, Codex, Notepad). '
        + 'Per application: installed or not (with the evidence), running or not, related hosted MCP servers, its computer-use tier, and the routes in the required order native API > MCP > UI Automation > visual computer use, '
        + 'each with whether it is available here and whether it was TESTED (evidence with date and what was checked). recommended is the first tested available route, otherwise the first available one, clearly labelled NOT VERIFIED. Read-only.',
      inputSchema: z.object({ app: z.string().max(80).optional().describe('One application id, name or process name; all when omitted'), refresh: z.boolean().optional().describe('Detect again instead of using the last minute\'s result') }),
      annotations: READ,
    }, ({ app, refresh }) => run(() => this.report({ app, refresh })));
    const health = this.health;
    if (health) {
      server.registerTool('mcp_hub_status', {
        description: 'Health of the MCP servers this agent hosts (for example Desktop Commander and Playwright): reachable or not, tools advertised, permitted tools missing, latency of a tools/list round trip, last error and when it was checked. '
          + 'Results are reused for 30 seconds unless refresh is set. A server that was not connected is connected by the check. Read-only; calls through the hub are unchanged.',
        inputSchema: z.object({ refresh: z.boolean().optional() }), annotations: READ,
      }, ({ refresh }) => run(() => health.check(refresh === true)));
    }
  }
}
