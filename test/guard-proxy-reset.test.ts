import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:net';
import { test } from 'node:test';
import { startGuardProxy } from '../src/guard-proxy.js';

/**
 * Root cause of the intermittent `read ECONNRESET` in browser.test and security-hardening: Edge closes its sockets abruptly (RST) when a task ends.
 * A CONNECT socket had no 'error' listener until the host had been looked up, so a reset in that window was an uncaught exception
 * that node:test charged to whichever test happened to be running.
 */
test('a browser that resets its CONNECT socket while the host is still being vetted does not crash the proxy', async () => {
  const uncaught: unknown[] = [];
  const onUncaught = (error: unknown): void => { uncaught.push(error); };
  process.on('uncaughtException', onUncaught);
  let open!: () => void;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  let lookupStarted!: () => void;
  const started = new Promise<void>((resolve) => { lookupStarted = resolve; });
  const proxy = await startGuardProxy({ allowPrivate: false, allowedHosts: [], resolve: async () => { lookupStarted(); await gate; return ['93.184.216.34']; } });
  try {
    const client = connect(proxy.port, '127.0.0.1');
    client.on('error', () => undefined);
    await once(client, 'connect');
    client.write('CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n');
    await started; // the proxy now waits for the lookup with the CONNECT socket in hand
    client.resetAndDestroy(); // what Edge does when the task is over
    await new Promise((resolve) => setTimeout(resolve, 150)); // the reset reaches the proxy's socket while the lookup is still open
    open();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(uncaught.map(String), [], 'a reset socket must never become an uncaught exception');
  } finally {
    open();
    process.off('uncaughtException', onUncaught);
    await proxy.close();
  }
});
