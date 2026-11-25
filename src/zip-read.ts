import { crc32, inflateRawSync } from 'node:zlib';

/**
 * A minimal, defensive reader for ordinary .zip archives (stored and deflated entries), used to import skills without a dependency.
 * It reads the central directory, refuses what it does not understand (ZIP64, encryption, other compression methods, symbolic
 * links, absolute or parent-relative names, duplicates) and bounds the work: number of entries, size of each file and of the whole
 * archive after inflation, with the CRC of every file checked. Directory entries are skipped; names are returned with forward slashes.
 */

export interface ZipLimits { maxEntries: number; maxFileBytes: number; maxTotalBytes: number }
export interface ZipEntry { name: string; data: Buffer }

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

export function readZip(archive: Buffer, limits: ZipLimits): ZipEntry[] {
  // The end-of-central-directory record is in the last 64 KiB + 22 bytes (the comment can be up to 65535 bytes).
  let eocd = -1;
  for (let i = archive.length - 22; i >= Math.max(0, archive.length - 22 - 0xffff); i -= 1) {
    if (archive.readUInt32LE(i) === EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a zip archive (no end of central directory)');
  const disk = archive.readUInt16LE(eocd + 4);
  const count = archive.readUInt16LE(eocd + 10);
  const size = archive.readUInt32LE(eocd + 12);
  const offset = archive.readUInt32LE(eocd + 16);
  if (disk !== 0) throw new Error('Multi-part zip archives are not supported');
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) throw new Error('ZIP64 archives are not supported');
  if (count > limits.maxEntries) throw new Error(`The archive has more than ${limits.maxEntries} entries`);
  if (offset + size > eocd) throw new Error('Corrupt zip archive (central directory out of range)');
  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let total = 0;
  let at = offset;
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > archive.length || archive.readUInt32LE(at) !== CENTRAL) throw new Error('Corrupt zip archive (central directory entry)');
    const madeBy = archive.readUInt16LE(at + 4) >> 8;
    const flags = archive.readUInt16LE(at + 8);
    const method = archive.readUInt16LE(at + 10);
    const crc = archive.readUInt32LE(at + 16);
    const compressed = archive.readUInt32LE(at + 20);
    const uncompressed = archive.readUInt32LE(at + 24);
    const nameLength = archive.readUInt16LE(at + 28);
    const extraLength = archive.readUInt16LE(at + 30);
    const commentLength = archive.readUInt16LE(at + 32);
    const external = archive.readUInt32LE(at + 38);
    const localOffset = archive.readUInt32LE(at + 42);
    const rawName = archive.subarray(at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    // Bit 11 marks UTF-8 names; older tools write CP437, which is ASCII for ordinary names. Non-ASCII without the flag is refused.
    const name = (flags & 0x800) || rawName.every((byte) => byte < 0x80) ? rawName.toString('utf8') : undefined;
    if (name === undefined) throw new Error('An entry name is not UTF-8 encoded');
    if (flags & 0x1) throw new Error(`Encrypted entries are not supported (${name})`);
    if (compressed === 0xffffffff || uncompressed === 0xffffffff) throw new Error('ZIP64 archives are not supported');
    const unixMode = madeBy === 3 ? external >>> 16 : 0;
    if ((unixMode & 0o170000) === 0o120000) throw new Error(`Symbolic links are not accepted in an archive (${name})`);
    const normalized = name.replace(/\\/g, '/');
    if (normalized.endsWith('/')) continue;
    if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || normalized.split('/').some((part) => part === '..' || part === '.' || part === '')) {
      throw new Error(`Unsafe path in the archive: ${name}`);
    }
    const key = normalized.toLowerCase();
    if (seen.has(key)) throw new Error(`Duplicate entry in the archive: ${name}`);
    seen.add(key);
    if (method !== 0 && method !== 8) throw new Error(`Unsupported compression method ${method} (${name})`);
    if (uncompressed > limits.maxFileBytes) throw new Error(`${name} is larger than ${limits.maxFileBytes} bytes`);
    total += uncompressed;
    if (total > limits.maxTotalBytes) throw new Error(`The archive unpacks to more than ${limits.maxTotalBytes} bytes`);
    if (localOffset + 30 > archive.length || archive.readUInt32LE(localOffset) !== LOCAL) throw new Error(`Corrupt zip archive (local header of ${name})`);
    const dataStart = localOffset + 30 + archive.readUInt16LE(localOffset + 26) + archive.readUInt16LE(localOffset + 28);
    if (dataStart + compressed > archive.length) throw new Error(`Corrupt zip archive (data of ${name})`);
    const raw = archive.subarray(dataStart, dataStart + compressed);
    let data: Buffer;
    if (method === 0) data = Buffer.from(raw);
    else {
      try { data = inflateRawSync(raw, { maxOutputLength: Math.max(1, uncompressed) }); }
      catch (error) { throw new Error(`Cannot inflate ${name}: ${error instanceof Error ? error.message : String(error)}`); }
    }
    if (data.length !== uncompressed) throw new Error(`Size mismatch for ${name}`);
    if ((crc32(data) >>> 0) !== crc) throw new Error(`CRC mismatch for ${name}`);
    entries.push({ name: normalized, data });
  }
  return entries;
}

/** A zip archive with stored (uncompressed) entries, for tests and for nothing else. */
export function writeStoredZip(files: { name: string; data: Buffer | string; mode?: number }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8');
    const name = Buffer.from(file.name, 'utf8');
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL, 0); central.writeUInt16LE(file.mode ? (3 << 8) | 20 : 20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x800, 8);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(file.mode ? (file.mode << 16) >>> 0 : 0, 38); central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(EOCD, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
