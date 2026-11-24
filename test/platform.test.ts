import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { discoverModels, modelRouter } from '../src/model.js';
import { runLocalAgent } from '../src/agent-adapters.js';
import { startLocalMcpHttp, UI_EVENTS_TOKEN_FILE } from '../src/mcp-http.js';
import { AgentEvents } from '../src/events.js';
import { Ledger } from '../src/ledger.js';
import { ExecutionPolicy } from '../src/policy.js';
import type { Config, ModelConfig } from '../src/types.js';

function tempRoot(prefix: string): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return { root, cleanup: () => { const target = resolve(root); if (target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith(prefix)) rmSync(target, { recursive: true, force: true }); } };
}
async function fakeEndpoint(handler: (path: string) => { status: number; body: unknown }): Promise<{ server: Server; url: string; hits: string[] }> {
  const hits: string[] = [];
  const server = createServer((request, reply) => {
    hits.push(request.url ?? '');
    const answer = handler(request.url ?? '');
    request.resume();
    request.on('end', () => { reply.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body)); });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, hits };
}
const model = (name: string, baseUrl: string): ModelConfig => ({ name, baseUrl, model: 'test-model', maxSteps: 5, contextChars: 8_000 });

test('model discovery reports each endpoint and the router falls back, then avoids the failed endpoint', async () => {
  const broken = await fakeEndpoint(() => ({ status: 400, body: { error: 'bad' } }));
  const working = await fakeEndpoint((path) => path.endsWith('/models')
    ? { status: 200, body: { data: [{ id: 'test-model' }, { id: 'other' }] } }
    : { status: 200, body: { choices: [{ message: { role: 'assistant', content: 'pong' } }] } });
  try {
    const configs = [model('local-a', broken.url), model('local-b', working.url), { ...model('cloud-c', 'https://example.invalid/v1'), apiKeyEnv: 'NAS_TEST_ABSENT_KEY' }];
    const status = await discoverModels(configs);
    assert.deepEqual(status.map((entry) => [entry.name, entry.kind, entry.reachable, entry.modelListed]),
      [['local-a', 'local', false, null], ['local-b', 'local', true, true], ['cloud-c', 'cloud', false, null]]);
    assert.match(status[2]!.error ?? '', /NAS_TEST_ABSENT_KEY is not set/);
    const failures: string[] = [];
    const router = modelRouter(configs.slice(0, 2), { log: (message) => failures.push(message) });
    const signal = new AbortController().signal;
    assert.equal((await router.complete([{ role: 'user', content: 'ping' }], [], signal)).content, 'pong');
    assert.equal(router.last(), 'local-b');
    assert.equal(failures.length, 1);
    const before = broken.hits.length;
    await router.complete([{ role: 'user', content: 'ping' }], [], signal);
    assert.equal(broken.hits.length, before, 'the failed endpoint is skipped while it cools down');
    assert.equal(modelRouter(configs.slice(0, 2), { preferred: 'local-b' }).last(), undefined);
    assert.throws(() => modelRouter(configs.slice(0, 2), { preferred: 'missing' }), /not configured/);
  } finally { broken.server.close(); working.server.close(); }
});

test('a configured external engine runs in its workspace with the prompt as data and without inherited secrets', async () => {
  const fx = tempRoot('nas-engine-test-');
  try {
    const script = join(fx.root, 'engine.js');
    writeFileSync(script, "require('fs').writeFileSync('made-by-engine.txt', process.argv[2]); console.log(JSON.stringify({ cwd: process.cwd(), profile: process.env.ENGINE_PROFILE, leaked: process.env.NAS_TEST_SECRET ?? null }));");
    const workspace = join(fx.root, 'ws');
    mkdirSync(workspace);
    const config: Config = { stateDir: join(fx.root, 'state'), readRoots: [fx.root], writeRoots: [fx.root], pollMs: 50, mcpServers: [],
      engines: { demo: { executable: process.execPath, fixedArgs: [script], promptVia: 'arg', write: true, env: { ENGINE_PROFILE: 'edit-only' }, timeoutMs: 30_000 } } };
    process.env.NAS_TEST_SECRET = 'leak-me';
    const result = JSON.parse(await runLocalAgent('demo', workspace, 'do "this" & that', config, new AbortController().signal)) as { engine: string; write: boolean; text: string };
    const printed = JSON.parse(result.text) as { cwd: string; profile: string; leaked: string | null };
    assert.equal(result.engine, 'demo');
    assert.equal(resolve(printed.cwd), resolve(workspace));
    assert.equal(printed.profile, 'edit-only');
    assert.equal(printed.leaked, null);
    assert.equal(readFileSync(join(workspace, 'made-by-engine.txt'), 'utf8'), 'do "this" & that');
    await assert.rejects(runLocalAgent('unknown', workspace, 'x', config, new AbortController().signal), /not configured/);
  } finally { delete process.env.NAS_TEST_SECRET; fx.cleanup(); }
});

test('local event transport streams typed events to a holder of the UI token only', async () => {
  const fx = tempRoot('nas-events-test-');
  const input = join(fx.root, 'in');
  mkdirSync(input);
  const config: Config = { stateDir: join(fx.root, 'state'), readRoots: [input], writeRoots: [input], pollMs: 50, mcpServers: [], mcpHttpPort: 0 };
  const ledger = new Ledger(config.stateDir);
  const events = new AgentEvents();
  const server = await startLocalMcpHttp(config, ledger, new ExecutionPolicy(config), undefined, events);
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/events`;
  const uiToken = readFileSync(join(config.stateDir, UI_EVENTS_TOKEN_FILE), 'utf8');
  const mcpToken = readFileSync(join(config.stateDir, 'mcp-local.token'), 'utf8');
  const abort = new AbortController();
  try {
    assert.notEqual(uiToken, mcpToken);
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { authorization: `Bearer ${mcpToken}` } })).status, 401, 'the task token does not open the feed');
    assert.equal((await fetch(url.replace('/events', '/mcp'), { method: 'POST', headers: { authorization: `Bearer ${uiToken}` } })).status, 401, 'the UI token cannot submit tasks');
    assert.equal((await fetch(url, { headers: { authorization: `Bearer ${uiToken}`, origin: 'https://evil.example' } })).status, 403);
    const stream = await fetch(url, { headers: { authorization: `Bearer ${uiToken}` }, signal: abort.signal });
    assert.equal(stream.status, 200);
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const readUntil = async (needle: string): Promise<void> => { while (!text.includes(needle)) { const chunk = await reader.read(); if (chunk.done) break; text += decoder.decode(chunk.value); } };
    await readUntil('event: hello');
    events.emit({ type: 'task.started', at: new Date().toISOString(), id: 'abc', kind: 'copy_file', origin: 'local', attempt: 1 });
    events.emit({ type: 'halt.changed', at: new Date().toISOString(), halted: true });
    await readUntil('halt.changed');
    assert.match(text, /event: hello\ndata: \{"version":1/);
    assert.match(text, /event: agent\ndata: \{"type":"task.started".*"id":"abc"/);
    assert.match(text, /"type":"halt.changed".*"halted":true/);
  } finally {
    abort.abort();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    ledger.close();
    fx.cleanup();
  }
});
