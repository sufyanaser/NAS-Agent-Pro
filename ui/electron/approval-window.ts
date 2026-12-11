import { BrowserWindow, screen } from 'electron';
import { join } from 'node:path';
import type { ApprovalNotice, ApprovalPlacement } from '../shared/contracts.js';
import { clampInto } from './geometry.js';

/** How the owner wants the window to open and appear; read when the window is made and again whenever the settings change. */
export interface ApprovalPrefs { placement: ApprovalPlacement; notice: ApprovalNotice }

export interface ApprovalWindowOptions {
  root: string;
  preload: string;
  devServer?: string;
  /** The window background for the current theme, so nothing flashes before the page paints. */
  background: () => string;
  /** The position the owner left the window at last time, if any (logical pixels, top-left corner). */
  savedPosition: () => { x: number; y: number } | null;
  /** Called, debounced, after the owner moved the window; the main process stores it in the notification settings. */
  savePosition: (position: { x: number; y: number }) => void;
  /** Where the window opens when the owner has not dragged it, and whether it takes the front. */
  prefs: () => ApprovalPrefs;
}

export const APPROVAL_SIZE = { width: 440, height: 400 } as const;
const MARGIN = 16;
const SAVE_DELAY_MS = 400;

/** The top-left corner for a placement inside one work area (logical pixels). */
export function placementBounds(placement: ApprovalPlacement, area: Electron.Rectangle): Electron.Rectangle {
  const left = area.x + MARGIN;
  const right = area.x + area.width - APPROVAL_SIZE.width - MARGIN;
  const top = area.y + MARGIN;
  const bottom = area.y + area.height - APPROVAL_SIZE.height - MARGIN;
  const middle = { x: area.x + Math.round((area.width - APPROVAL_SIZE.width) / 2), y: area.y + Math.round((area.height - APPROVAL_SIZE.height) / 2) };
  const at = { 'bottom-right': { x: right, y: bottom }, 'bottom-left': { x: left, y: bottom }, 'top-right': { x: right, y: top }, 'top-left': { x: left, y: top }, center: middle }[placement];
  return { ...APPROVAL_SIZE, ...at };
}

/**
 * The approval window: a small pop-up, apart from the live monitor, that asks the owner to approve or deny what waits. It opens where the owner
 * chose (placement) or at the spot he last dragged it to (clamped into a screen that still exists), and remembers each new spot. With the
 * focus notice it comes to the front and stays above other windows; the quiet notice keeps the focus where it is. Closing only hides it; the
 * main process hides it by itself when nothing waits any more and shows it again when the next request or reminder arrives.
 */
export class ApprovalWindow {
  private window?: BrowserWindow;
  private quitting = false;
  private saveTimer?: NodeJS.Timeout;

  constructor(private readonly options: ApprovalWindowOptions) {}

  isSender(contents: Electron.WebContents): boolean { return this.window !== undefined && !this.window.isDestroyed() && this.window.webContents === contents; }
  isVisible(): boolean { return this.window !== undefined && !this.window.isDestroyed() && this.window.isVisible(); }

  private areas(): Electron.Rectangle[] { return screen.getAllDisplays().map((display) => display.workArea); }

  private startBounds(): Electron.Rectangle {
    const saved = this.options.savedPosition();
    if (saved) return clampInto({ ...APPROVAL_SIZE, x: saved.x, y: saved.y }, this.areas());
    return placementBounds(this.options.prefs().placement, screen.getPrimaryDisplay().workArea);
  }

  /** Applies the owner's placement and notice to a window that already exists (the settings changed while it was open or hidden). */
  applyPrefs(): void {
    if (!this.window || this.window.isDestroyed()) return;
    this.window.setAlwaysOnTop(this.options.prefs().notice === 'focus', 'screen-saver');
  }

  show(): void {
    if (this.quitting) return;
    if (this.window && !this.window.isDestroyed()) {
      const window = this.window;
      const bounds = window.getBounds();
      const visible = clampInto(bounds, this.areas());
      if (visible.x !== bounds.x || visible.y !== bounds.y || visible.width !== bounds.width || visible.height !== bounds.height) window.setBounds(visible);
      if (this.options.prefs().notice === 'focus') {
        window.show();
        window.moveTop();
      } else if (!window.isVisible()) window.showInactive();
      return;
    }
    const window = new BrowserWindow({
      ...this.startBounds(), minWidth: 320, minHeight: 220, show: false,
      title: 'NAS Agent Pro — Approval', backgroundColor: this.options.background(), alwaysOnTop: true, skipTaskbar: true, maximizable: false, minimizable: false, fullscreenable: false, frame: false, thickFrame: true,
      // The tone plays from this page with nobody having clicked in it, so autoplay must be allowed here (and only here).
      webPreferences: { preload: this.options.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false, autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false },
    });
    this.window = window;
    window.setAlwaysOnTop(this.options.prefs().notice === 'focus', 'screen-saver');
    window.setMenuBarVisibility(false);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.once('ready-to-show', () => { if (this.options.prefs().notice === 'focus') window.show(); else window.showInactive(); });
    const remember = (): void => {
      if (this.saveTimer) clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => {
        if (window.isDestroyed() || !window.isVisible()) return;
        const { x, y } = window.getBounds();
        this.options.savePosition({ x, y });
      }, SAVE_DELAY_MS);
    };
    window.on('moved', remember);
    window.on('resized', remember);
    window.on('close', (event) => { if (!this.quitting) { event.preventDefault(); window.hide(); } });
    window.on('closed', () => { this.window = undefined; });
    if (this.options.devServer) void window.loadURL(`${this.options.devServer}?view=approval`);
    else void window.loadFile(join(this.options.root, 'dist', 'index.html'), { query: { view: 'approval' } });
  }

  hide(): void { if (this.window && !this.window.isDestroyed()) this.window.hide(); }

  /** Moves the window to the owner's chosen placement (after he reset the saved position or picked another place). */
  resetPosition(): void {
    if (!this.window || this.window.isDestroyed()) return;
    const { x, y } = placementBounds(this.options.prefs().placement, screen.getPrimaryDisplay().workArea);
    this.window.setBounds({ ...APPROVAL_SIZE, x, y });
  }

  destroy(): void {
    this.quitting = true;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = undefined;
  }
}
