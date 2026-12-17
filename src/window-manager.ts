import type { HostLike } from './desktop-host.js';
import { stopFile } from './desktop-guard.js';
import type { Config } from './types.js';
import type { Display, Rect } from './vision.js';

/**
 * Application and window management for the permitted applications, through the desktop host: discover what is permitted, installed,
 * running and open; launch; ask to close; focus, minimise, maximise, restore, move and resize; move a window to another display.
 * Every call names the permitted applications again, and the host checks each window's process against them, so a handle from
 * elsewhere is refused there rather than trusted here.
 */

export interface WindowState {
  handle: number; title: string; app: string; pid: number; minimized: boolean; maximized: boolean; foreground: boolean; display: number; bounds: Rect;
  /** The window that owns this one, for a dialog of the application. */
  owner?: number;
}
export interface AppInfo { app: string; launchPath: string | null; running: number; windows: number }
export type WindowOp = 'focus' | 'minimize' | 'maximize' | 'restore';

// Windows PowerShell 5.1 writes an empty list as {} and may write a one-element list as the element itself; both are read as lists here.
const list = (value: unknown): Record<string, unknown>[] => {
  if (Array.isArray(value)) return value as Record<string, unknown>[];
  return value && typeof value === 'object' && Object.keys(value).length > 0 ? [value as Record<string, unknown>] : [];
};
const toRect = (value: unknown): Rect => { const [x, y, width, height] = (Array.isArray(value) ? value : []).map(Number); return { x: x ?? 0, y: y ?? 0, width: width ?? 0, height: height ?? 0 }; };

export function toWindowState(raw: Record<string, unknown>): WindowState {
  return { handle: Number(raw.handle), title: String(raw.title ?? ''), app: String(raw.app ?? ''), pid: Number(raw.pid), minimized: raw.minimized === true,
    maximized: raw.maximized === true, foreground: raw.foreground === true, display: Number(raw.display ?? -1), bounds: toRect(raw.bounds), ...(typeof raw.owner === 'number' ? { owner: raw.owner } : {}) };
}

/** A rectangle of the same size on another display's work area, centred, and shrunk only if the display is smaller. */
export function rectOnDisplay(size: { width: number; height: number }, display: Display): Rect {
  const area = display.workArea;
  const width = Math.min(Math.max(size.width, 120), area.width); const height = Math.min(Math.max(size.height, 80), area.height);
  return { x: area.x + Math.floor((area.width - width) / 2), y: area.y + Math.floor((area.height - height) / 2), width, height };
}

export class WindowManager {
  constructor(private readonly host: HostLike, private config: Config) {}

  updateConfig(next: Config): void { this.config = next; }

  private get allowedApps(): string[] { return this.config.computerUse?.enabled ? this.config.computerUse.allowedApps : []; }
  private get launchPaths(): Record<string, string> { return this.config.computerUse?.launchPaths ?? {}; }
  private get stopFile(): string { return stopFile(this.config.stateDir); }

  async apps(allowed = this.allowedApps): Promise<{ apps: AppInfo[]; windows: WindowState[] }> {
    const answer = await this.host.request<{ apps: unknown; windows: unknown }>('apps', { allowedApps: allowed, launchPaths: this.launchPaths });
    return {
      apps: list(answer.apps).map((item) => ({ app: String(item.app), launchPath: typeof item.launchPath === 'string' ? item.launchPath : null, running: Number(item.running ?? 0), windows: Number(item.windows ?? 0) })),
      windows: list(answer.windows).map(toWindowState),
    };
  }

  async launch(app: string, waitMs = 8_000, allowed = this.allowedApps): Promise<{ app: string; path: string; pid: number; window: WindowState | null }> {
    const name = app.toLowerCase();
    if (!allowed.includes(name)) throw new Error('The application is not permitted');
    const answer = await this.host.request<Record<string, unknown>>('launch', { app: name, allowedApps: allowed, launchPaths: this.launchPaths, waitMs, stopFile: this.stopFile }, waitMs + 15_000);
    const window = answer.window && typeof answer.window === 'object' && !Array.isArray(answer.window) && 'handle' in answer.window ? toWindowState(answer.window as Record<string, unknown>) : null;
    return { app: String(answer.app), path: String(answer.path), pid: Number(answer.pid), window };
  }

  async window(handle: number, op: WindowOp, allowed = this.allowedApps): Promise<WindowState> {
    return toWindowState(await this.host.request<Record<string, unknown>>('window', { window: handle, allowedApps: allowed, op, stopFile: this.stopFile }));
  }

  async place(handle: number, rect: Rect, allowed = this.allowedApps): Promise<WindowState> {
    return toWindowState(await this.host.request<Record<string, unknown>>('window', { window: handle, allowedApps: allowed, op: 'place', stopFile: this.stopFile, ...rect }));
  }

  /** Moves a window to another display, keeping its size where the display allows. */
  async toDisplay(handle: number, display: Display, allowed = this.allowedApps): Promise<WindowState> {
    const current = (await this.apps(allowed)).windows.find((item) => item.handle === handle);
    if (!current) throw new Error('The window does not exist or does not belong to a permitted application');
    return this.place(handle, rectOnDisplay(current.bounds, display), allowed);
  }

  /** Asks the application's windows (or one of them) to close, as the close button would; unsaved work makes the application ask, and the window stays. */
  async closeApp(app: string, window?: number, allowed = this.allowedApps): Promise<{ app: string; asked: number; stillOpen: WindowState[] }> {
    const name = app.toLowerCase();
    if (!allowed.includes(name)) throw new Error('The application is not permitted');
    const answer = await this.host.request<Record<string, unknown>>('close_app', { app: name, allowedApps: allowed, stopFile: this.stopFile, ...(window !== undefined ? { window } : {}) }, 20_000);
    return { app: String(answer.app), asked: Number(answer.asked ?? 0), stillOpen: list(answer.stillOpen).map(toWindowState) };
  }
}
