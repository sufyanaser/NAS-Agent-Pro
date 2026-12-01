import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAliasArgument } from '../src/relay-alias.js';

test('remote-alias: status, clear and a device id are understood; anything else is refused before the network is touched', () => {
  assert.deepEqual(parseAliasArgument('status'), { action: 'status' });
  assert.deepEqual(parseAliasArgument('clear'), { action: 'set', deviceId: null });
  const id = 'be653c22d856d2a1afedf396fe382671';
  assert.deepEqual(parseAliasArgument(id), { action: 'set', deviceId: id });
  assert.deepEqual(parseAliasArgument(id.toUpperCase()), { action: 'set', deviceId: id });
  for (const bad of [undefined, '', 'owner', 'zz', `${id}0`, id.slice(1)]) assert.throws(() => parseAliasArgument(bad), /remote-alias/);
});
