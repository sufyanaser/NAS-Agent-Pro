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
      ['cancel_task', 'get_result', 'get_status', 'list_tasks', 'submit_task']);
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
  } finally { cleanup(root); }
});
