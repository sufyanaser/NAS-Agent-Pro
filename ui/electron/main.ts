import { app, BrowserWindow, ipcMain, nativeTheme, type IpcMainInvokeEvent } from 'electron';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC } from '../shared/contracts.js';
import { DaemonLink, loadConnection } from './daemon-link.js';
import { handleApi } from './local-api.js';
import { SettingsStore } from './settings-store.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const devServer = process.env.VITE_DEV_SERVER_URL;
const BACKGROUND = { dark: '#080b10', light: '#f4f7f6' } as const;

if (!app.requestSingleInstanceLock()) app.quit();

const settings = new SettingsStore(join(app.getPath('userData'), 'ui-settings.json'));
let link: DaemonLink;
let window: BrowserWindow | undefined;

function locateConfig(): string {
  // The UI sits in <project>/ui; the daemon's private config is <project>/data/config.json unless told otherwise.
  return resolve(process.env.NAS_AGENT_CONFIG ?? join(root, '..', 'data', 'config.json'));
}

function startLink(): DaemonLink {
  const configPath = locateConfig();
  try { return new DaemonLink(loadConnection(configPath)); }
  catch (error) { return new DaemonLink({ error: error instanceof Error ? error.message : String(error), configPath }); }
}

/** Only our own window may call the main process; anything else (a frame that navigated away, a webview) is refused. */
function trusted(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? '';
  return window !== undefined && event.sender === window.webContents && (devServer ? url.startsWith(devServer) : url.startsWith('file://'));
}

function createWindow(): void {
  const current = settings.load();
  nativeTheme.themeSource = current.theme;
  const icon = join(root, 'public', 'nasai', 'nasai-app-icon.png');
  window = new BrowserWindow({
    width: 1280, height: 800, minWidth: 1040, minHeight: 680, show: false, title: 'NAS Agent Pro',
    backgroundColor: nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light,
    ...(existsSync(icon) ? { icon } : {}),
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false },
  });
  window.setMenuBarVisibility(false);
  window.once('ready-to-show', () => window?.show());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.on('closed', () => { window = undefined; });
  if (devServer) void window.loadURL(devServer);
  else void window.loadFile(join(root, 'dist', 'index.html'));
}

app.whenReady().then(() => {
  link = startLink();
  ipcMain.handle(IPC.snapshot, (event) => {
    if (!trusted(event)) throw new Error('Refused');
    return { state: link.state, feed: link.feed, settings: settings.load(), systemLanguage: app.getLocale() };
  });
  ipcMain.handle(IPC.setSettings, (event, value: unknown) => {
    if (!trusted(event)) throw new Error('Refused');
    const saved = settings.save(value);
    nativeTheme.themeSource = saved.theme;
    return saved;
  });
  ipcMain.handle(IPC.api, (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Refused');
    return handleApi(request, (name, args) => link.callTool(name, args));
  });
  link.on('state', (state) => window?.webContents.send(IPC.state, state));
  link.on('event', (entry) => window?.webContents.send(IPC.event, entry));
  link.start();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.focus(); } });
app.on('before-quit', () => link?.stop());
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
