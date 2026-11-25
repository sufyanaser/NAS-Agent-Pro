import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import type { DesktopHost } from '../src/desktop-host.js';
import { BrowserFacade } from '../src/interactive.js';
import type { McpHub } from '../src/mcp-hub.js';
import { openStore } from '../src/store.js';
import { Vision } from '../src/vision.js';

// A full-page screenshot of a very long page exceeds the browser's 5 s action limit (measured on en.wikipedia.org/wiki/Baghdad, PNG and JPEG
// alike). The tool then returns the visible part with a note instead of no picture, and asks the browser for JPEG (PNG took 3.3 s, JPEG 45 ms).
test('browser_screenshot asks for JPEG and falls back to the visible part when a full page cannot be captured', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nas-shot-test-'));
  const db = openStore(join(root, 'state'));
  const requests: Record<string, unknown>[] = [];
  let busy = 0;
  const timeout = { isError: true, content: [{ type: 'text', text: '### Error\nTimeoutError: Timeout 5000ms exceeded.' }] };
  const hub = {
    callTool: async (_server: string, tool: string, args: Record<string, unknown>) => {
      if (tool !== 'browser_take_screenshot') return { content: [{ type: 'text', text: 'ok' }] };
      requests.push(args);
      // As measured on a real long page (found from ChatGPT): the abandoned full-page capture keeps the page busy, so every capture
      // after it times out for a while. Only a capture taken before it succeeds.
      if (args.fullPage) { busy = 5; return timeout; }
      if (busy > 0) { busy -= 1; return timeout; }
      return { content: [{ type: 'image', data: 'QUJD', mimeType: 'image/jpeg' }] };
    },
  } as unknown as McpHub;
  const host = {
    request: async (action: string) => {
      if (action === 'external') return { id: 'abcdef012345', width: 1280, height: 720 };
      if (action === 'fit') return { mime: 'image/jpeg', data: 'QUJD', width: 1280, height: 720, scale: 1, quality: 85, chars: 4, overBudget: false, region: [] };
      throw new Error(`unexpected ${action}`);
    },
  } as unknown as DesktopHost;
  const server = new McpServer({ name: 'shot-test', version: '1.0.0' });
  new BrowserFacade(hub, db, 'playwright', new Vision(host)).register(server, 'remote');
  const client = new Client({ name: 'shot-test-client', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  try {
    const reply = await client.callTool({ name: 'browser_screenshot', arguments: { fullPage: true } }) as { content: { type: string; text?: string }[]; isError?: boolean };
    assert.equal(reply.isError, undefined, 'the answer is not an error');
    assert.ok(reply.content.some((block) => block.type === 'image'), 'a picture of the visible part comes back');
    assert.match(reply.content.find((block) => block.type === 'text')?.text ?? '', /"fullPage":"not captured".*PageDown/);
    assert.deepEqual(requests.map((r) => [r.type, r.fullPage === true]), [['jpeg', false], ['jpeg', true]], 'the visible part is taken first, while the page is free');
    busy = 0;
    const plain = await client.callTool({ name: 'browser_screenshot', arguments: {} }) as { content: { type: string; text?: string }[] };
    assert.ok(!JSON.stringify(plain.content).includes('not captured'), 'an ordinary screenshot carries no fallback note');
  } finally { await client.close(); db.close(); rmSync(root, { recursive: true, force: true }); }
});
