import assert from 'node:assert/strict';
import { test } from 'node:test';
import { standardMcpHeaders } from '../src/relay-client.js';

// MCP revision 2026-07-28 (sent by ChatGPT) requires Mcp-Method and, for some methods, Mcp-Name to mirror the body.
test('standard MCP headers are rebuilt from the JSON-RPC body', () => {
  assert.deepEqual(standardMcpHeaders('{"jsonrpc":"2.0","id":"d","method":"server/discover","params":{}}'), { 'mcp-method': 'server/discover' });
  assert.deepEqual(standardMcpHeaders('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_capabilities","arguments":{}}}'),
    { 'mcp-method': 'tools/call', 'mcp-name': 'get_capabilities' });
  assert.deepEqual(standardMcpHeaders('{"jsonrpc":"2.0","id":2,"method":"resources/read","params":{"uri":"file:///a b"}}'),
    { 'mcp-method': 'resources/read', 'mcp-name': 'file:///a b' });
  assert.deepEqual(standardMcpHeaders('{"jsonrpc":"2.0","id":3,"method":"tools/list"}'), { 'mcp-method': 'tools/list' });
});

test('non-ASCII names use the Base64 sentinel and unusable bodies add nothing', () => {
  const headers = standardMcpHeaders('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"عربي"}}');
  assert.equal(headers['mcp-name'], `=?base64?${Buffer.from('عربي', 'utf8').toString('base64')}?=`);
  assert.deepEqual(standardMcpHeaders('not json'), {});
  assert.deepEqual(standardMcpHeaders('[{"method":"tools/list"}]'), {});
  assert.deepEqual(standardMcpHeaders('{"method":123}'), {});
  assert.deepEqual(standardMcpHeaders(`{"method":"${'x'.repeat(300)}"}`), {});
  // A name field on a method that does not mirror one is ignored; a prototype key is not treated as a table entry.
  assert.deepEqual(standardMcpHeaders('{"method":"constructor","params":{"name":"a"}}'), { 'mcp-method': 'constructor' });
  assert.deepEqual(standardMcpHeaders('{"method":"tools/call","params":{"name":5}}'), { 'mcp-method': 'tools/call' });
});
