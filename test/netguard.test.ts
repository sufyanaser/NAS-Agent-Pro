import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertPublicUrl, isPrivateAddress } from '../src/netguard.js';

test('private, loopback, link-local and mapped addresses are recognised', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', 'fc00::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:c0a8:101', '64:ff9b::a00:1', 'not-an-ip']) {
    assert.equal(isPrivateAddress(address), true, address);
  }
  for (const address of ['1.1.1.1', '8.8.8.8', '93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '::ffff:808:808']) {
    assert.equal(isPrivateAddress(address), false, address);
  }
});

test('URL guard blocks internal targets, DNS answers that point inside, and unsupported schemes', async () => {
  const closed = { allowPrivate: false, allowedHosts: [] as string[], resolve: async (host: string) => host === 'rebind.example.com' ? ['93.184.216.34', '10.0.0.5'] : ['93.184.216.34'] };
  await assertPublicUrl(new URL('https://example.com/a'), closed);
  for (const target of ['http://127.0.0.1:4395/mcp', 'http://localhost/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/', 'http://router/', 'http://printer.local/', 'http://rebind.example.com/', 'http://2130706433/']) {
    await assert.rejects(assertPublicUrl(new URL(target), closed), /Blocked/, target);
  }
  await assert.rejects(assertPublicUrl(new URL('file:///C:/Windows/win.ini'), closed), /unsupported URL scheme/);
  await assert.rejects(assertPublicUrl(new URL('file:///C:/Windows/win.ini'), { ...closed, allowPrivate: true }), /unsupported URL scheme/);
  await assertPublicUrl(new URL('http://192.168.1.1/'), { ...closed, allowPrivate: true });
  await assertPublicUrl(new URL('http://nas.lan/'), { ...closed, allowedHosts: ['nas.lan'] });
  await assert.rejects(assertPublicUrl(new URL('http://other.lan/'), { ...closed, allowedHosts: ['nas.lan'] }), /Blocked/);
});
