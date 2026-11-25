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

function expandV6(ip: string): number[] | null {
  let addr = ip;
  const lastColon = addr.lastIndexOf(':');
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes('.')) {
    const v4 = addr.slice(lastColon + 1).split('.').map(Number);
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((v4[0]! << 8) | v4[1]!).toString(16);
    const lo = ((v4[2]! << 8) | v4[3]!).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const sides = addr.split('::');
  if (sides.length > 2) return null;
  const left = sides[0] ? sides[0].split(':').filter(Boolean) : [];
  const right = sides[1] ? sides[1].split(':').filter(Boolean) : [];
  const missing = 8 - left.length - right.length;
  if (sides.length === 1 && missing !== 0) return null;
  if (sides.length === 2 && missing < 1) return null;
  const parts = [...left, ...Array<string>(missing).fill('0'), ...right];
  return parts.map((part) => parseInt(part, 16));
}

function hextetsV4(h6: number, h7: number): string {
  return `${h6 >> 8}.${h6 & 255}.${h7 >> 8}.${h7 & 255}`;
}

/** True for loopback, private, link-local, carrier-grade NAT, multicast and other non-public addresses. */
export function isPrivateAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '').toLowerCase().split('%')[0] ?? '';
  const family = isIP(ip);
  if (family === 4) return privateV4(ip);
  if (family !== 6) return true;
  const h = expandV6(ip);
  if (!h) return true;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = h as [number, number, number, number, number, number, number, number];
  // Unspecified (::) and loopback (::1), plus deprecated IPv4-compatible IPv6 (::/96).
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    if (h6 === 0 && (h7 === 0 || h7 === 1)) return true;
    return privateV4(hextetsV4(h6, h7));
  }
  // IPv4-mapped (::ffff:0:0/96) and IPv4-translated (::ffff:0:0:0/96).
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && ((h4 === 0 && h5 === 0xffff) || (h4 === 0xffff && h5 === 0))) {
    return privateV4(hextetsV4(h6, h7));
  }
  // NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48).
  if (h0 === 0x0064 && h1 === 0xff9b) {
    if (h2 === 0x0001) return true;
    if (h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return privateV4(hextetsV4(h6, h7));
  }
  // Discard-only (100::/64), Teredo (2001::/32), 6to4 (2002::/16).
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return true;
  if (h0 === 0x2001 && h1 === 0) return true;
  if (h0 === 0x2002) return true;
  // ULA (fc00::/7), link-local (fe80::/10), deprecated site-local (fec0::/10), multicast (ff00::/8).
  return (h0 & 0xfe00) === 0xfc00 || (h0 & 0xffc0) === 0xfe80 || (h0 & 0xffc0) === 0xfec0 || (h0 & 0xff00) === 0xff00;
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
  await vetHost(url.hostname, options);
}

/**
 * Resolves a host once, applies the address rules to every answer, and returns the address to connect to.
 * Connecting to the returned address instead of the name is what closes DNS rebinding: no second lookup happens.
 */
export async function resolveVetted(hostname: string, options: NetGuardOptions): Promise<string> {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  await vetHost(host, options, true);
  if (isIP(host)) return host;
  const addresses = await (options.resolve ?? systemResolve)(host);
  const exempt = options.allowPrivate || options.allowedHosts.includes(host);
  const usable = exempt ? addresses : addresses.filter((address) => !isPrivateAddress(address));
  if (usable.length === 0 || (!exempt && usable.length !== addresses.length)) throw new Error(`Blocked: ${host} resolves to a non-public address`);
  return usable[0]!;
}

async function vetHost(hostname: string, options: NetGuardOptions, namesOnly = false): Promise<void> {
  if (options.allowPrivate) return;
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (options.allowedHosts.includes(host)) return;
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new Error(`Blocked: ${host} is not a public address`);
    return;
  }
  if (host === 'localhost' || /\.(localhost|local|internal|lan|home|intranet|corp)$/.test(host) || !host.includes('.')) {
    throw new Error(`Blocked: ${host} is an internal host name`);
  }
  if (namesOnly) return;
  const addresses = await (options.resolve ?? systemResolve)(host);
  if (addresses.length === 0) throw new Error(`Blocked: ${host} did not resolve`);
  if (addresses.some((address) => isPrivateAddress(address))) throw new Error(`Blocked: ${host} resolves to a non-public address`);
}
