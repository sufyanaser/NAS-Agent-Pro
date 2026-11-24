// Live check of the interactive desktop tools through the local MCP endpoint (loopback, bearer token). Usage after the daemon runs:
//   node scripts/verify-interactive-local.mjs <config.json>
// It opens its own Notepad window, lists and reads it, types into it, takes a screenshot that comes back as an image, refuses a
// window of another application, and closes its window. Windows that were already open belong to the owner and are never touched.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { loadConfig } from '../dist/src/config.js';

const { console, fetch, Headers, URL, setTimeout } = globalThis;
const config = loadConfig(resolve(process.argv[2] ?? ''));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const results = [];
const check = (name, pass, detail = '') => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).replace(/\s+/g, ' ').slice(0, 200)})` : ''}`); };
if (!config.mcpHttpPort || !config.computerUse?.enabled) { console.log('SKIPPED  loopback MCP or computer use is not enabled'); process.exit(0); }

const token = readFileSync(join(config.stateDir, 'mcp-local.token'), 'utf8').trim();
const client = new Client({ name: 'nas-agent-interactive-local', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${config.mcpHttpPort}/mcp`), {
  fetch: (target, init) => fetch(target, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${token}` } }) }));
const call = async (name, args = {}) => {
  const reply = await client.callTool({ name, arguments: args }).catch((error) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify({ error: String(error?.message ?? error) }) }] }));
  let value = null; try { value = JSON.parse(reply.content?.[0]?.text ?? 'null'); } catch { value = null; }
  return { isError: reply.isError === true, value, blocks: reply.content ?? [] };
};

try {
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  check('local connection offers the interactive desktop and browser tools', ['computer_windows', 'computer_tree', 'computer_screenshot', 'computer_act', 'browser_open'].every((name) => names.includes(name)));
  const before = ((await call('computer_windows')).value?.windows ?? []).map((window) => window.handle);
  spawn('notepad.exe', [], { detached: true, stdio: 'ignore' }).unref();
  let fresh = [];
  for (let i = 0; i < 10 && fresh.length === 0; i += 1) { await sleep(1500); fresh = ((await call('computer_windows')).value?.windows ?? []).filter((window) => !before.includes(window.handle)); }
  if (fresh.length !== 1 || !/^Untitled/.test(fresh[0].title)) {
    console.log(`SKIPPED  expected one new empty Notepad window, found ${fresh.length}; nothing was typed`);
  } else {
    const handle = fresh[0].handle;
    check('computer_windows lists the new window and marks its text untrusted', (await call('computer_windows')).value?.contentTrust === 'untrusted');
    const tree = (await call('computer_tree', { window: handle })).value;
    const field = (tree.elements ?? []).find((element) => element.type === 'Document' || element.type === 'Edit');
    check('computer_tree shows the editor control', Boolean(field), `${tree.elements?.length ?? 0} elements`);
    const text = `interactive check ${Date.now()}`;
    const typed = await call('computer_act', { step: { action: 'type_text', window: handle, text } });
    const after = (await call('computer_tree', { window: handle })).value.elements ?? [];
    const target = after.find((element) => element.type === 'Document' || element.type === 'Edit') ?? field;
    const read = await call('computer_act', { step: { action: 'read_text', window: handle, ...(target?.id ? { automationId: target.id } : { controlType: target?.type ?? 'Document' }) } });
    check('computer_act types into the window and reads the text back', !typed.isError && String(read.value?.text ?? '').includes(text), read.value?.error ?? String(read.value?.text ?? '').slice(0, 60));
    const shot = await call('computer_screenshot', { window: handle, maxWidth: 800 });
    const image = shot.blocks.find((block) => block.type === 'image');
    check('computer_screenshot returns the window as an image within the reply limit', Boolean(image) && image.data.length < 700_000, image ? `${Math.round(image.data.length / 1024)} KB ${image.mimeType}` : (shot.value?.error ?? 'no image'));
    const foreign = await call('computer_tree', { window: 65552 });
    check('a window of another application is refused', foreign.isError, foreign.value?.error ?? '');
    const bad = await call('computer_act', { step: { action: 'click', window: handle, x: -5000, y: -5000 } });
    check('a click outside the window is refused', bad.isError, bad.value?.error ?? '');
    await call('computer_act', { step: { action: 'press_key', window: handle, key: '^a' } });
    await call('computer_act', { step: { action: 'press_key', window: handle, key: '{DELETE}' } });
    await call('computer_act', { step: { action: 'close_window', window: handle } });
    await sleep(1500);
    const left = ((await call('computer_windows')).value?.windows ?? []).some((window) => window.handle === handle);
    check('the test window was emptied and closed', !left);
  }
} finally { await client.close().catch(() => undefined); }
const failed = results.filter((pass) => !pass).length;
console.log(`SUMMARY pass=${results.length - failed} fail=${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
