import { BrowserWindow, screen } from 'electron';
import { join } from 'node:path';

export interface MonitorOptions {
  root: string;
  preload: string;
  devServer?: string;
  /** The window background for the current theme, so nothing flashes before the page paints. */
  background: () => string;
}

const SIZE = { width: 420, height: 540 } as const;
const MARGIN = 16;

/**
 * The live monitor: a small window that stays on top and shows what the agent is doing now (the running command and its output, requests
 * waiting for the owner, what just finished). It is the same React app with ?view=monitor and gets the same read-only state and event
 * channels as the other windows. Closing it only hides it; it comes back when a command starts or a request waits, and from the tray menu.
 */
export class MonitorWindow {
  private window?: BrowserWindow;
  private quitting = false;

  constructor(private readonly options: MonitorOptions) {}

  isSender(contents: Electron.WebContents): boolean { return this.window !== undefined && !this.window.isDestroyed() && this.window.webContents === contents; }
  isVisible(): boolean { return this.window !== undefined && !this.window.isDestroyed() && this.window.isVisible(); }

  show(): void {
    if (this.quitting) return;
    if (this.window && !this.window.isDestroyed()) { if (!this.window.isVisible()) this.window.showInactive(); return; }
    const area = screen.getPrimaryDisplay().workArea;
    const window = new BrowserWindow({
      ...SIZE, x: area.x + area.width - SIZE.width - MARGIN, y: area.y + area.height - SIZE.height - MARGIN, minWidth: 340, minHeight: 300, show: false,
      title: 'NAS Agent Pro — Live', backgroundColor: this.options.background(), alwaysOnTop: true, skipTaskbar: true, maximizable: false, minimizable: false, fullscreenable: false,
      webPreferences: { preload: this.options.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false },
    });
    this.window = window;
    window.setAlwaysOnTop(true, 'floating');
    window.setMenuBarVisibility(false);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    // The permission rule is set once for the shared session by the main window (everything refused except the voice rule); it is not replaced here.
    window.once('ready-to-show', () => window.showInactive());
    window.on('close', (event) => { if (!this.quitting) { event.preventDefault(); window.hide(); } });
    window.on('closed', () => { this.window = undefined; });
    if (this.options.devServer) void window.loadURL(`${this.options.devServer}?view=monitor`);
    else void window.loadFile(join(this.options.root, 'dist', 'index.html'), { query: { view: 'monitor' } });
  }

  hide(): void { if (this.window && !this.window.isDestroyed()) this.window.hide(); }
  toggle(): void { if (this.isVisible()) this.hide(); else this.show(); }
  destroy(): void { this.quitting = true; if (this.window && !this.window.isDestroyed()) this.window.destroy(); this.window = undefined; }
}
