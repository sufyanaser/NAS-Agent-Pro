import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { Ledger } from '../src/ledger.js';
import { ExecutionPolicy } from '../src/policy.js';
import { runBrowserTask } from '../src/browser.js';
import type { Config } from '../src/types.js';

test('Edge browser task navigates and performs declared actions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nas-browser-test-'));
  const target = resolve(root);
  if (!target.startsWith(resolve(tmpdir()) + sep) || !basename(target).startsWith('nas-browser-test-')) {
    throw new Error('Unsafe browser test cleanup target');
  }
  const input = join(root, 'input');
  const output = join(root, 'output');
  mkdirSync(input); mkdirSync(output);
  let internalHits = 0;
  const web = createServer((_request, reply) => {
    reply.setHeader('content-type', 'text/html; charset=utf-8');
    if (_request.url === '/internal.png') internalHits += 1;
    if (_request.url !== '/') { reply.statusCode = 204; reply.end(); return; }
    reply.end(`<title>Browser Test</title><img src="http://localhost:${(web.address() as { port: number }).port}/internal.png"><input id="name"><button id="go">Go</button><p id="result"></p><script>document.querySelector("#go").onclick=()=>document.querySelector("#result").textContent="Hello "+document.querySelector("#name").value</script>`);
  });
  await new Promise<void>((done) => web.listen(0, '127.0.0.1', done));
  const port = (web.address() as { port: number }).port;
  const config: Config = { stateDir: join(root, 'state'), readRoots: [input], writeRoots: [output], pollMs: 50, mcpServers: [],
    browserAllowedHosts: ['127.0.0.1'] };
  const ledger = new Ledger(config.stateDir);
  try {
    const screenshot = join(output, 'capture.png');
    const id = ledger.submit({ kind: 'browser_task', source: `http://127.0.0.1:${port}/`, destination: screenshot,
      prompt: JSON.stringify([{ action: 'fill', selector: '#name', value: 'Alice' }, { action: 'click', selector: '#go' }]) });
    const job = ledger.claim()!;
    const result = JSON.parse(await runBrowserTask(job, new ExecutionPolicy(config), config, new AbortController().signal));
    assert.equal(result.title, 'Browser Test');
    assert.match(result.text, /Hello Alice/);
    assert.equal(result.verified, true);
    assert.equal(result.contentTrust, 'untrusted');
    // The page asked for a second internal host; the request never left the browser.
    assert.deepEqual(result.blockedRequests, [`localhost:${port}`]);
    assert.equal(internalHits, 0);
    const closed: Config = { ...config, browserAllowedHosts: [] };
    await assert.rejects(runBrowserTask(job, new ExecutionPolicy(closed), closed, new AbortController().signal), /not a public address/);
    // A name that exists in no DNS: it loads only because the proxy, not the browser, resolves it and connects to the address it vetted.
    const pinnedConfig: Config = { ...config, browserAllowedHosts: ['pinned.test'] };
    const lookups: string[] = [];
    const pinned = JSON.parse(await runBrowserTask({ ...job, source: `http://pinned.test:${port}/`, destination: undefined, prompt: '[]' },
      new ExecutionPolicy(pinnedConfig), pinnedConfig, new AbortController().signal,
      { resolve: async (host) => { lookups.push(host); return ['127.0.0.1']; } }));
    assert.equal(pinned.title, 'Browser Test');
    assert.ok(lookups.includes('pinned.test'));
    // A name whose answer flips to an internal address is refused at connection time, whatever an earlier check saw.
    let answers = 0;
    const flipping = { resolve: async () => { answers += 1; return answers === 1 ? ['93.184.216.34'] : ['127.0.0.1']; } };
    await assert.rejects(runBrowserTask({ ...job, source: `http://rebind.test:${port}/`, destination: undefined, prompt: '[]' },
      new ExecutionPolicy(closed), closed, new AbortController().signal, flipping), /not a public address/);
    assert.ok(answers >= 2);
    const open: Config = { ...config, browserAllowPrivateNetwork: true };
    await assert.rejects(runBrowserTask({ ...job, origin: 'remote' }, new ExecutionPolicy(open), open, new AbortController().signal), /not a public address/);
    assert.equal(existsSync(screenshot), true);
    assert.match(result.screenshotSha256, /^[a-f0-9]{64}$/);
    ledger.finish(id, 'succeeded', JSON.stringify(result), null);
    assert.equal(ledger.get(id)?.status, 'succeeded');
    const published = readFileSync(screenshot);
    await assert.rejects(runBrowserTask(job, new ExecutionPolicy(config), config, new AbortController().signal), /already exists/);
    assert.deepEqual(readFileSync(screenshot), published);
    assert.throws(() => ledger.submit({ kind: 'browser_task', source: `http://127.0.0.1:${port}/`, destination: join(output, 'capture.jpg') }), /\.png/);
    assert.throws(() => ledger.submit({ kind: 'browser_task', source: 'file:///C:/Windows/win.ini' }), /HTTP\(S\)/);
    assert.throws(() => ledger.submit({ kind: 'browser_task', source: 'https://user:secret@example.com/' }), /HTTP\(S\)/);
  } finally {
    ledger.close();
    await new Promise<void>((done) => web.close(() => done()));
    rmSync(target, { recursive: true, force: true });
  }
});
