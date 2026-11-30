import { BrowserWindow, screen } from 'electron';
import { join } from 'node:path';
import { clampInto } from './geometry.js';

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
}

export const APPROVAL_SIZE = { width: 400, height: 330 } as const;
const MARGIN = 16;
const SAVE_DELAY_MS = 400;

/**
 * The approval window: a small always-on-top pop-up, apart from the live monitor, that asks the owner to approve or deny what waits. It opens
 * without taking focus (so typing elsewhere is not interrupted), starts at the owner's last position (clamped into a screen that still
 * exists) or at the bottom-right corner, and remembers where he drags it. Closing only hides it; the main process hides it by itself when
 * nothing waits any more and shows it again when the next request or reminder arrives.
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
    const areas = this.areas();
    if (saved) return clampInto({ ...APPROVAL_SIZE, x: saved.x, y: saved.y }, areas);
    const area = screen.getPrimaryDisplay().workArea;
    return { ...APPROVAL_SIZE, x: area.x + area.width - APPROVAL_SIZE.width - MARGIN, y: area.y + area.height - APPROVAL_SIZE.height - MARGIN };
  }

  show(): void {
    if (this.quitting) return;
    if (this.window && !this.window.isDestroyed()) {
      if (!this.window.isVisible()) this.window.showInactive();
      this.window.moveTop();
      return;
    }
    const window = new BrowserWindow({
      ...this.startBounds(), minWidth: 320, minHeight: 220, show: false,
      title: 'NAS Agent Pro — Approval', backgroundColor: this.options.background(), alwaysOnTop: true, skipTaskbar: true, maximizable: false, minimizable: false, fullscreenable: false, frame: false, thickFrame: true,
      // The tone plays from this page with nobody having clicked in it, so autoplay must be allowed here (and only here).
      webPreferences: { preload: this.options.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false, autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false },
    });
    this.window = window;
    window.setAlwaysOnTop(true, 'screen-saver');
    window.setMenuBarVisibility(false);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.once('ready-to-show', () => window.showInactive());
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

  /** Moves the window back to where a fresh install puts it (after the owner reset the saved position). */
  resetPosition(): void {
    if (!this.window || this.window.isDestroyed()) return;
    const area = screen.getPrimaryDisplay().workArea;
    this.window.setBounds({ ...APPROVAL_SIZE, x: area.x + area.width - APPROVAL_SIZE.width - MARGIN, y: area.y + area.height - APPROVAL_SIZE.height - MARGIN });
  }

  destroy(): void {
    this.quitting = true;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = undefined;
  }
}
