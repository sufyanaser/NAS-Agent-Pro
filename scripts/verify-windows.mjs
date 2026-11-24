#!/usr/bin/env node
// Live check of the application and window manager on this PC (Windows), through the real MCP tools, the real desktop host and a real
// Notepad: launch, find, move and resize with read-back, maximise and restore, move to every display and back, focus, a picture of the
// window, and a polite close; plus the refusals. It uses a temporary configuration (manage on, Notepad only), never the owner's, and stops
// without touching anything if a Notepad window is already open, because that window belongs to the owner. Run after `npm run build`.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = (path) => import(pathToFileURL(join(root, 'dist', path)).href);
const { Client, InMemoryTransport } = await import('@modelcontextprotocol/client');
const { McpServer } = await import('@modelcontextprotocol/server');
const { DesktopHost } = await load('src/desktop-host.js');
const { Vision } = await load('src/vision.js');
const { WindowManager } = await load('src/window-manager.js');
const { ComputerFacade } = await load('src/interactive.js');
const { openStore } = await load('src/store.js');

const powershell = join(process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const work = mkdtempSync(join(tmpdir(), 'nas-windows-verify-'));
const config = { stateDir: join(work, 'state'), readRoots: [work], writeRoots: [work], pollMs: 50, mcpServers: [], computerUse: { enabled: true, allowedApps: ['notepad.exe'], manage: true } };
const db = openStore(config.stateDir);
const host = new DesktopHost();
const vision = new Vision(host);
const facade = new ComputerFacade(config, db, undefined, vision, new WindowManager(host, config));
const server = new McpServer({ name: 'verify-windows', version: '1.0.0' });
facade.register(server, 'local');
const client = new Client({ name: 'verify-windows', version: '1.0.0' });
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(b); await client.connect(a);
const call = async (name, args = {}) => {
  const started = Date.now();
  const reply = await client.callTool({ name, arguments: args });
  const text = reply.content.find((block) => block.type === 'text')?.text ?? '{}';
  return { isError: reply.isError === true, value: JSON.parse(text), blocks: reply.content, ms: Date.now() - started };
};
const same = (r, x, y, w, h) => r.x === x && r.y === y && r.width === w && r.height === h;

let handle;
try {
  const before = await call('desktop_apps');
  if ((before.value.windows ?? []).length > 0) {
    console.log('A Notepad window is already open; it belongs to the owner, so nothing was touched. Close it and run again.');
    process.exitCode = 2;
  } else {
    check('desktop_apps finds Notepad and where it is started from', Boolean(before.value.apps?.[0]?.launchPath), before.value.apps?.[0]?.launchPath);
    const refused = await call('desktop_launch', { app: 'cmd.exe' });
    check('launching an application that is not permitted is refused', refused.isError, refused.value.error);

    const launched = await call('desktop_launch', { app: 'notepad.exe' });
    handle = launched.value.window?.handle;
    check('desktop_launch starts Notepad and returns its new window', Boolean(handle), `window ${handle}, display ${launched.value.window?.display}, ${launched.ms} ms`);
    if (!handle) throw new Error('no window to work with');
    const listed = await call('desktop_apps');
    check('the new window is listed with its state', (listed.value.windows ?? []).some((w) => w.handle === handle));

    const placed = await call('desktop_window', { window: handle, op: 'place', x: 320, y: 240, width: 960, height: 620 });
    check('place moves and resizes exactly, read back from the window', same(placed.value.bounds, 320, 240, 960, 620), `${JSON.stringify(placed.value.bounds)}, ${placed.ms} ms`);
    const max = await call('desktop_window', { window: handle, op: 'maximize' });
    const restored = await call('desktop_window', { window: handle, op: 'restore' });
    check('maximize then restore returns to the same frame', max.value.maximized === true && restored.value.maximized === false && same(restored.value.bounds, 320, 240, 960, 620));
    const min = await call('desktop_window', { window: handle, op: 'minimize' });
    const focused = await call('desktop_window', { window: handle, op: 'focus' });
    check('minimize, then focus restores it and brings it to the front', min.value.minimized === true && focused.value.minimized === false && focused.value.foreground === true);

    const { value: { displays } } = await call('desktop_displays');
    for (const display of displays) {
      const moved = await call('desktop_window', { window: handle, op: 'display', index: display.index });
      check(`moved to display ${display.index} and read back there`, moved.value.display === display.index && !moved.isError, `${JSON.stringify(moved.value.bounds)}`);
    }
    await call('desktop_window', { window: handle, op: 'display', index: displays.find((d) => d.primary)?.index ?? 0 });

    const offscreen = await call('desktop_window', { window: handle, op: 'place', x: 100000, y: 0, width: 800, height: 600 });
    check('a place that would leave the window off every display is refused', offscreen.isError, offscreen.value.error);
    // A real window of an application that is not permitted: the PowerShell test window of scripts/vision-test-window.ps1.
    const other = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'vision-test-window.ps1'), '-Seconds', '30'], { windowsHide: false });
    const otherHandle = await new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('the test window did not open')), 20_000); other.stdout.on('data', (c) => { const v = Number(String(c).trim()); if (v > 0) { clearTimeout(t); resolve(v); } }); });
    const foreign = await call('desktop_window', { window: otherHandle, op: 'place', x: 0, y: 0, width: 400, height: 300 });
    const foreignClose = await call('desktop_close_app', { app: 'notepad.exe', window: otherHandle });
    other.kill();
    check('a real window of another application is refused for every operation', foreign.isError && /not permitted/.test(foreign.value.error) && foreignClose.isError, `${foreign.value.error}; close: ${foreignClose.value.error}`);

    const picture = await call('desktop_capture', { target: { type: 'window', window: handle } });
    const image = picture.blocks.find((block) => block.type === 'image');
    check('a picture of the managed window is returned within the budget', Boolean(image) && image.data.length <= 600_000, image ? `${image.mimeType}, ${image.data.length} characters` : picture.value.error);

    const closed = await call('desktop_close_app', { app: 'notepad.exe', window: handle });
    check('desktop_close_app closes the untouched window politely', !closed.isError && (closed.value.stillOpen ?? []).length === 0, `asked ${closed.value.asked}, ${closed.ms} ms`);
    const after = await call('desktop_apps');
    check('the window is gone afterwards', !(after.value.windows ?? []).some((w) => w.handle === handle));
    handle = undefined;

    const audit = db.prepare("SELECT tool, detail FROM interactive_audit WHERE tool LIKE 'desktop:%' ORDER BY rowid").all();
    check('every managed operation is in the audit log with its outcome', audit.length >= 12 && audit.some((row) => /refused or failed/.test(row.detail)), `${audit.length} records`);
    console.log('host telemetry', JSON.stringify(host.telemetry().actions));
  }
} catch (error) {
  check('verification ran to the end', false, error instanceof Error ? error.message : String(error));
} finally {
  if (handle) await call('desktop_close_app', { app: 'notepad.exe', window: handle }).catch(() => undefined);
  await client.close(); host.stop(true); db.close();
  rmSync(work, { recursive: true, force: true });
}
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
if (failed) process.exitCode = 1;
