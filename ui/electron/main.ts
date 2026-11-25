import { app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, Tray, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC, SCREEN_IDS, parseSettings, type CompanionSettings, type ScreenId, type UiSettings } from '../shared/contracts.js';
import { Companion } from './companion.js';
import { runControl } from './control.js';
import { DaemonLink, loadConnection } from './daemon-link.js';
import { ownerControlSpec } from './desktop-api.js';
import { handleApi, mainWindowOnly } from './local-api.js';
import { createProbes } from './setup-probes.js';
import { SettingsStore } from './settings-store.js';
import { trayLabels } from './tray-labels.js';
import { registerVoice, type VoiceGlue } from './voice.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const projectRoot = resolve(root, '..');
const devServer = process.env.VITE_DEV_SERVER_URL;
const BACKGROUND = { dark: '#080b10', light: '#f4f7f6' } as const;
const preload = join(here, 'preload.cjs');

const userDataOverride = process.env.NAS_AGENT_UI_USER_DATA?.trim();
if (userDataOverride) app.setPath('userData', resolve(userDataOverride));

if (!app.requestSingleInstanceLock()) app.quit();

const settings = new SettingsStore(join(app.getPath('userData'), 'ui-settings.json'));
const probes = createProbes(projectRoot, () => configPath());
let link: DaemonLink;
let mainWindow: BrowserWindow | undefined;
let companion: Companion;
let tray: Tray | undefined;
let trayStateListener: (() => void) | undefined;
let pendingScreen: ScreenId | undefined;
let quitting = false;
let voice: VoiceGlue | undefined;

const configPath = (): string => resolve(process.env.NAS_AGENT_CONFIG ?? join(projectRoot, 'data', 'config.json'));

function startLink(): DaemonLink {
  try { return new DaemonLink(loadConnection(configPath())); }
  catch (error) { return new DaemonLink({ error: error instanceof Error ? error.message : String(error), configPath: configPath() }); }
}

type Sender = 'main' | 'companion' | null;

const mainIndexHtml = resolve(root, 'dist', 'index.html');

function isSameFile(url: string, targetPath: string): boolean {
  try {
    const filePath = resolve(fileURLToPath(url));
    return process.platform === 'win32' ? filePath.toLowerCase() === targetPath.toLowerCase() : filePath === targetPath;
  } catch { return false; }
}

function isAllowedUrl(url: string): boolean {
  if (devServer) {
    try { return new URL(url).origin === new URL(devServer).origin; } catch { return false; }
  }
  return url.startsWith('file://') && isSameFile(url, mainIndexHtml);
}

/** Only our own two windows' main frames may call the main process; anything else (a subframe, a navigated frame, a webview) is refused. */
function senderOf(event: IpcMainInvokeEvent | IpcMainEvent): Sender {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return null;
  const url = event.senderFrame.url ?? '';
  if (!isAllowedUrl(url)) return null;
  if (mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents) return 'main';
  if (companion?.isSender(event.sender)) return 'companion';
  return null;
}

function broadcast(channel: string, payload: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send(channel, payload);
}

function setScreenHash(window: BrowserWindow, screen: ScreenId): void {
  if (window.isDestroyed()) return;
  void window.webContents.executeJavaScript(`window.location.hash = ${JSON.stringify(`#/${screen}`)}`);
}

function showMain(screen?: ScreenId): void {
  const validScreen = screen && (SCREEN_IDS as readonly string[]).includes(screen) ? screen : undefined;
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (validScreen) pendingScreen = validScreen;
    createMainWindow();
  }
  const window = mainWindow;
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  if (!validScreen) return;
  if (window.webContents.isLoadingMainFrame()) pendingScreen = validScreen;
  else setScreenHash(window, validScreen);
}

function createMainWindow(): void {
  const current = settings.load();
  nativeTheme.themeSource = current.theme;
  // The application icon (taskbar and window): the NAS Agent Pro ICO, built from the owner's image. The tray and in-app icons are unchanged.
  const icon = join(root, 'build', 'nas-agent-pro.ico');
  const window = new BrowserWindow({
    width: 1280, height: 800, minWidth: 1040, minHeight: 680, show: false, title: 'NAS Agent Pro',
    backgroundColor: nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light,
    ...(existsSync(icon) ? { icon } : {}),
    webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false },
  });
  mainWindow = window;
  window.setMenuBarVisibility(false);
  // The window is revealed by the first of three events: ready to show, page loaded, or page failed to load. A single event that never fires must not leave it hidden.
  const reveal = (): void => { if (!window.isDestroyed() && !window.isVisible()) window.show(); };
  window.once('ready-to-show', reveal);
  window.webContents.on('did-finish-load', () => {
    reveal();
    if (pendingScreen && !window.isDestroyed()) {
      const target = pendingScreen;
      pendingScreen = undefined;
      setScreenHash(window, target);
    }
  });
  window.webContents.once('did-fail-load', reveal);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  // Every permission is refused; the only exception is the voice rule (microphone, own window, during its push-to-talk session), see electron/voice.ts.
  window.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => callback(voice?.permit(contents, permission, details) ?? false));
  // Tray mode: closing the window hides it and leaves the companion and the tray icon running. "Quit" in the tray menu really quits.
  window.on('close', (event) => {
    if (!quitting && settings.load().companion.tray && tray) { event.preventDefault(); window.hide(); }
  });
  window.on('closed', () => { mainWindow = undefined; });
  if (devServer) void window.loadURL(devServer);
  else void window.loadFile(join(root, 'dist', 'index.html'));
}

function destroyTray(): void {
  if (trayStateListener) { link?.off('state', trayStateListener); trayStateListener = undefined; }
  tray?.destroy();
  tray = undefined;
}

function buildTray(): void {
  if (tray) return;
  const icon = join(root, 'public', 'nasai', 'nasai-app-icon.png');
  if (!existsSync(icon)) return;
  tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 16, height: 16 }));
  tray.setToolTip('NAS Agent Pro');
  const refresh = (): void => {
    if (!tray) return;
    const labels = trayLabels(settings.load().language, app.getLocale());
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: labels.toggle(companion.isVisible()), click: () => { const next = !companion.isVisible(); const saved = settings.save({ ...settings.load(), companion: { ...settings.load().companion, enabled: next } }); companion.apply(saved.companion); broadcast(IPC.settings, saved); refresh(); } },
      { label: labels.open, click: () => showMain() },
      { type: 'separator' },
      { label: labels.quit, click: () => { quitting = true; app.quit(); } },
    ]));
  };
  tray.on('click', () => showMain());
  refresh();
  trayStateListener = refresh;
  link.on('state', refresh);
}

function saveCompanion(patch: Partial<CompanionSettings>): void {
  const current = settings.load();
  settings.save({ ...current, companion: { ...current.companion, ...patch } });
}

app.whenReady().then(() => {
  link = startLink();
  companion = new Companion({ root, preload, devServer, read: () => settings.load().companion, save: saveCompanion, permit: (contents, permission, details) => voice?.permit(contents, permission, details) ?? false });
  voice = registerVoice({ root, isOwnWindow: (event) => senderOf(event) !== null, isOwnContents: (contents) => (mainWindow !== undefined && !mainWindow.isDestroyed() && contents === mainWindow.webContents) || companion.isSender(contents) });

  ipcMain.handle(IPC.snapshot, (event) => {
    if (!senderOf(event)) throw new Error('Refused');
    const current = settings.load();
    return { state: link.state, feed: link.feed, settings: current, systemLanguage: app.getLocale(), firstRun: current.setup.completedAt === null };
  });
  ipcMain.handle(IPC.setSettings, (event, value: unknown) => {
    if (!senderOf(event)) throw new Error('Refused');
    const saved: UiSettings = settings.save(value);
    nativeTheme.themeSource = saved.theme;
    companion.apply(saved.companion);
    if (saved.companion.tray) buildTray();
    else destroyTray();
    broadcast(IPC.settings, saved);
    return saved;
  });
  ipcMain.handle(IPC.api, (event, request: unknown) => {
    if (!senderOf(event)) throw new Error('Refused');
    const refusal = senderOf(event) === 'main' ? null : mainWindowOnly(request);
    if (refusal) return { ok: false, error: refusal };
    return handleApi(request, (name, args, timeout) => link.callTool(name, args, timeout), (name, args, timeout) => link.callToolBlocks(name, args, timeout), probes);
  });
  ipcMain.handle(IPC.control, (event, method: unknown) => {
    if (!senderOf(event)) throw new Error('Refused');
    // Halt and resume, and the desktop emergency stop, resume, approve and deny (approval ids must be UUIDs): the daemon's own command line.
    const spec = ownerControlSpec(method, projectRoot, configPath());
    if (!spec) return { ok: false, error: 'Only halt, resume and the desktop owner commands are allowed.' };
    return runControl(spec);
  });
  ipcMain.on(IPC.openApp, (event, screen: unknown) => {
    if (!senderOf(event)) return;
    showMain(typeof screen === 'string' ? (screen as ScreenId) : undefined);
  });

  // Moving and resizing the companion window: the companion's own page only.
  ipcMain.handle(IPC.getLayout, (event) => { if (senderOf(event) !== 'companion') throw new Error('Refused'); return companion.layout(); });
  ipcMain.on(IPC.move, (event, dx: unknown, dy: unknown) => {
    if (senderOf(event) !== 'companion' || typeof dx !== 'number' || typeof dy !== 'number' || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
    companion.moveBy(Math.max(-2000, Math.min(2000, dx)), Math.max(-2000, Math.min(2000, dy)));
  });
  ipcMain.handle(IPC.drop, (event) => { if (senderOf(event) !== 'companion') throw new Error('Refused'); return companion.drop(); });
  ipcMain.handle(IPC.dock, (event) => { if (senderOf(event) !== 'companion') throw new Error('Refused'); return companion.dock(); });
  ipcMain.handle(IPC.setMode, (event, mode: unknown) => {
    if (senderOf(event) !== 'companion' || (mode !== 'compact' && mode !== 'expanded')) throw new Error('Refused');
    return companion.setMode(mode);
  });

  link.on('state', (state) => broadcast(IPC.state, state));
  link.on('event', (entry) => broadcast(IPC.event, entry));
  link.start();
  createMainWindow();
  const initial = parseSettings(settings.load());
  if (initial.companion.tray) buildTray();
  if (initial.companion.enabled) companion.show();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createMainWindow(); else showMain(); });
});

app.on('second-instance', () => showMain());
app.on('before-quit', () => { quitting = true; link?.stop(); companion?.destroy(); destroyTray(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin' && (quitting || !tray)) app.quit(); });
