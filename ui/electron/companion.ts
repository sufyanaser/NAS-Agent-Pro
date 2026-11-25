import { BrowserWindow, screen } from 'electron';
import { join } from 'node:path';
import { DOCK_EDGES, type CompanionLayout, type CompanionMode, type CompanionSettings, type DockEdge } from '../shared/contracts.js';
import { SIZES, clampInto, defaultBounds, dockCandidate, resizeKeepingPlace, snapToEdge, type Rect } from './geometry.js';

export interface CompanionOptions {
  root: string;
  preload: string;
  devServer?: string;
  /** Where the window position is remembered between runs. */
  read: () => CompanionSettings;
  save: (patch: Partial<CompanionSettings>) => void;
  /** The permission rule (everything refused except the voice rule in electron/voice.ts). Both windows share one session. */
  permit?: (contents: Electron.WebContents | null, permission: string, details: unknown) => boolean;
}

/**
 * The floating Mini & Pets window: frameless, transparent, always on top, not in the taskbar. It shows the same React app with ?view=companion.
 * This class only places and resizes the window; what the character shows comes from the daemon through the normal state and event channels.
 */
export class Companion {
  private window?: BrowserWindow;
  private mode: CompanionMode = 'compact';
  private edge: DockEdge | null = null;
  private saveTimer?: NodeJS.Timeout;

  constructor(private readonly options: CompanionOptions) {}

  get webContentsId(): number | undefined { return this.window?.isDestroyed() ? undefined : this.window?.webContents.id; }
  isSender(contents: Electron.WebContents): boolean { return this.window !== undefined && !this.window.isDestroyed() && this.window.webContents === contents; }
  isVisible(): boolean { return this.window !== undefined && !this.window.isDestroyed() && this.window.isVisible(); }
  layout(): CompanionLayout { return { mode: this.mode, edge: this.edge }; }

  private areas(): Rect[] { return screen.getAllDisplays().map((display) => display.workArea); }

  show(): void {
    if (this.window && !this.window.isDestroyed()) { this.window.showInactive(); return; }
    const saved = this.options.read();
    this.edge = saved.docked;
    this.mode = saved.docked ? 'docked' : 'compact';
    const size = SIZES[this.mode];
    const areas = this.areas();
    const remembered = saved.x !== undefined && saved.y !== undefined ? { ...size, x: saved.x, y: saved.y } : undefined;
    // A docked companion is put flush against its edge again (the screen layout may have changed since); a floating one is only kept on a screen.
    const start = remembered ? (saved.docked ? snapToEdge(remembered, size, saved.docked, areas) : clampInto(remembered, areas)) : defaultBounds(screen.getPrimaryDisplay().workArea, this.mode);
    const window = new BrowserWindow({
      ...start, show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: false, maximizable: false, minimizable: false,
      fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, focusable: true, title: 'NAS Agent Pro Companion',
      webPreferences: { preload: this.options.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false },
    });
    this.window = window;
    window.setAlwaysOnTop(true, 'floating');
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => callback(this.options.permit?.(contents, permission, details) ?? false));
    window.once('ready-to-show', () => window.showInactive());
    window.on('closed', () => { this.window = undefined; });
    if (this.options.devServer) void window.loadURL(`${this.options.devServer}?view=companion`);
    else void window.loadFile(join(this.options.root, 'dist', 'index.html'), { query: { view: 'companion' } });
  }

  hide(): void { if (this.window && !this.window.isDestroyed()) this.window.hide(); }
  toggle(): void { if (this.isVisible()) this.hide(); else this.show(); }
  destroy(): void { if (this.saveTimer) clearTimeout(this.saveTimer); if (this.window && !this.window.isDestroyed()) this.window.destroy(); this.window = undefined; }

  /** Applies a change of settings: shown or hidden, and back to the default place when the remembered position was cleared. */
  apply(settings: CompanionSettings): void {
    if (!settings.enabled) { this.hide(); return; }
    if (settings.x === undefined && settings.docked === null && this.window && !this.window.isDestroyed()) {
      this.mode = 'compact'; this.edge = null;
      this.window.setBounds(defaultBounds(screen.getPrimaryDisplay().workArea, 'compact'));
      this.sendLayout();
    }
    this.show();
  }

  private bounds(): Rect | undefined { return this.window && !this.window.isDestroyed() ? this.window.getBounds() : undefined; }

  private sendLayout(): void { if (this.window && !this.window.isDestroyed()) this.window.webContents.send('nas:layout', this.layout()); }

  private persist(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      const bounds = this.bounds();
      if (!bounds) return;
      // What is remembered is where the companion rests, never the larger window of an open panel: the open panel would otherwise come back as a misplaced tab.
      const rest = this.mode === 'expanded' ? resizeKeepingPlace(bounds, SIZES[this.edge ? 'docked' : 'compact'], this.areas(), this.edge) : bounds;
      this.options.save({ x: rest.x, y: rest.y, docked: this.edge });
    }, 300);
  }

  /** Dragging: the renderer reports how far the pointer moved. A docked window comes off its edge as soon as it is dragged. */
  moveBy(dx: number, dy: number): void {
    const bounds = this.bounds();
    if (!bounds || !this.window) return;
    if (this.mode === 'docked') {
      this.mode = 'compact'; this.edge = null;
      const size = SIZES.compact;
      const next = { ...size, x: Math.round(bounds.x + bounds.width / 2 - size.width / 2), y: bounds.y };
      this.window.setBounds(next);
      this.sendLayout();
      return;
    }
    this.window.setPosition(Math.round(bounds.x + dx), Math.round(bounds.y + dy));
  }

  /** Letting go: close to a screen edge docks, anywhere else the window just stays (kept fully on a screen). */
  drop(): CompanionLayout {
    const bounds = this.bounds();
    if (!bounds || !this.window) return this.layout();
    const areas = this.areas();
    const edge = dockCandidate(bounds, areas);
    if (edge && this.mode !== 'expanded') {
      this.mode = 'docked'; this.edge = edge;
      this.window.setBounds(snapToEdge(bounds, SIZES.docked, edge, areas));
    } else {
      this.window.setBounds(clampInto(bounds, areas));
    }
    this.persist(); this.sendLayout();
    return this.layout();
  }

  /** Docks to the nearest edge on request (the Dock button), whatever the distance. */
  dock(): CompanionLayout {
    const bounds = this.bounds();
    if (!bounds || !this.window) return this.layout();
    const areas = this.areas();
    const edge = dockCandidate(bounds, areas, Number.POSITIVE_INFINITY) ?? 'right';
    this.mode = 'docked'; this.edge = edge;
    this.window.setBounds(snapToEdge(bounds, SIZES.docked, edge, areas));
    this.persist(); this.sendLayout();
    return this.layout();
  }

  /** Opens or closes the panel. A companion that was docked goes back to its edge when the panel closes. */
  setMode(mode: 'compact' | 'expanded'): CompanionLayout {
    const bounds = this.bounds();
    if (!bounds || !this.window) return this.layout();
    const target: CompanionMode = mode === 'compact' && this.edge ? 'docked' : mode;
    this.window.setBounds(resizeKeepingPlace(bounds, SIZES[target], this.areas(), this.edge));
    this.mode = target;
    this.persist(); this.sendLayout();
    return this.layout();
  }
}

export const isDockEdge = (value: unknown): value is DockEdge => (DOCK_EDGES as readonly unknown[]).includes(value);
