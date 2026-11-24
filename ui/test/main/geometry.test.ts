// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { DOCK_THRESHOLD, MARGIN, SIZES, areaFor, clampInto, defaultBounds, dockCandidate, resizeKeepingPlace, snapToEdge } from '../../electron/geometry';

const A = { x: 0, y: 0, width: 1920, height: 1040 };
const B = { x: 1920, y: 0, width: 1280, height: 1024 };
const win = (x: number, y: number, mode: keyof typeof SIZES = 'compact') => ({ x, y, ...SIZES[mode] });

describe('areaFor and clampInto', () => {
  it('picks the screen that holds most of the window, and the first one when it is off every screen', () => {
    expect(areaFor(win(1850, 100), [A, B])).toBe(B); // 70 px on A, 150 px on B
    expect(areaFor(win(1700, 100), [A, B])).toBe(A);
    expect(areaFor(win(5000, 5000), [A, B])).toBe(A);
  });

  it('keeps the whole window on a screen', () => {
    expect(clampInto(win(-50, -20), [A])).toMatchObject({ x: 0, y: 0 });
    expect(clampInto(win(1900, 1030), [A])).toMatchObject({ x: 1920 - 220, y: 1040 - 250 });
    expect(clampInto(win(100, 100), [A])).toMatchObject({ x: 100, y: 100 });
  });
});

describe('dockCandidate', () => {
  it('docks to the edge it is near, the nearest one winning', () => {
    expect(dockCandidate(win(10, 400), [A])).toBe('left');
    expect(dockCandidate(win(1920 - 220 - 5, 400), [A])).toBe('right');
    expect(dockCandidate(win(600, 3), [A])).toBe('top');
    expect(dockCandidate(win(600, 1040 - 250 - 8), [A])).toBe('bottom');
    expect(dockCandidate(win(20, 6), [A])).toBe('top'); // 6 from the top beats 20 from the left
  });

  it('does not dock away from the edges, and the threshold is inclusive', () => {
    expect(dockCandidate(win(DOCK_THRESHOLD + 1, 400), [A])).toBeNull();
    expect(dockCandidate(win(DOCK_THRESHOLD, 400), [A])).toBe('left');
  });

  it('measures against the screen the window is on', () => {
    expect(dockCandidate(win(1920 + 10, 300), [A, B])).toBe('left');
  });
});

describe('snapToEdge', () => {
  it('puts the docked size flush against the edge and keeps the position along it', () => {
    expect(snapToEdge(win(10, 400), SIZES.docked, 'left', [A])).toEqual({ ...SIZES.docked, x: 0, y: 400 + 125 - 52 });
    expect(snapToEdge(win(1700, 400), SIZES.docked, 'right', [A])).toMatchObject({ x: 1920 - SIZES.docked.width });
    expect(snapToEdge(win(600, 0), SIZES.docked, 'top', [A])).toMatchObject({ y: 0 });
    expect(snapToEdge(win(600, 800), SIZES.docked, 'bottom', [A])).toMatchObject({ y: 1040 - SIZES.docked.height });
  });

  it('never leaves the screen along the edge', () => {
    expect(snapToEdge(win(0, 990), SIZES.docked, 'left', [A]).y).toBe(1040 - SIZES.docked.height);
    expect(snapToEdge(win(0, -200), SIZES.docked, 'left', [A]).y).toBe(0);
  });
});

describe('resizeKeepingPlace', () => {
  it('opens the panel around the same centre and shifts it back on screen if it would overflow', () => {
    const opened = resizeKeepingPlace(win(1700, 600), SIZES.expanded, [A], null);
    expect(opened.width).toBe(SIZES.expanded.width);
    expect(opened.x + opened.width).toBeLessThanOrEqual(1920);
    expect(opened.y + opened.height).toBeLessThanOrEqual(1040);
    const roomy = resizeKeepingPlace(win(800, 100), SIZES.expanded, [A], null);
    expect(roomy.x + roomy.width / 2).toBe(800 + 110);
  });

  it('keeps a docked window against its edge when its size changes', () => {
    const docked = snapToEdge(win(1700, 400), SIZES.docked, 'right', [A]);
    const opened = resizeKeepingPlace(docked, SIZES.expanded, [A], 'right');
    expect(opened.x + opened.width).toBe(1920);
    expect(resizeKeepingPlace(opened, SIZES.docked, [A], 'right')).toMatchObject({ x: 1920 - SIZES.docked.width, ...SIZES.docked });
  });
});

describe('defaultBounds', () => {
  it('starts in the bottom-right corner of the work area with a margin', () => {
    expect(defaultBounds(A)).toEqual({ ...SIZES.compact, x: 1920 - 220 - MARGIN, y: 1040 - 250 - MARGIN });
  });
});
