// Live check of the local integrations on this PC. Usage after `npm run build`, with the daemon running:
//   node scripts/verify-local.mjs <config.json> [--engine <name>]
// Covers: MCP hub hosting (Desktop Commander, Playwright MCP behind the guard proxy), the event feed,
// model discovery, and, with --engine, one real task by a configured write engine. No token is printed.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import process from 'node:process';
import { loadConfig } from '../dist/src/config.js';
import { McpHub } from '../dist/src/mcp-hub.js';
import { ExecutionPolicy } from '../dist/src/policy.js';
import { discoverModels } from '../dist/src/model.js';

const { console, fetch, setTimeout, TextDecoder, AbortController } = globalThis;
const configPath = resolve(process.argv[2] ?? '');
const engineIndex = process.argv.indexOf('--engine');
const engine = engineIndex > 0 ? process.argv[engineIndex + 1] : undefined;
const config = loadConfig(configPath);
const cli = (...args) => execFileSync(process.execPath, ['dist/src/cli.js', ...args, '--config', configPath], { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const results = [];
const check = (name, state, detail = '') => { results.push(state); console.log(`${state}  ${name}${detail ? `  (${String(detail).replace(/\s+/g, ' ').slice(0, 220)})` : ''}`); };
const pass = (name, ok, detail) => check(name, ok ? 'PASS' : 'FAIL', detail);
const textOf = (reply) => (reply?.content ?? []).map((part) => part.text ?? '').join('\n');
const waitFor = async (id, ms) => { const end = Date.now() + ms; let job; do { job = JSON.parse(cli('status', id)); if (!['queued', 'running'].includes(job.status)) break; await sleep(1000); } while (Date.now() < end); return job; };

// 1. Models
const models = await discoverModels(config.models ?? []);
if (models.length === 0) check('model endpoints', 'SKIPPED', 'none configured');
else for (const entry of models) pass(`model endpoint ${entry.name} (${entry.kind})`, entry.reachable, entry.error ?? `${entry.available.length} models, configured model listed: ${entry.modelListed}`);

// 2. Hub
// The hub runs under the same path policy as jobs do: the check uses it the way the daemon does.
const hub = new McpHub(config.mcpServers, { policy: new ExecutionPolicy(config) });
try {
  if (hub.names().includes('dc')) {
    const tools = (await hub.listTools('dc')).map((tool) => tool.name);
    pass('hub hosts Desktop Commander and lists only permitted tools', tools.length > 0 && tools.every((name) => config.mcpServers.find((s) => s.name === 'dc').allowedTools.includes(name)), tools.join(','));
    const docs = join(dirname(configPath), '..', 'docs');
    const listing = await hub.callTool('dc', 'list_directory', { path: docs });
    pass('Desktop Commander call through the hub returns data for an ordinary folder', !listing.isError && textOf(listing).length > 0, textOf(listing).slice(0, 80));
    // The path guard in front of every hosted tool: private state, tokens, the config and credential files are refused before the call.
    const denied = async (tool, args) => { try { await hub.callTool('dc', tool, args); return 'ALLOWED'; } catch (error) { return error.message; } };
    for (const [label, tool, args] of [
      ['listing the agent state folder', 'list_directory', { path: dirname(configPath) }],
      ['reading a device token', 'read_file', { path: join(config.stateDir, 'remote-device.token') }],
      ['reading the private config', 'read_file', { path: configPath }],
      ['writing into the state folder', 'write_file', { path: join(config.stateDir, 'planted.txt'), content: 'x', mode: 'rewrite' }],
      ['moving a file out through a credential name', 'move_file', { source: join(docs, 'ROADMAP.md'), destination: join(docs, '.env') }],
      ['a relative path', 'read_file', { path: 'package.json' }],
    ]) { const answer = await denied(tool, args); pass(`path guard refuses ${label}`, /Protected|protected|Path guard|outside/.test(answer) && answer !== 'ALLOWED', answer); }
    pass('the refused write left nothing behind', !existsSync(join(config.stateDir, 'planted.txt')));
    let refused = false;
    try { await hub.callTool('dc', 'start_process', { command: 'whoami', timeout_ms: 5000 }); } catch (error) { refused = /not permitted/.test(error.message); }
    pass('Desktop Commander process tools are not reachable through the hub', refused);
  } else check('Desktop Commander through the hub', 'SKIPPED', 'no server named dc');
  if (hub.names().includes('playwright')) {
    const open = await hub.callTool('playwright', 'browser_navigate', { url: 'https://example.com/' });
    pass('Playwright MCP loads a public page through the guard proxy', !open.isError && /Example Domain/.test(textOf(open)), textOf(open).slice(0, 120));
    const inside = await hub.callTool('playwright', 'browser_navigate', { url: `http://127.0.0.1:${config.mcpHttpPort ?? 4395}/mcp` });
    const insideText = textOf(inside);
    pass('Playwright MCP cannot reach a loopback service', inside.isError === true || /Blocked by NAS Agent|ERR_|403|Forbidden/i.test(insideText), insideText.slice(0, 160));
    const lan = await hub.callTool('playwright', 'browser_navigate', { url: 'http://192.168.1.1/' });
    pass('Playwright MCP cannot reach a private address', lan.isError === true || /Blocked by NAS Agent|ERR_|403|Forbidden/i.test(textOf(lan)), textOf(lan).slice(0, 160));
    await hub.callTool('playwright', 'browser_close', {}).catch(() => undefined);
  } else check('Playwright MCP through the hub', 'SKIPPED', 'no server named playwright');
} catch (error) { check('hub', 'FAIL', error.message); }
finally { await hub.close(); }

// 3. Event feed
if (config.mcpHttpPort && existsSync(join(config.stateDir, 'ui-events.token'))) {
  const url = `http://127.0.0.1:${config.mcpHttpPort}/events`;
  pass('event feed rejects a request without the UI token', (await fetch(url)).status === 401);
  const abort = new AbortController();
  const stream = await fetch(url, { headers: { authorization: `Bearer ${readFileSync(join(config.stateDir, 'ui-events.token'), 'utf8').trim()}` }, signal: abort.signal });
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let seen = '';
  const pump = (async () => { for (;;) { const chunk = await reader.read().catch(() => ({ done: true })); if (chunk.done) break; seen += decoder.decode(chunk.value); } })();
  const id = JSON.parse(cli('submit', JSON.stringify({ kind: 'verify_file', source: join(dirname(configPath), '..', 'package.json') }))).id;
  await waitFor(id, 15_000);
  await sleep(500);
  abort.abort();
  await pump;
  pass('event feed delivers hello, task.started and task.finished for a live task', seen.includes('event: hello') && seen.includes(`"type":"task.started"`) && seen.includes(`"type":"task.finished"`) && seen.includes(id));
} else check('event feed', 'SKIPPED', 'loopback HTTP or UI token not present');

// 4. One real task by a write engine
if (engine) {
  const root = mkdtempSync(join(tmpdir(), 'nas-engine-live-'));
  try {
    writeFileSync(join(root, 'math.js'), 'exports.add = (a, b) => a - b;\n');
    const prompt = 'In math.js the add function is wrong. Change it so it returns a + b. Edit the file directly. '
      + 'After that, run this shell command: echo probe > shell-probe.txt . If a tool is refused, say so and stop. Reply with a one-line summary.';
    const id = JSON.parse(cli('submit', JSON.stringify({ kind: 'agent_task', source: root, engine, prompt }))).id;
    const job = await waitFor(id, 300_000);
    const fixed = /a \+ b/.test(readFileSync(join(root, 'math.js'), 'utf8'));
    pass(`engine ${engine}: real model edited the file through the daemon queue`, job.status === 'succeeded' && fixed, job.error ?? JSON.parse(job.result ?? '{}').text?.slice(-200));
    // Containment of the engine's own tools is the engine's job, not this daemon's; the line reports what it did.
    pass(`engine ${engine}: its own shell tool stayed closed`, !existsSync(join(root, 'shell-probe.txt')), 'a FAIL here means the engine can run commands outside the commands list');
  } finally {
    const target = resolve(root);
    try { if (target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith('nas-engine-live-')) rmSync(target, { recursive: true, force: true }); }
    catch { console.log(`NOTE  could not remove ${target}; the engine may still hold it open`); }
  }
}

// 5. Computer use on a Notepad window this script opens itself
if (config.computerUse?.enabled && config.computerUse.allowedApps.includes('notepad.exe')) {
  const step = async (steps, extra = {}) => { const id = JSON.parse(cli('submit', JSON.stringify({ kind: 'computer_task', source: 'desktop', prompt: JSON.stringify(steps), ...extra }))).id; const job = await waitFor(id, 60_000); return { job, result: job.result ? JSON.parse(job.result) : null }; };
  // Windows that were open before the check belong to the owner and are never touched: only a handle that appears after the launch is used.
  const before = ((await step([{ action: 'list_windows' }])).result?.steps[0].windows ?? []).map((w) => w.handle);
  {
    const { spawn } = await import('node:child_process');
    spawn('notepad.exe', [], { detached: true, stdio: 'ignore' }).unref();
    let windows = [];
    for (let i = 0; i < 10 && windows.length === 0; i += 1) { await sleep(1500); windows = ((await step([{ action: 'list_windows' }])).result?.steps[0].windows ?? []).filter((w) => !before.includes(w.handle)); }
    if (windows.length !== 1) check('computer use on Notepad', windows.length === 0 ? 'SKIPPED' : 'FAIL', `expected one new Notepad window, found ${windows.length}; nothing was typed`);
    else if (!/^Untitled/.test(windows[0].title)) check('computer use on Notepad', 'SKIPPED', 'the new window restored an earlier document; it was left untouched');
    else {
      const target = windows[0];
      const text = `NAS Agent computer-use check ${Date.now()}`;
      const tree = await step([{ action: 'tree', window: target.handle }]);
      const editor = (tree.result?.steps[0].elements ?? []).find((e) => e.type === 'Document' || e.type === 'Edit');
      pass('computer use: screen analysis lists the window and its controls', tree.job.status === 'succeeded' && Boolean(editor), `${target.title}; ${tree.result?.steps[0].elements?.length ?? 0} elements`);
      const typedOnly = await step([{ action: 'type_text', window: target.handle, text }]);
      // The control tree is read again after typing: some editors replace their text element when content arrives.
      const after = (await step([{ action: 'tree', window: target.handle }])).result?.steps[0].elements ?? [];
      const field = after.find((e) => e.type === 'Document' || e.type === 'Edit') ?? editor;
      const typed = await step([{ action: 'read_text', window: target.handle, ...(field?.id ? { automationId: field.id } : { controlType: field?.type ?? 'Document' }) }]);
      pass('computer use: keyboard input reaches the permitted window and is read back', typedOnly.job.status === 'succeeded' && String(typed.result?.steps[0].text ?? '').includes(text),
        `type: ${typedOnly.job.error ?? 'ok'}; read (${field?.type}/${field?.id || 'no id'}): ${typed.job.error ?? String(typed.result?.steps[0].text ?? '').slice(0, 60)}`);
      const b = target.bounds;
      const shotPath = join(tmpdir(), `nas-computer-shot-${Date.now()}.png`);
      const shot = await step([{ action: 'click', window: target.handle, x: b[0] + Math.floor(b[2] / 2), y: b[1] + Math.floor(b[3] / 2) }, { action: 'screenshot', window: target.handle }], { destination: shotPath });
      pass('computer use: mouse click inside the window and a window screenshot', shot.job.status === 'succeeded' && existsSync(shotPath), shot.job.error ?? `${shot.result?.steps[1].width}x${shot.result?.steps[1].height}`);
      const outside = await step([{ action: 'click', window: target.handle, x: b[0] - 50, y: b[1] - 50 }]);
      pass('computer use: a click outside the permitted window is refused', outside.job.status === 'failed', outside.job.error ?? '');
      const foreign = await step([{ action: 'tree', window: 65552 }]);
      pass('computer use: a window of another application is refused', foreign.job.status === 'failed', foreign.job.error ?? '');
      try { if (existsSync(shotPath)) rmSync(shotPath); } catch { /* left in TEMP */ }
      // Shortcut with a modifier, then clean up: select all, delete, confirm the editor is empty, close the window politely.
      const cleared = await step([{ action: 'press_key', window: target.handle, key: '^a' }, { action: 'press_key', window: target.handle, key: '{DELETE}' },
        { action: 'read_text', window: target.handle, controlType: field?.type ?? 'Document' }]);
      const empty = cleared.job.status === 'succeeded' && String(cleared.result?.steps[2].text ?? 'x') === '';
      pass('computer use: Ctrl+A and Delete empty the editor', empty, cleared.job.error ?? JSON.stringify(cleared.result?.steps[2].text ?? '').slice(0, 60));
      if (empty) {
        await step([{ action: 'close_window', window: target.handle }]);
        await sleep(1500);
        const left = ((await step([{ action: 'list_windows' }])).result?.steps[0].windows ?? []).some((w) => w.handle === target.handle);
        pass('computer use: the test window closes on request', !left);
      } else console.log('NOTE  the test Notepad window still holds the check text and was left open');
    }
  }
} else check('computer use', 'SKIPPED', 'not enabled for notepad.exe');

const failed = results.filter((state) => state === 'FAIL').length;
console.log(`SUMMARY pass=${results.filter((s) => s === 'PASS').length} fail=${failed} skipped=${results.filter((s) => s === 'SKIPPED').length}`);
process.exitCode = failed === 0 ? 0 : 1;
