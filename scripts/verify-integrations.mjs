#!/usr/bin/env node
// Live, read-only check of phase 5 on this PC: the integration registry and MCP hub health. Run after `npm run build`:
//   node scripts/verify-integrations.mjs [config.json]
// It reads the configuration without changing it, starts its own hub instance (never the daemon's) and reports the health of every
// configured hosted server, then a deliberately stopped test server (a NAS stdio server on a temporary configuration that is closed and
// cannot restart). It runs the registry detection for the target applications (registry, install folders, packaged apps, process list)
// and prints what it found. It drives nothing: no input, no launching or closing of applications, no window changes. Evidence is kept
// in an in-memory database, so the workbench database is not touched.
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = (path) => import(pathToFileURL(join(root, 'dist', path)).href);
const { loadConfig } = await load('src/config.js');
const { ExecutionPolicy } = await load('src/policy.js');
const { McpHub } = await load('src/mcp-hub.js');
const { HubHealth } = await load('src/hub-health.js');
const { Integrations, APPS } = await load('src/integrations.js');

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const configPath = resolve(process.argv[2] ?? join(root, 'data', 'config.json'));
const config = loadConfig(configPath);

// ---- hub health ------------------------------------------------------------------------------------------------------
console.log(`\n== MCP hub health (own hub instance, ${config.mcpServers.length} configured server(s)) ==`);
const hub = new McpHub(config.mcpServers, { policy: new ExecutionPolicy(config) });
const health = new HubHealth(hub, { timeoutMs: 30_000 });
const show = (server) => `${server.name}: ${server.reachable ? 'reachable' : 'UNREACHABLE'}, ${server.toolCount ?? '-'} tools advertised, ${server.permittedAdvertised ?? '-'} permitted present${server.missingTools ? `, missing ${server.missingTools.join(',')}` : ''}, ${server.latencyMs} ms${server.coldStart ? ' (cold: includes start)' : ''}${server.lastError ? `, error: ${server.lastError}` : ''}`;
let cold;
let warm;
try {
  cold = await health.check(true);
  for (const server of cold.servers) console.log(`  cold  ${show(server)}`);
  warm = await health.check(true);
  for (const server of warm.servers) console.log(`  warm  ${show(server)}`);
  check('every configured hub server is reported', cold.servers.length === config.mcpServers.length, cold.servers.map((server) => server.name).join(', '));
  for (const server of warm.servers) check(`hub server ${server.name} is healthy`, server.reachable, server.reachable ? `${server.toolCount} tools, ${server.latencyMs} ms warm` : server.lastError);
  check('a second check within 30 s comes from the cache', (await health.check()).cached === true);
} finally { await hub.close(); }

// ---- a deliberately stopped server -----------------------------------------------------------------------------------
console.log('\n== Deliberately stopped server ==');
const work = mkdtempSync(join(tmpdir(), 'nas-integrations-verify-'));
try {
  const served = join(work, 'served.json');
  mkdirSync(join(work, 'input'));
  writeFileSync(served, JSON.stringify({ stateDir: join(work, 'state'), readRoots: [join(work, 'input')], writeRoots: [join(work, 'input')], pollMs: 50 }));
  const testHub = new McpHub([{ name: 'test-nas', transport: 'stdio', command: process.execPath, args: [join(root, 'dist', 'src', 'cli.js'), 'mcp-server', '--config', served], allowedTools: ['get_status'], envAllowlist: [] }]);
  const testHealth = new HubHealth(testHub, { timeoutMs: 20_000 });
  try {
    const before = (await testHealth.check(true)).servers[0];
    console.log(`  running  ${show(before)}`);
    await testHub.close();
    renameSync(served, `${served}.stopped`);
    const after = (await testHealth.check(true)).servers[0];
    console.log(`  stopped  ${show(after)}`);
    check('health reports the test server reachable while it runs', before.reachable === true);
    check('health reports the stopped server unreachable, with the error and its last healthy time', after.reachable === false && Boolean(after.lastError) && after.lastHealthyAt === before.checkedAt);
  } finally { await testHub.close(); }
} finally {
  const target = resolve(work);
  if (target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith('nas-integrations-verify-')) rmSync(target, { recursive: true, force: true });
}

// ---- registry --------------------------------------------------------------------------------------------------------
console.log('\n== Integration registry (read-only detection on this PC) ==');
const db = new DatabaseSync(':memory:');
const integrations = new Integrations({ config, db, health: { cachedReport: () => warm ?? cold } });
const report = await integrations.report({ refresh: true });
console.log(`  detection took ${report.detectionMs} ms; emergency stop ${report.desktopStopped ? 'ON' : 'off'}`);
for (const app of report.apps) {
  console.log(`\n  ${app.name} [${app.id}]`);
  console.log(`    installed: ${app.installed}`);
  for (const item of app.installEvidence) console.log(`      - ${item.source}: ${item.detail}${item.version ? ` ${item.version}` : ''}${item.path ? ` @ ${item.path}` : ''}`);
  console.log(`    running: ${app.running}${app.processes.length ? ` (${app.processes.map((proc) => `${proc.count} x ${proc.path ?? proc.name}`).join('; ')})` : ''}`);
  console.log(`    computer use: ${app.computerUse.permitted ? `permitted, PC tier ${app.computerUse.localTier}, remote tier ${app.computerUse.remoteTier ?? 'none'}` : 'not permitted'}${app.computerUse.denied ? ', DENIED' : ''}`);
  console.log(`    hub servers: ${app.hubServers.map((server) => `${server.name}${server.health ? ` (${server.health.reachable ? 'healthy' : 'unreachable'})` : ''}`).join(', ') || 'none'}`);
  for (const entry of app.routes) console.log(`    ${entry.order}. ${entry.route.padEnd(6)} ${entry.available ? 'available  ' : 'unavailable'} ${entry.status}${entry.passed.length ? ` passed: ${entry.passed.join(',')}` : ''}${entry.failed.length ? ` failed: ${entry.failed.join(',')}` : ''}  — ${entry.availability}`);
  console.log(`    recommended: ${app.recommended ? `${app.recommended.route} — ${app.recommended.label}` : 'none'}`);
  for (const note of app.notes) console.log(`    note: ${note}`);
}
const byId = Object.fromEntries(report.apps.map((app) => [app.id, app]));
check('detection ran without an error', report.apps.every((app) => app.installed !== 'unknown'), report.apps.find((app) => app.notes.some((note) => /Detection/.test(note)))?.notes.join(' ') ?? '');
check('all eleven applications are in the registry', report.apps.length === APPS.length && APPS.length === 11);
check('no target application has a verified route', report.apps.filter((app) => app.id !== 'notepad').every((app) => app.routes.every((entry) => entry.status === 'NOT VERIFIED')));
check('Notepad is installed and its UI Automation route is VERIFIED and recommended', byId.notepad.installed === true && byId.notepad.recommended?.route === 'uia' && byId.notepad.recommended?.status === 'VERIFIED');
check('Notepad visual route is PARTLY VERIFIED (keys failed in phases 1-3)', byId.notepad.routes.find((entry) => entry.route === 'visual')?.status === 'PARTLY VERIFIED');
db.close();

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exitCode = failed ? 1 : 0;
