import type { DesktopHost } from './desktop-host.js';
import type { JobOrigin } from './types.js';

/**
 * Screen Vision: captures of displays, windows, regions and external images (browser screenshots), delivered under a size budget.
 * ChatGPT silently drops an image item that is too large (measured through the connector: 69,224 base64 characters arrived, 97,440 did not), so
 * every picture is fitted by the desktop host: lossless PNG when it fits, otherwise JPEG at falling quality, and only then smaller. A large capture
 * is also cut into tiles that can be fetched one by one at full detail.
 */

export type Rect = { x: number; y: number; width: number; height: number };
export type Block = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

/** Base64 characters per image. Remote stays under the measured ChatGPT ceiling with a margin; the PC's own clients get far more. */
export const IMAGE_BUDGET: Record<JobOrigin, number> = { remote: 66_000, local: 600_000 };
export const MIN_BUDGET = 8_000;
/** Target tile size in captured pixels: large enough to keep context, small enough to stay legible within the remote budget. */
export const TILE_TARGET = { width: 1280, height: 720 };
const TTL_MS = 5 * 60_000;
const MAX_CAPTURES = 12;

export interface Grid { cols: number; rows: number; tileWidth: number; tileHeight: number }

export function gridFor(width: number, height: number, target = TILE_TARGET): Grid {
  const cols = Math.max(1, Math.ceil(width / target.width));
  const rows = Math.max(1, Math.ceil(height / target.height));
  return { cols, rows, tileWidth: Math.ceil(width / cols), tileHeight: Math.ceil(height / rows) };
}

export function tileRect(grid: Grid, width: number, height: number, col: number, row: number): Rect {
  if (!Number.isInteger(col) || !Number.isInteger(row) || col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) {
    throw new Error(`There is no tile ${col},${row}; the grid is ${grid.cols} columns by ${grid.rows} rows (counted from 0)`);
  }
  const x = col * grid.tileWidth; const y = row * grid.tileHeight;
  return { x, y, width: Math.min(grid.tileWidth, width - x), height: Math.min(grid.tileHeight, height - y) };
}

/** A region of the capture, clipped to it; an empty overlap is an error rather than a silent empty picture. */
export function clipRegion(region: Rect, width: number, height: number): Rect {
  const x = Math.max(0, Math.floor(region.x)); const y = Math.max(0, Math.floor(region.y));
  const right = Math.min(width, Math.ceil(region.x + region.width)); const bottom = Math.min(height, Math.ceil(region.y + region.height));
  if (right - x < 1 || bottom - y < 1) throw new Error('The region does not overlap the capture');
  return { x, y, width: right - x, height: bottom - y };
}

export interface Display { index: number; primary: boolean; name: string; scale: number; bounds: Rect; workArea: Rect }
const toRect = (value: unknown): Rect => { const [x, y, width, height] = (Array.isArray(value) ? value : []).map(Number); return { x: x ?? 0, y: y ?? 0, width: width ?? 0, height: height ?? 0 }; };

interface CaptureRecord { id: string; origin: JobOrigin; label: string; width: number; height: number; screen?: { x: number; y: number }; masked?: number; at: number }

export interface FitAnswer { mime: string; data: string; width: number; height: number; scale: number; quality: number; chars: number; overBudget: boolean; region: number[] }

export class Vision {
  private readonly captures = new Map<string, CaptureRecord>();

  constructor(private readonly host: DesktopHost) {}

  async displays(): Promise<{ displays: Display[]; virtual: Rect }> {
    const answer = await this.host.request<{ displays: Record<string, unknown>[]; virtual: unknown }>('displays');
    return {
      virtual: toRect(answer.virtual),
      displays: answer.displays.map((item) => ({ index: Number(item.index), primary: item.primary === true, name: String(item.name ?? ''), scale: Number(item.scale ?? 1),
        bounds: toRect(item.bounds), workArea: toRect(item.workArea) })),
    };
  }

  async windowBounds(window: number, allowedApps: string[]): Promise<{ title: string; app: string; minimized: boolean; bounds: Rect }> {
    const answer = await this.host.request<Record<string, unknown>>('window_bounds', { window, allowedApps });
    return { title: String(answer.title ?? ''), app: String(answer.app ?? ''), minimized: answer.minimized === true, bounds: toRect(answer.bounds) };
  }

  private remember(record: CaptureRecord): void {
    const now = Date.now();
    for (const [id, entry] of this.captures) if (now - entry.at > TTL_MS) this.captures.delete(id);
    while (this.captures.size >= MAX_CAPTURES) { const oldest = [...this.captures.values()].sort((a, b) => a.at - b.at)[0]; if (!oldest) break; this.captures.delete(oldest.id); }
    this.captures.set(record.id, record);
  }

  /** Captures a rectangle of the virtual screen (all displays together, in physical pixels). */
  async captureRect(origin: JobOrigin, rect: Rect, label: string, maskApps: string[] = []): Promise<CaptureRecord> {
    const answer = await this.host.request<{ id: string; width: number; height: number; x?: number; y?: number; masked?: number }>('capture',
      { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height), ...(maskApps.length ? { maskApps } : {}) });
    // The host reports where the kept picture really starts (a request reaching past the screens is clipped).
    const record: CaptureRecord = { id: answer.id, origin, label, width: answer.width, height: answer.height,
      screen: { x: answer.x ?? Math.round(rect.x), y: answer.y ?? Math.round(rect.y) }, ...(answer.masked ? { masked: answer.masked } : {}), at: Date.now() };
    this.remember(record);
    return record;
  }

  /** Takes over an image produced elsewhere (a browser screenshot) so it can be fitted and tiled like a screen capture. */
  async addExternal(origin: JobOrigin, base64: string, label: string): Promise<CaptureRecord> {
    const answer = await this.host.request<{ id: string; width: number; height: number }>('external', { data: base64 });
    const record: CaptureRecord = { id: answer.id, origin, label, width: answer.width, height: answer.height, at: Date.now() };
    this.remember(record);
    return record;
  }

  private own(origin: JobOrigin, id: string): CaptureRecord {
    const record = this.captures.get(id);
    // A connection only ever sees its own captures: an id from the other connection is treated as unknown, not as forbidden.
    if (!record || record.origin !== origin || Date.now() - record.at > TTL_MS) throw new Error('Unknown or expired capture; take a new screenshot');
    record.at = Date.now();
    return record;
  }

  /**
   * The picture plus a text block that says what it shows and how its pixels map back to the screen: screen = screenOrigin + region.xy + picture.xy / scale.
   * Without tile or region it is an overview of the whole capture.
   */
  async view(origin: JobOrigin, id: string, options: { tile?: { col: number; row: number }; region?: Rect; budget?: number } = {}, notice?: string): Promise<Block[]> {
    const record = this.own(origin, id);
    const grid = gridFor(record.width, record.height);
    const region = options.tile ? tileRect(grid, record.width, record.height, options.tile.col, options.tile.row)
      : options.region ? clipRegion(options.region, record.width, record.height) : { x: 0, y: 0, width: record.width, height: record.height };
    const budget = Math.max(MIN_BUDGET, Math.min(IMAGE_BUDGET[origin], options.budget ?? IMAGE_BUDGET[origin]));
    const fit = await this.host.request<FitAnswer>('fit', { id, region, budget }, 60_000);
    if (fit.chars > IMAGE_BUDGET[origin]) throw new Error('The picture could not be made small enough to deliver; ask for a tile or a smaller region');
    const meta = {
      ...(notice ? { contentTrust: 'untrusted', notice } : {}),
      captureId: id, source: record.label, capture: { width: record.width, height: record.height },
      shown: { ...region, kind: options.tile ? `tile ${options.tile.col},${options.tile.row}` : options.region ? 'region' : 'whole capture' },
      picture: { width: fit.width, height: fit.height, scale: fit.scale, format: fit.mime, quality: fit.quality, base64Chars: fit.chars, ...(fit.overBudget ? { overBudget: true } : {}) },
      ...(record.screen ? { screenOrigin: record.screen } : {}),
      ...(record.masked ? { masked: `${record.masked} window(s) of denied applications are blacked out` } : {}),
      tiles: { cols: grid.cols, rows: grid.rows, tileWidth: grid.tileWidth, tileHeight: grid.tileHeight },
      next: grid.cols * grid.rows > 1 || fit.scale < 1 ? 'For more detail call vision_view with this captureId and a tile {col,row} or a region {x,y,width,height} in capture pixels.' : undefined,
    };
    return [{ type: 'text', text: JSON.stringify(meta) }, { type: 'image', data: fit.data, mimeType: fit.mime }];
  }

  /** The newest capture of a connection, for tools that capture and view in one call. */
  owns(origin: JobOrigin, id: string): boolean { const record = this.captures.get(id); return record !== undefined && record.origin === origin; }
}
