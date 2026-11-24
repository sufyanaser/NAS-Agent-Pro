import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

function privateV4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && b === 0 && parts[2] === 0) || (a === 198 && (b === 18 || b === 19));
}

/** True for loopback, private, link-local, carrier-grade NAT, multicast and other non-public addresses. */
export function isPrivateAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '').toLowerCase().split('%')[0] ?? '';
  const family = isIP(ip);
  if (family === 4) return privateV4(ip);
  if (family !== 6) return true;
  if (ip === '::' || ip === '::1') return true;
  const mapped = /^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) return privateV4(mapped[1]!);
  const hexMapped = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);
  if (hexMapped) {
    const high = parseInt(hexMapped[1]!, 16);
    const low = parseInt(hexMapped[2]!, 16);
    return privateV4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  const first = parseInt(ip.split(':')[0] || '0', 16);
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
}

export interface NetGuardOptions {
  allowPrivate: boolean;
  allowedHosts: string[];
  resolve?: (host: string) => Promise<string[]>;
}

const systemResolve = async (host: string): Promise<string[]> =>
  (await lookup(host, { all: true, verbatim: true })).map((entry) => entry.address);

/** Rejects URLs whose host is, or resolves to, a non-public address unless the options allow it. */
export async function assertPublicUrl(url: URL, options: NetGuardOptions): Promise<void> {
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) throw new Error('Blocked: unsupported URL scheme');
  if (options.allowPrivate) return;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (options.allowedHosts.includes(host)) return;
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new Error(`Blocked: ${host} is not a public address`);
    return;
  }
  if (host === 'localhost' || /\.(localhost|local|internal|lan|home|intranet|corp)$/.test(host) || !host.includes('.')) {
    throw new Error(`Blocked: ${host} is an internal host name`);
  }
  const addresses = await (options.resolve ?? systemResolve)(host);
  if (addresses.length === 0) throw new Error(`Blocked: ${host} did not resolve`);
  if (addresses.some((address) => isPrivateAddress(address))) throw new Error(`Blocked: ${host} resolves to a non-public address`);
}
