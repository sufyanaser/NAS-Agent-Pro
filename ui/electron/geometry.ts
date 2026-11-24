// Pure window geometry for the companion (no Electron import, so it is unit-tested). All numbers are logical pixels.

export interface Rect { x: number; y: number; width: number; height: number }
import type { CompanionMode, DockEdge } from '../shared/contracts.js';

export type { CompanionMode, DockEdge };

export const SIZES: Record<CompanionMode, { width: number; height: number }> = {
  compact: { width: 220, height: 250 },
  expanded: { width: 360, height: 470 },
  docked: { width: 92, height: 104 },
};
export const DOCK_THRESHOLD = 28;
export const MARGIN = 24;

const right = (rect: Rect): number => rect.x + rect.width;
const bottom = (rect: Rect): number => rect.y + rect.height;
const overlap = (a: Rect, b: Rect): number => Math.max(0, Math.min(right(a), right(b)) - Math.max(a.x, b.x)) * Math.max(0, Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y));

/** The work area that holds most of the window, or the first one when it is off every screen. */
export function areaFor(bounds: Rect, areas: Rect[]): Rect {
  let best = areas[0]!;
  let bestOverlap = -1;
  for (const area of areas) { const shared = overlap(bounds, area); if (shared > bestOverlap) { best = area; bestOverlap = shared; } }
  return best;
}

/** Keeps the whole window inside the work area it mostly occupies. */
export function clampInto(bounds: Rect, areas: Rect[]): Rect {
  const area = areaFor(bounds, areas);
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return { width, height, x: Math.min(Math.max(bounds.x, area.x), right(area) - width), y: Math.min(Math.max(bounds.y, area.y), bottom(area) - height) };
}

/** The edge the window is close enough to for docking, if any. The nearest one wins. */
export function dockCandidate(bounds: Rect, areas: Rect[], threshold = DOCK_THRESHOLD): DockEdge | null {
  const area = areaFor(bounds, areas);
  const distances: [DockEdge, number][] = [['left', bounds.x - area.x], ['right', right(area) - right(bounds)], ['top', bounds.y - area.y], ['bottom', bottom(area) - bottom(bounds)]];
  const near = distances.filter(([, distance]) => distance <= threshold).sort((a, b) => a[1] - b[1]);
  return near[0]?.[0] ?? null;
}

/** Puts a window of the given size flush against an edge, keeping its position along that edge where possible. */
export function snapToEdge(bounds: Rect, size: { width: number; height: number }, edge: DockEdge, areas: Rect[]): Rect {
  const area = areaFor(bounds, areas);
  const centreX = bounds.x + bounds.width / 2;
  const centreY = bounds.y + bounds.height / 2;
  const along = (centre: number, length: number, start: number, span: number): number => Math.min(Math.max(Math.round(centre - length / 2), start), start + span - length);
  switch (edge) {
    case 'left': return { ...size, x: area.x, y: along(centreY, size.height, area.y, area.height) };
    case 'right': return { ...size, x: right(area) - size.width, y: along(centreY, size.height, area.y, area.height) };
    case 'top': return { ...size, y: area.y, x: along(centreX, size.width, area.x, area.width) };
    case 'bottom': return { ...size, y: bottom(area) - size.height, x: along(centreX, size.width, area.x, area.width) };
  }
}

/** A new size for the window, keeping it on screen and keeping the character where it was as far as possible. */
export function resizeKeepingPlace(bounds: Rect, size: { width: number; height: number }, areas: Rect[], edge: DockEdge | null): Rect {
  if (edge) return snapToEdge(bounds, size, edge, areas);
  // The character sits at the top-centre of the window in every mode, so keep that point fixed.
  const centreX = bounds.x + bounds.width / 2;
  return clampInto({ ...size, x: Math.round(centreX - size.width / 2), y: bounds.y }, areas);
}

/** Where the companion starts the first time: the bottom-right corner of the primary work area. */
export function defaultBounds(area: Rect, mode: CompanionMode = 'compact'): Rect {
  const size = SIZES[mode];
  return { ...size, x: right(area) - size.width - MARGIN, y: bottom(area) - size.height - MARGIN };
}
