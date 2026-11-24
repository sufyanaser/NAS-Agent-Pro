import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { Ledger } from '../src/ledger.js';
import { ExecutionPolicy } from '../src/policy.js';
import { createNasMcpServer } from '../src/mcp-server.js';
import { McpHub } from '../src/mcp-hub.js';
import { startLocalMcpHttp } from '../src/mcp-http.js';
import type { Config } from '../src/types.js';

function cleanup(root: string): void {
  const target = resolve(root);
  if (!target.startsWith(resolve(tmpdir()) + sep) || !basename(target).startsWith('nas-mcp-')) {
    throw new Error('Refusing to remove a path outside MCP test workspace');
  }
  rmSync(target, { recursive: true, force: true });
}

test('MCP control plane submits, reads and cancels scoped jobs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nas-mcp-test-'));
  const input = join(root, 'input');
  const output = join(root, 'output');
  mkdirSync(input); mkdirSync(output);
  const source = join(input, 'source.txt');
  writeFileSync(source, 'MCP test');
  const config: Config = { stateDir: join(root, 'state'), readRoots: [input], writeRoots: [output], pollMs: 50, mcpServers: [] };
  const ledger = new Ledger(config.stateDir);
  const server = createNasMcpServer(ledger, new ExecutionPolicy(config));
  const client = new Client({ name: 'nas-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(),
      ['cancel_task', 'get_capabilities', 'get_result', 'get_status', 'list_tasks', 'submit_agent_task', 'submit_browser_task', 'submit_code_task', 'submit_command_task', 'submit_task']);
    const denied = await client.callTool({ name: 'submit_task', arguments: { kind: 'verify_file', source: join(root, 'outside.txt') } });
    assert.equal(denied.isError, true);
    assert.equal(ledger.list().length, 0);
    const submitted = await client.callTool({ name: 'submit_task', arguments: { kind: 'verify_file', source } });
    assert.equal(submitted.isError, undefined);
    const id = JSON.parse((submitted.content[0] as { text: string }).text).id as string;
    const status = await client.callTool({ name: 'get_status', arguments: { id } });
    assert.equal(JSON.parse((status.content[0] as { text: string }).text).status, 'queued');
    const cancelled = await client.callTool({ name: 'cancel_task', arguments: { id } });
    assert.equal(JSON.parse((cancelled.content[0] as { text: string }).text).cancelled, true);
    assert.equal(ledger.get(id)?.status, 'cancelled');
    ledger.submit({ kind: 'agent_task', source: root, engine: 'codex', prompt: 'private prompt' });
    const listed = await client.callTool({ name: 'list_tasks', arguments: {} });
    assert.equal(JSON.stringify(listed).includes('private prompt'), false);
    const browserJob = await client.callTool({ name: 'submit_browser_task', arguments: { url: 'https://example.com/', steps: [] } });
    assert.equal(browserJob.isError, undefined);
    assert.equal(ledger.list().some((job) => job.kind === 'browser_task'), true);
  } finally {
    await client.close();
    await server.close();
    ledger.close();
    cleanup(root);
  }
});

test('MCP hub permits only configured advertised tools over stdio', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nas-mcp-hub-test-'));
  const input = join(root, 'input');
  const output = join(root, 'output');
  mkdirSync(input); mkdirSync(output);
  const configPath = join(root, 'config.json');
  const serverFile = resolve('dist/src/cli.js');
  const server = {
    name: 'local-nas', transport: 'stdio' as const,
    command: process.execPath, args: [serverFile, 'mcp-server', '--config', configPath],
    allowedTools: ['get_status'], envAllowlist: [],
  };
  writeFileSync(configPath, JSON.stringify({ stateDir: join(root, 'state'), readRoots: [input], writeRoots: [output], pollMs: 50 }));
  const hub = new McpHub([server]);
  try {
    await assert.rejects(hub.callTool('local-nas', 'submit_task', {}), /not permitted/);
    const tools = await hub.listTools('local-nas') as { name: string }[];
    assert.deepEqual(tools.map((tool) => tool.name), ['get_status']);
    const result = await hub.callTool('local-nas', 'get_status', { id: '00000000-0000-4000-8000-000000000001' }) as { content: { text: string }[] };
    assert.equal(result.content[0]?.text, 'null');
    assert.equal(hub.describe()[0]?.connected, true, 'the host keeps the connection open between calls');
    // Server role: the hosted tools are re-exposed through the local control plane, and only there.
    const ledger = new Ledger(join(root, 'state2'));
    const policy = new ExecutionPolicy({ stateDir: join(root, 'state2'), readRoots: [input], writeRoots: [output], pollMs: 50, mcpServers: [] });
    const local = createNasMcpServer(ledger, policy, { hub });
    const remote = createNasMcpServer(ledger, policy, { hub, origin: 'remote' });
    const client = new Client({ name: 'hub-test', version: '1.0.0' });
    const remoteClient = new Client({ name: 'hub-remote-test', version: '1.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const [c, d] = InMemoryTransport.createLinkedPair();
    try {
      await local.connect(b); await client.connect(a);
      await remote.connect(d); await remoteClient.connect(c);
      const servers = JSON.parse(((await client.callTool({ name: 'hub_list_servers', arguments: {} })).content as { text: string }[])[0]!.text) as { name: string }[];
      assert.deepEqual(servers.map((entry) => entry.name), ['local-nas']);
      const proxied = await client.callTool({ name: 'hub_call_tool', arguments: { server: 'local-nas', tool: 'get_status', arguments: { id: '00000000-0000-4000-8000-000000000001' } } });
      assert.equal(proxied.isError, undefined);
      const denied = await client.callTool({ name: 'hub_call_tool', arguments: { server: 'local-nas', tool: 'submit_task', arguments: {} } });
      assert.equal(denied.isError, true);
      const remoteTools = (await remoteClient.listTools()).tools.map((entry) => entry.name);
      assert.equal(remoteTools.some((name) => name.startsWith('hub_') || name === 'submit_command_task'), false);
    } finally { await client.close(); await remoteClient.close(); await local.close(); await remote.close(); ledger.close(); }
  } finally { await hub.close(); cleanup(root); }
});

test('loopback MCP HTTP requires bearer token and serves a client', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nas-mcp-http-test-'));
  const input = join(root, 'input');
  const output = join(root, 'output');
  mkdirSync(input); mkdirSync(output);
  const config: Config = { stateDir: join(root, 'state'), readRoots: [input], writeRoots: [output], pollMs: 50, mcpServers: [], mcpHttpPort: 0 };
  const ledger = new Ledger(config.stateDir);
  const server = await startLocalMcpHttp(config, ledger, new ExecutionPolicy(config));
  const port = (server.address() as { port: number }).port;
  const url = `http://127.0.0.1:${port}/mcp`;
  const token = (await import('node:fs')).readFileSync(join(config.stateDir, 'mcp-local.token'), 'utf8');
  try {
    assert.equal((await fetch(url, { method: 'POST' })).status, 401);
    assert.equal((await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, origin: 'https://untrusted.example' } })).status, 403);
    const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
    const client = new Client({ name: 'http-test', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      fetch: (target, init) => fetch(target, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${token}` } }),
    });
    try {
      await client.connect(transport);
      assert.ok((await client.listTools()).tools.some((tool) => tool.name === 'get_status'));
    } finally { await client.close(); }
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    ledger.close();
    cleanup(root);
  }
});
