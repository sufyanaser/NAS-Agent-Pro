import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { Daemon } from '../src/daemon.js';
import { Ledger } from '../src/ledger.js';
import { remotePolicy } from '../src/policy.js';
import { createNasMcpServer } from '../src/mcp-server.js';
import type { Config } from '../src/types.js';

const text = (reply: { content: unknown }): unknown => JSON.parse(((reply.content as { text: string }[])[0]!).text);

test('remote control plane is confined to remote roots, remote kinds and remote jobs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nas-remote-test-'));
  const target = resolve(root);
  const safeTarget = target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith('nas-remote-test-');
  const shared = join(root, 'shared');
  const outbox = join(root, 'outbox');
  const privateDir = join(root, 'private');
  mkdirSync(shared); mkdirSync(outbox); mkdirSync(privateDir);
  writeFileSync(join(shared, 'public.txt'), 'shared file');
  writeFileSync(join(privateDir, 'private-notes.txt'), 'local only');
  const config: Config = { stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [],
    remote: { relayUrl: 'https://relay.example', readRoots: [shared], writeRoots: [outbox], allowedKinds: ['verify_file', 'copy_file'],
      interactive: { sessions: false, commands: [], git: false, memory: false, browser: false, computer: false, bridge: false } } };
  const ledger = new Ledger(config.stateDir);
  const server = createNasMcpServer(ledger, remotePolicy(config), { origin: 'remote', config });
  const client = new Client({ name: 'remote-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const names = (await client.listTools()).tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, ['cancel_task', 'get_capabilities', 'get_result', 'get_status', 'list_tasks', 'submit_agent_task', 'submit_browser_task', 'submit_task']);

    const capabilities = text(await client.callTool({ name: 'get_capabilities', arguments: {} })) as { connection: string; taskKinds: string[]; readRoots: string[] };
    assert.equal(capabilities.connection, 'remote');
    assert.deepEqual(capabilities.taskKinds, ['verify_file', 'copy_file']);
    assert.equal(capabilities.readRoots.length, 1);
    assert.equal(JSON.stringify(capabilities).includes(basename(privateDir) + sep), false);
    assert.deepEqual(capabilities.readRoots.map((entry) => basename(entry)), ['shared']);

    // A path the local policy allows is still refused remotely.
    const outside = await client.callTool({ name: 'submit_task', arguments: { kind: 'verify_file', source: join(privateDir, 'private-notes.txt') } });
    assert.equal(outside.isError, true);
    const stateRead = await client.callTool({ name: 'submit_task', arguments: { kind: 'verify_file', source: join(config.stateDir, 'ledger.db') } });
    assert.equal(stateRead.isError, true);
    const browser = await client.callTool({ name: 'submit_browser_task', arguments: { url: 'https://example.com/', steps: [] } });
    assert.equal(browser.isError, true, 'browser_task is not in remote.allowedKinds');
    const agent = await client.callTool({ name: 'submit_agent_task', arguments: { engine: 'codex', workspace: shared, prompt: 'x' } });
    assert.equal(agent.isError, true);
    // A junction inside the remote root that points at a private folder does not widen the root.
    symlinkSync(privateDir, join(shared, 'link'), 'junction');
    const viaLink = await client.callTool({ name: 'submit_task', arguments: { kind: 'verify_file', source: join(shared, 'link', 'private-notes.txt') } });
    assert.equal(viaLink.isError, true);
    const copyOut = await client.callTool({ name: 'submit_task', arguments: { kind: 'copy_file', source: join(shared, 'public.txt'), destination: join(privateDir, 'dropped.txt') } });
    assert.equal(copyOut.isError, true, 'remote clients cannot write outside the remote write root');
    assert.throws(() => ledger.submit({ kind: 'command_task', source: shared, prompt: '{"command":"node"}', origin: 'remote' }), /cannot be submitted remotely/);
    assert.equal(ledger.list().length, 0);

    const accepted = text(await client.callTool({ name: 'submit_task', arguments: { kind: 'verify_file', source: join(shared, 'public.txt') } })) as { id: string };
    assert.equal(ledger.get(accepted.id)?.origin, 'remote');

    // Jobs submitted on the PC are invisible and untouchable from the remote side.
    const localId = ledger.submit({ kind: 'verify_file', source: join(privateDir, 'private-notes.txt') });
    assert.equal(text(await client.callTool({ name: 'get_status', arguments: { id: localId } })), null);
    assert.equal(text(await client.callTool({ name: 'get_result', arguments: { id: localId } })), null);
    assert.deepEqual(text(await client.callTool({ name: 'cancel_task', arguments: { id: localId } })), { cancelled: false });
    assert.equal(ledger.get(localId)?.status, 'queued');
    const listed = text(await client.callTool({ name: 'list_tasks', arguments: {} })) as { id: string }[];
    assert.deepEqual(listed.map((job) => job.id), [accepted.id]);

    // Execution enforces the remote policy again, even for a row that skipped the submission check.
    const forged = ledger.submit({ kind: 'copy_file', source: join(privateDir, 'private-notes.txt'), destination: join(outbox, 'leak.txt'), origin: 'remote' });
    const daemon = new Daemon({ ...config, remote: { ...config.remote!, relayUrl: 'https://relay.example' } },
      { handleSignals: false, relay: false });
    const running = daemon.run();
    const deadline = Date.now() + 8_000;
    while (!['failed', 'succeeded'].includes(ledger.get(forged)?.status ?? '') && Date.now() < deadline) await new Promise((done) => setTimeout(done, 25));
    daemon.stop();
    await running;
    assert.equal(ledger.get(forged)?.status, 'failed');
    assert.match(ledger.get(forged)?.error ?? '', /outside permitted roots/);
    assert.equal(ledger.get(accepted.id)?.status, 'succeeded');
    assert.equal(ledger.get(localId)?.status, 'succeeded', 'local jobs still run under the local policy');
  } finally {
    await client.close();
    await server.close();
    ledger.close();
    if (safeTarget) rmSync(target, { recursive: true, force: true });
  }
});
