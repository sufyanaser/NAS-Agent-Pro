// Unit checks of relay/src/device-auth.ts, run by Node directly on the TypeScript source (Node 24 strips the types). No Worker needed.
import { generateKeyPairSync, sign } from 'node:crypto';
import process from 'node:process';

const { console, Request } = globalThis;
const auth = await import('../src/device-auth.ts');
const results = [];
const check = (name, pass, detail = '') => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).slice(0, 160)})` : ''}`); };

// ---- the network a rate limit counts ----
const same = (a, b) => auth.networkOf(a) === auth.networkOf(b);
check('an IPv4 address is its own network', auth.networkOf('203.0.113.7') === '203.0.113.7' && !same('203.0.113.7', '203.0.113.8'));
check('IPv6 addresses in one /64 are one network', same('2001:db8:1:2::1', '2001:db8:1:2:ffff:ffff:ffff:ffff') && same('2001:db8:1:2:a:b:c:d', '2001:0db8:0001:0002::9'), auth.networkOf('2001:db8:1:2::1'));
check('IPv6 addresses in different /64s are different networks', !same('2001:db8:1:2::1', '2001:db8:1:3::1'));
check('a compressed address expands before it is cut', auth.networkOf('2001:db8::1') === '2001:db8:0:0::/64' && auth.networkOf('::1') === '0:0:0:0::/64', auth.networkOf('2001:db8::1'));
check('an IPv4-mapped address counts as its IPv4 address', auth.networkOf('::ffff:203.0.113.7') === '203.0.113.7');
check('case and padding do not make a new network', same('2001:DB8:0001:0002::1', '2001:db8:1:2::2'));

// ---- signatures ----
const pair = generateKeyPairSync('ed25519');
const publicKey = pair.publicKey.export({ format: 'jwk' }).x;
const signText = (text, key = pair.privateKey) => sign(null, Buffer.from(text, 'utf8'), key).toString('base64url');
const text = auth.requestText('https://relay.example', 'post', '/device/approve', 'a'.repeat(32), '1700000000000', 'b'.repeat(32), 'c'.repeat(64));
check('the request text upper-cases the method and has eight lines', text.split('\n').length === 8 && text.includes('\nPOST\n'));
check('a signature by the key verifies', await auth.verifySignature(publicKey, text, signText(text)));
check('a signature over other text does not', !(await auth.verifySignature(publicKey, `${text}x`, signText(text))));
check('a signature by another key does not', !(await auth.verifySignature(publicKey, text, signText(text, generateKeyPairSync('ed25519').privateKey))));
check('malformed keys and signatures are refused without throwing', !(await auth.verifySignature('short', text, signText(text))) && !(await auth.verifySignature(publicKey, text, 'short')));
check('the device id is 32 hex characters of the key hash', /^[a-f0-9]{32}$/.test(await auth.deviceIdOf(publicKey)));

// ---- reading the four signed values ----
const headers = { 'x-nas-device': 'a'.repeat(32), 'x-nas-timestamp': '1700000000000', 'x-nas-nonce': 'b'.repeat(32), 'x-nas-signature': 'S'.repeat(86) };
check('headers are read', auth.readAssertion(new Request('https://r.example/device/status', { headers }))?.deviceId === 'a'.repeat(32));
check('a missing value means no assertion', auth.readAssertion(new Request('https://r.example/x', { headers: { ...headers, 'x-nas-nonce': '' } })) === null);
check('a malformed device id means no assertion', auth.readAssertion(new Request('https://r.example/x', { headers: { ...headers, 'x-nas-device': 'owner' } })) === null);
const protocols = ['nas-agent.v2', `d.${'a'.repeat(32)}`, 't.1700000000000', `n.${'b'.repeat(32)}`, `s.${'S'.repeat(86)}`].join(', ');
check('subprotocol entries are read', auth.readAssertion(new Request('https://r.example/device', { headers: { 'sec-websocket-protocol': protocols } }))?.nonce === 'b'.repeat(32));
check('v1 subprotocols carry no assertion', auth.readAssertion(new Request('https://r.example/device', { headers: { 'sec-websocket-protocol': `nas-agent.v1, token.${'f'.repeat(64)}` } })) === null);
check('the clock window is two minutes each way', auth.withinClock('1700000000000', 1700000000000 + 119_000) && !auth.withinClock('1700000000000', 1700000000000 + 121_000) && !auth.withinClock('1700000000000', 1700000000000 - 121_000));

const failed = results.filter((pass) => !pass).length;
console.log(`SUMMARY pass=${results.length - failed} fail=${failed}`);
process.exit(failed === 0 ? 0 : 1);
