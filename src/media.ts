import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { assertPublicUrl } from './netguard.js';
import { SAFE_ENV } from './terminal.js';

/**
 * Media collection for a task folder: pictures and plain media files are downloaded directly, pages that carry a video go through the
 * yt-dlp already installed on the PC (with its FFmpeg), every file is hashed and probed, and the outcome of every address is listed.
 *
 * The owner's continuity rule applies inside one call: an address that fails is recorded with its original error and the next one is
 * tried; nothing is retried without limit. Limits: public http(s) addresses only (each redirect is checked), media types only (no
 * programs or archives), a size ceiling per file, and files go only into the folder the caller was allowed to write to.
 */

export interface MediaRequest { url: string; kind?: 'auto' | 'video' | 'image'; name?: string }
export interface MediaProbe { durationSeconds?: number; width?: number; height?: number; videoCodec?: string; audioCodec?: string; format?: string }
export interface MediaItem {
  url: string; status: 'COMPLETED' | 'FAILED'; kind?: 'image' | 'video' | 'audio' | 'document'; via?: 'direct' | 'yt-dlp';
  file?: string; bytes?: number; sha256?: string; contentType?: string; probe?: MediaProbe | null; error?: string; tried?: string[];
}
export interface MediaOutcome { state: 'COMPLETED' | 'PARTIAL' | 'FAILED'; completed: number; failed: number; folder: string; manifest: string; tools: { ytDlp: boolean; ffprobe: boolean }; items: MediaItem[] }
export interface MediaOptions {
  /** Tests only: lets a loopback server stand in for the web. */
  allowPrivate?: boolean;
  /** Ceiling for one directly downloaded file. */
  maxBytes?: number;
  /** Ceiling for one video through yt-dlp, in megabytes. */
  maxVideoMegabytes?: number;
  maxHeight?: number;
  itemTimeoutMs?: number;
  onProgress?: (line: string) => void;
}

export const MEDIA_MAX_ITEMS = 20;
const TYPES: Record<string, { ext: string; kind: NonNullable<MediaItem['kind']> }> = {
  'image/jpeg': { ext: '.jpg', kind: 'image' }, 'image/png': { ext: '.png', kind: 'image' }, 'image/webp': { ext: '.webp', kind: 'image' }, 'image/gif': { ext: '.gif', kind: 'image' },
  'image/avif': { ext: '.avif', kind: 'image' }, 'image/svg+xml': { ext: '.svg', kind: 'image' }, 'image/tiff': { ext: '.tif', kind: 'image' }, 'image/bmp': { ext: '.bmp', kind: 'image' },
  'video/mp4': { ext: '.mp4', kind: 'video' }, 'video/webm': { ext: '.webm', kind: 'video' }, 'video/quicktime': { ext: '.mov', kind: 'video' }, 'video/x-matroska': { ext: '.mkv', kind: 'video' },
  'audio/mpeg': { ext: '.mp3', kind: 'audio' }, 'audio/mp4': { ext: '.m4a', kind: 'audio' }, 'audio/wav': { ext: '.wav', kind: 'audio' }, 'audio/x-wav': { ext: '.wav', kind: 'audio' },
  'audio/ogg': { ext: '.ogg', kind: 'audio' }, 'audio/flac': { ext: '.flac', kind: 'audio' }, 'audio/aac': { ext: '.aac', kind: 'audio' },
  'application/pdf': { ext: '.pdf', kind: 'document' },
};
const BY_EXT = new Map(Object.values(TYPES).map((entry) => [entry.ext, entry.kind] as const));
BY_EXT.set('.jpeg', 'image');
const RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** A file name taken from the web, made safe for Windows. Arabic and other letters are kept. */
export function safeFileName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  let name = raw.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().replace(/^[.\s]+|[.\s]+$/g, '');
  if (name === '') return 'media';
  if (RESERVED.test(name)) name = `_${name}`;
  if (name.length > 120) { const ext = extname(name).slice(0, 10); name = name.slice(0, 120 - ext.length) + ext; }
  return name;
}

/** A name that does not exist yet in the folder: name, then name-2, name-3. */
function freeName(folder: string, name: string): string {
  if (!existsSync(join(folder, name))) return name;
  const ext = extname(name); const stem = name.slice(0, name.length - ext.length);
  for (let n = 2; n < 1_000; n += 1) { const next = `${stem}-${n}${ext}`; if (!existsSync(join(folder, next))) return next; }
  throw new Error('Too many files with the same name');
}

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && SAFE_ENV.includes(key.toUpperCase())) env[key] = value;
  return env;
}

/** Where a program is on this PC (the first answer of where.exe), or undefined. */
export function findProgram(name: string): Promise<string | undefined> {
  if (process.platform !== 'win32') return Promise.resolve(undefined);
  return new Promise((done) => {
    execFile('where.exe', [name], { windowsHide: true, timeout: 10_000, env: childEnv() }, (error, stdout) => {
      const first = error ? undefined : String(stdout).split(/\r?\n/).map((line) => line.trim()).find((line) => line.toLowerCase().endsWith('.exe'));
      done(first && existsSync(first) ? first : undefined);
    });
  });
}

function hashFile(path: string): Promise<string> {
  return new Promise((done, fail) => {
    const hash = createHash('sha256');
    createReadStream(path).on('data', (chunk) => hash.update(chunk)).on('error', fail).on('end', () => done(hash.digest('hex')));
  });
}

function probe(ffprobe: string | undefined, path: string): Promise<MediaProbe | null> {
  if (!ffprobe) return Promise.resolve(null);
  return new Promise((done) => {
    execFile(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path], { windowsHide: true, timeout: 30_000, maxBuffer: 4_000_000, env: childEnv() }, (error, stdout) => {
      if (error) { done(null); return; }
      try {
        const data = JSON.parse(String(stdout)) as { format?: { duration?: string; format_name?: string }; streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number }[] };
        const video = data.streams?.find((stream) => stream.codec_type === 'video');
        const audio = data.streams?.find((stream) => stream.codec_type === 'audio');
        const duration = Number(data.format?.duration);
        done({ ...(Number.isFinite(duration) && duration > 0 ? { durationSeconds: Math.round(duration * 100) / 100 } : {}), ...(video?.width ? { width: video.width, height: video.height } : {}),
          ...(video?.codec_name ? { videoCodec: video.codec_name } : {}), ...(audio?.codec_name ? { audioCodec: audio.codec_name } : {}), ...(data.format?.format_name ? { format: data.format.format_name } : {}) });
      } catch { done(null); }
    });
  });
}

interface Context { folder: string; options: MediaOptions; signal: AbortSignal; ytDlp?: string; ffprobe?: string; ffmpegDir?: string }

/** GET with every hop checked against the address rules. Returns the final response, not yet read. */
async function open(raw: string, context: Context, signal: AbortSignal): Promise<Response> {
  let url = new URL(raw);
  for (let hop = 0; hop < 6; hop += 1) {
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Only plain http(s) addresses without credentials are accepted');
    await assertPublicUrl(url, { allowPrivate: context.options.allowPrivate === true, allowedHosts: [] });
    const response = await fetch(url, { redirect: 'manual', signal, headers: { 'user-agent': AGENT, accept: '*/*' } });
    const next = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
    if (!next) return response;
    await response.body?.cancel().catch(() => undefined);
    url = new URL(next, url);
  }
  throw new Error('Too many redirects');
}

/** Saves a response body under a size ceiling: written as .part, hashed on the way, renamed when whole. */
async function save(response: Response, context: Context, name: string): Promise<{ file: string; bytes: number; sha256: string }> {
  const limit = context.options.maxBytes ?? 300_000_000;
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) { await response.body?.cancel().catch(() => undefined); throw new Error(`The file is larger than the ${limit} byte limit (${declared} bytes)`); }
  if (!response.body) throw new Error('The server sent no content');
  const file = freeName(context.folder, name);
  const part = join(context.folder, `${file}.part`);
  const out = createWriteStream(part);
  const hash = createHash('sha256');
  let bytes = 0;
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      bytes += chunk.byteLength;
      if (bytes > limit) throw new Error(`The file is larger than the ${limit} byte limit`);
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise<void>((done) => out.once('drain', () => done()));
    }
    await new Promise<void>((done, fail) => { out.once('error', fail); out.end(() => done()); });
    if (bytes === 0) throw new Error('The server sent an empty file');
    renameSync(part, join(context.folder, file));
    return { file, bytes, sha256: hash.digest('hex') };
  } catch (error) {
    out.destroy();
    await new Promise((done) => setTimeout(done, 20));
    rmSync(part, { force: true });
    throw error;
  }
}

/** A page that carries a video: the installed yt-dlp downloads it into the folder and prints where the file ended up. */
function viaYtDlp(url: string, context: Context, signal: AbortSignal): Promise<string> {
  const program = context.ytDlp;
  if (!program) return Promise.reject(new Error('yt-dlp was not found on this PC (where.exe yt-dlp)'));
  const before = new Set(readdirSync(context.folder));
  const height = context.options.maxHeight ?? 1080;
  const args = ['--no-playlist', '--no-progress', '--no-warnings', '--windows-filenames', '--encoding', 'utf-8', '--no-overwrites', '--socket-timeout', '30', '--retries', '3',
    '--max-filesize', `${context.options.maxVideoMegabytes ?? 2_000}M`, // H.264 with AAC first: it opens in every editor (Resolve, Premiere) without a transcode; whatever the site has otherwise.
    '-f', `bv*[vcodec^=avc1][height<=${height}]+ba[acodec^=mp4a]/b[vcodec^=avc1][height<=${height}]/bv*[height<=${height}]+ba/b[height<=${height}]/b`, '--merge-output-format', 'mp4',
    ...(context.ffmpegDir ? ['--ffmpeg-location', context.ffmpegDir] : []), '-P', context.folder, '-o', '%(title).60B [%(id)s].%(ext)s', '--print', 'after_move:filepath', '--no-simulate', '--', url];
  return new Promise((done, fail) => {
    const child = spawn(program, args, { cwd: context.folder, env: { ...childEnv(), PYTHONIOENCODING: 'utf-8' }, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { out = (out + chunk).slice(-8_000); });
    child.stderr.on('data', (chunk: string) => { err = (err + chunk).slice(-8_000); });
    const stop = (): void => { child.kill(); };
    signal.addEventListener('abort', stop, { once: true });
    child.once('error', (error) => { signal.removeEventListener('abort', stop); fail(error); });
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) { fail(new Error('Cancelled or timed out')); return; }
      const printed = out.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).pop();
      // The printed path is trusted only when it is a file in the folder; otherwise the newest file that was not there before is taken.
      let file = printed && dirname(printed).toLowerCase() === context.folder.toLowerCase() && existsSync(printed) ? basename(printed) : undefined;
      if (!file) {
        file = readdirSync(context.folder).filter((name) => !before.has(name) && !name.endsWith('.part') && !name.endsWith('.ytdl'))
          .map((name) => ({ name, at: statSync(join(context.folder, name)).mtimeMs })).sort((a, b) => b.at - a.at)[0]?.name;
      }
      if (code === 0 && file) { done(file); return; }
      const reason = err.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.startsWith('ERROR')).pop() ?? err.trim().split(/\r?\n/).pop() ?? '';
      fail(new Error(`yt-dlp exit ${code ?? 'none'}: ${reason.slice(0, 500) || 'no file was produced (it may be larger than the size limit)'}`));
    });
  });
}

async function one(request: MediaRequest, context: Context): Promise<MediaItem> {
  const item: MediaItem = { url: request.url, status: 'FAILED' };
  const tried: string[] = [];
  const timeout = AbortSignal.timeout(context.options.itemTimeoutMs ?? 20 * 60_000);
  const signal = AbortSignal.any([context.signal, timeout]);
  const finish = async (file: string, via: 'direct' | 'yt-dlp', known?: { bytes: number; sha256: string }, kind?: MediaItem['kind']): Promise<MediaItem> => {
    const path = join(context.folder, file);
    const probed = await probe(context.ffprobe, path);
    return { url: request.url, status: 'COMPLETED', kind: kind ?? BY_EXT.get(extname(file).toLowerCase()) ?? 'video', via, file, bytes: known?.bytes ?? statSync(path).size,
      sha256: known?.sha256 ?? await hashFile(path), ...(item.contentType ? { contentType: item.contentType } : {}), probe: probed, ...(tried.length > 0 ? { tried } : {}) };
  };
  try {
    let parsed: URL;
    try { parsed = new URL(request.url); } catch { throw new Error('Not a valid address'); }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only http(s) addresses are accepted');
    const urlExt = extname(parsed.pathname).toLowerCase();
    const looksLikeFile = BY_EXT.has(urlExt);

    if (request.kind !== 'video') {
      let direct: string | undefined;
      try {
        const response = await open(request.url, context, signal);
        const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
        item.contentType = type;
        if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw new Error(`HTTP ${response.status} ${response.statusText}`.trim()); }
        const known = TYPES[type] ?? (type === 'application/octet-stream' || type === 'binary/octet-stream' || type === '' ? (looksLikeFile ? { ext: urlExt, kind: BY_EXT.get(urlExt)! } : undefined) : undefined);
        if (known) {
          const stem = safeFileName(request.name ?? decodeURIComponent(basename(parsed.pathname)).replace(/\.[a-z0-9]{2,5}$/i, ''));
          const saved = await save(response, context, safeFileName(stem.toLowerCase().endsWith(known.ext) ? stem : `${stem}${known.ext}`));
          return await finish(saved.file, 'direct', saved, known.kind);
        }
        await response.body?.cancel().catch(() => undefined);
        if (!type.startsWith('text/html') && !type.startsWith('application/xhtml')) throw new Error(`"${type || 'unknown'}" is not a media type (pictures, video, audio and PDF are accepted)`);
        if (request.kind === 'image') throw new Error('The address is a web page, not a picture; give the address of the picture itself');
      } catch (error) {
        direct = error instanceof Error ? error.message : String(error);
        // A file address, a refused type or an explicit picture ends here; a page that refused a plain request may still be readable by yt-dlp.
        if (looksLikeFile || request.kind === 'image' || /not a media type|larger than|Only |Blocked|redirects/.test(direct) || signal.aborted) throw error;
        tried.push(`direct: ${direct}`);
      }
    }
    try { return await finish(await viaYtDlp(request.url, context, signal), 'yt-dlp'); } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(tried.length > 0 ? `${reason} (before that, ${tried.join('; ')})` : reason);
    }
  } catch (error) {
    item.error = (timeout.aborted ? 'Timed out: ' : '') + (error instanceof Error ? error.message : String(error));
    if (tried.length > 0) item.tried = tried;
    return item;
  }
}

/** Fetches every address into the folder, one after another, and writes a manifest of the outcome beside the files. */
export async function fetchMedia(requests: MediaRequest[], folder: string, signal: AbortSignal, options: MediaOptions = {}): Promise<MediaOutcome> {
  if (requests.length === 0 || requests.length > MEDIA_MAX_ITEMS) throw new Error(`Give 1 to ${MEDIA_MAX_ITEMS} addresses`);
  mkdirSync(folder, { recursive: true });
  const [ytDlp, ffprobe, ffmpeg] = await Promise.all([findProgram('yt-dlp'), findProgram('ffprobe'), findProgram('ffmpeg')]);
  const context: Context = { folder, options, signal, ytDlp, ffprobe, ...(ffmpeg ? { ffmpegDir: dirname(ffmpeg) } : {}) };
  const items: MediaItem[] = [];
  for (const [index, request] of requests.entries()) {
    if (signal.aborted) { items.push({ url: request.url, status: 'FAILED', error: 'Cancelled before it started' }); continue; }
    options.onProgress?.(`[${index + 1}/${requests.length}] ${request.url}`);
    const item = await one(request, context);
    items.push(item);
    options.onProgress?.(`[${index + 1}/${requests.length}] ${item.status}${item.file ? ` ${item.file} (${item.bytes} bytes)` : ` ${item.error ?? ''}`}`);
  }
  const completed = items.filter((item) => item.status === 'COMPLETED').length;
  const failed = items.length - completed;
  const manifest = freeName(folder, `media-fetch-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}.json`);
  const outcome: MediaOutcome = { state: failed === 0 ? 'COMPLETED' : completed === 0 ? 'FAILED' : 'PARTIAL', completed, failed, folder, manifest, tools: { ytDlp: Boolean(ytDlp), ffprobe: Boolean(ffprobe) }, items };
  writeFileSync(join(folder, manifest), JSON.stringify({ at: new Date().toISOString(), ...outcome }, null, 2));
  return outcome;
}
