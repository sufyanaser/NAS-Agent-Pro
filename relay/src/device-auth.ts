// Device authentication, protocol nas-agent.v2: every installed copy holds an Ed25519 key pair made on its own PC (src/device-identity.ts).
// The relay stores public keys only. A device proves itself by signing a text that names this relay, the request, a timestamp and a nonce,
// so a captured request cannot be replayed here or on another relay. Nothing in this file is a secret, and no key is shared between devices.

export const PROTOCOL_V2 = 'nas-agent.v2';
export const PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const DEVICE_ID = /^[a-f0-9]{32}$/;
const NONCE = /^[a-f0-9]{32}$/;
/** How far a request's timestamp may be from the relay's clock, and how long its nonce is remembered. */
export const CLOCK_SKEW_MS = 120_000;

export function fromBase64Url(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

const hex = (buffer: ArrayBuffer): string => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(value: string | Uint8Array): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', typeof value === 'string' ? new TextEncoder().encode(value) : value));
}

/** The id a public key enrolls under: nobody can claim an id without holding the key it was derived from. */
export const deviceIdOf = async (publicKey: string): Promise<string> => (await sha256Hex(fromBase64Url(publicKey))).slice(0, 32);

export const enrollText = (origin: string, nonce: string, publicKey: string): string => `${PROTOCOL_V2} enroll\n${origin}\n${nonce}\n${publicKey}`;
export const rotationText = (origin: string, deviceId: string, newPublicKey: string): string => `${PROTOCOL_V2} rotate\n${origin}\n${deviceId}\n${newPublicKey}`;
export const requestText = (origin: string, method: string, pathname: string, deviceId: string, timestamp: string, nonce: string, bodySha256: string): string =>
  `${PROTOCOL_V2} request\n${origin}\n${method.toUpperCase()}\n${pathname}\n${deviceId}\n${timestamp}\n${nonce}\n${bodySha256}`;

export async function verifySignature(publicKey: string, text: string, signature: string): Promise<boolean> {
  if (!PUBLIC_KEY.test(publicKey) || !SIGNATURE.test(signature)) return false;
  try {
    const key = await crypto.subtle.importKey('raw', fromBase64Url(publicKey), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, fromBase64Url(signature), new TextEncoder().encode(text));
  } catch { return false; }
}

export interface Assertion { deviceId: string; timestamp: string; nonce: string; signature: string }

/** The four signed values, from headers (HTTPS calls) or from subprotocol entries (the WebSocket, which cannot carry headers). */
export function readAssertion(request: Request): Assertion | null {
  let found: Partial<Assertion> = {
    deviceId: request.headers.get('x-nas-device') ?? undefined, timestamp: request.headers.get('x-nas-timestamp') ?? undefined,
    nonce: request.headers.get('x-nas-nonce') ?? undefined, signature: request.headers.get('x-nas-signature') ?? undefined,
  };
  if (!found.deviceId) {
    const offered = (request.headers.get('sec-websocket-protocol') ?? '').split(',').map((entry) => entry.trim());
    if (!offered.includes(PROTOCOL_V2)) return null;
    const pick = (prefix: string): string | undefined => offered.find((entry) => entry.startsWith(prefix))?.slice(prefix.length);
    found = { deviceId: pick('d.'), timestamp: pick('t.'), nonce: pick('n.'), signature: pick('s.') };
  }
  if (!DEVICE_ID.test(found.deviceId ?? '') || !/^\d{13}$/.test(found.timestamp ?? '') || !NONCE.test(found.nonce ?? '') || !SIGNATURE.test(found.signature ?? '')) return null;
  return found as Assertion;
}

export const withinClock = (timestamp: string, now: number = Date.now()): boolean => Math.abs(now - Number(timestamp)) <= CLOCK_SKEW_MS;

/**
 * The network a request came from, for rate limits: an IPv4 address as it is, an IPv6 address reduced to its /64. One subscriber
 * usually holds a whole /64, so counting single IPv6 addresses would give one person as many "sources" as they like.
 */
export function networkOf(address: string): string {
  const text = address.trim().toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (mapped) return mapped[1]!;
  if (!text.includes(':')) return text;
  const [head = '', tail = ''] = text.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = text.includes('::') ? [...left, ...new Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
