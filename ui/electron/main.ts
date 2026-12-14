import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, Tray, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC, SCREEN_IDS, notificationsOf, parseSettings, type CompanionSettings, type FeedEntry, type ScreenId, type UiSettings } from '../shared/contracts.js';
import { ApprovalWindow } from './approval-window.js';
import { ApprovalRecovery, mayShowApproval } from './approval-recovery.js';
import { Companion } from './companion.js';
import { runControl } from './control.js';
import { DaemonLink, resolveConnection } from './daemon-link.js';
import { restartEngine } from './engine-restart.js';
import { liveControlConfig } from './control-config.js';
import { readAppBuild } from './instance.js';
import { devModeSpec, ownerControlSpec, permissionsSpec, remoteLinkSpec } from './desktop-api.js';
import { enableDeveloperMode } from './dev-mode.js';
import { enableRemoteLink } from './remote-link.js';
import { managePermissions, type PermissionsDeps } from './permissions.js';
import { DUPLICATE_EXIT_CODE, duplicateNotice, logDuplicate, readInstance, sameCopy, userDataPath, writeInstance, type UiInstance } from './single-instance.js';
import { parsePendingApprovals, validateControl } from '../shared/desktop-api.js';
import type { PermissionsControl } from '../shared/permissions.js';
import { handleApi, mainWindowOnly } from './local-api.js';
import { MonitorWindow } from './monitor.js';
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

// A development run has its own data folder (and so its own single-instance lock): it can run beside the installed window. The environment may name the folder.
app.setPath('userData', userDataPath(app.getPath('userData'), app.isPackaged, process.env.NAS_AGENT_UI_USER_DATA));

const instanceFile = join(app.getPath('userData'), 'ui-instance.json');
const duplicateLog = join(app.getPath('userData'), 'ui-single-instance.log');
const selfInstance = (): UiInstance => ({ pid: process.pid, ...appBuild(), exe: process.execPath, packaged: app.isPackaged, startedAt: new Date().toISOString() });

if (app.requestSingleInstanceLock()) writeInstance(instanceFile, selfInstance());
else {
  // Never a silent exit: say who is already running (a record the running window left), write it down, and leave with the duplicate code.
  const self = selfInstance();
  const running = readInstance(instanceFile);
  const notice = duplicateNotice(self, running, Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase().startsWith('ar'));
  const line = `second window refused: this v${self.version} (${self.commit}) pid ${self.pid} ${self.exe}; running ${running ? `v${running.version} (${running.commit}) pid ${running.pid} ${running.exe}` : 'unknown'}`;
  logDuplicate(duplicateLog, line);
  console.error(line);
  // The same copy opened again: the running window shows itself (second-instance below), so only a different copy gets the message.
  if (process.env.NAS_AGENT_UI_NO_DIALOG !== '1' && !sameCopy(self, running)) dialog.showErrorBox(notice.title, notice.message);
  app.exit(DUPLICATE_EXIT_CODE);
}

const settings = new SettingsStore(join(app.getPath('userData'), 'ui-settings.json'));
const iconCache = new Map<string, string | null>();
const resolveAppIcon = async (filePath: string): Promise<string | null> => {
  const key = filePath.toLowerCase();
  if (iconCache.has(key)) return iconCache.get(key) ?? null;
  if (!existsSync(filePath)) { iconCache.set(key, null); return null; }
  try {
    const img = await app.getFileIcon(filePath, { size: 'normal' });
    const dataUrl = img.isEmpty() ? null : img.toDataURL();
    iconCache.set(key, dataUrl);
    return dataUrl;
  } catch {
    iconCache.set(key, null);
    return null;
  }
};
const probes = createProbes(projectRoot, () => controlConfigPath(), resolveAppIcon);
let link: DaemonLink;
let mainWindow: BrowserWindow | undefined;
let companion: Companion;
let monitor: MonitorWindow;
let approval: ApprovalWindow;
let approvalRecovery: ApprovalRecovery;
let tray: Tray | undefined;
let trayStateListener: (() => void) | undefined;
let pendingScreen: ScreenId | undefined;
let quitting = false;
let voice: VoiceGlue | undefined;

const configPath = (): string => resolve(process.env.NAS_AGENT_CONFIG ?? join(projectRoot, 'data', 'config.json'));

/** The config control commands use: the running daemon's own config (electron/control-config.ts). */
const controlConfigPath = (): string => liveControlConfig(configPath());

/** This window's own build, read from VERSION.json of the install (written by the installer from the real Git commit); a development run says "unknown". */
function appBuild(): { version: string; commit: string } { return readAppBuild(dirname(app.getAppPath()), app.getVersion()); }

function startLink(): DaemonLink {
  const options = { app: appBuild(), resolve: () => resolveConnection(configPath()) };
  return new DaemonLink(resolveConnection(configPath()), options);
}

/** The native side of "Enable Developer Mode": the owner's folder dialog and confirmation (electron/dev-mode.ts decides the order). */
function developerModeDeps(): Parameters<typeof enableDeveloperMode>[1] {
  const arabic = settings.load().language === 'ar' || (settings.load().language === 'system' && app.getLocale().toLowerCase().startsWith('ar'));
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  return {
    run: (args) => {
      const spec = devModeSpec(args, projectRoot, controlConfigPath());
      return spec ? runControl(spec) : Promise.resolve({ ok: false as const, error: 'Refused' });
    },
    pickProject: async (projects) => {
      if (projects.length === 1) return projects[0];
      if (projects.length <= 8) {
        const labels = projects.map((folder) => folder.split(/[\\/]/).filter(Boolean).pop() ?? folder);
        const cancelId = labels.length;
        const options = {
          type: 'question' as const,
          buttons: [...labels, arabic ? 'إلغاء' : 'Cancel'],
          defaultId: cancelId,
          cancelId,
          noLink: true,
          title: arabic ? 'اختر مشروعاً مؤهلاً لوضع المطوّر' : 'Choose an eligible project for Developer Mode',
          message: arabic ? 'المشاريع المؤهلة داخل المجلدات المصرح بها فقط:' : 'Only eligible projects inside your authorized folders are shown:',
          detail: projects.join('\n'),
        };
        const answer = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
        return answer.response >= 0 && answer.response < projects.length ? projects[answer.response] : undefined;
      }
      const defaultPath = dirname(projects[0]!);
      const options = { title: arabic ? 'اختر مجلد مشروع مؤهل لوضع المطوّر' : 'Choose an eligible project folder for Developer Mode', properties: ['openDirectory' as const], defaultPath };
      const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
      return picked.canceled ? undefined : picked.filePaths[0];
    },
    pickFolder: async (defaultPath) => {
      const options = { title: arabic ? 'اختر مجلد المشروع لوضع المطوّر' : 'Choose the project folder for Developer Mode', properties: ['openDirectory' as const], ...(defaultPath ? { defaultPath } : {}) };
      const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
      return picked.canceled ? undefined : picked.filePaths[0];
    },
    confirm: async ({ folder, hours }) => {
      const options = {
        type: 'warning' as const, buttons: arabic ? ['تفعيل', 'إلغاء'] : ['Enable', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
        title: arabic ? 'تفعيل وضع المطوّر' : 'Enable Developer Mode',
        message: arabic ? `تفعيل وضع المطوّر لمدة ${hours} ساعة على هذا المجلد فقط؟` : `Enable Developer Mode for ${hours} hour(s) on this folder only?`,
        detail: arabic
          ? `${folder}\n\nيُشغَّل داخل المجلد: tests وbuild وحذف ملفات المشروع المسموح بها، دون طلب موافقة.\nلا يشمل: الأسرار، إعدادات الوكيل، مجلدات الحالة، الشبكة، والتثبيت. تبقى هذه تتطلب موافقتك.\nهذا ليس sandbox: ما يُشغَّل يعمل بصلاحياتك. يمكن إيقافه فوراً من الـ Footer.`
          : `${folder}\n\nInside the folder, tests, builds and deleting allowed project files run without asking.\nNot covered: secrets, agent settings, state folders, network, installs. Those still need your approval.\nThis is not a sandbox: what runs has your rights. You can switch it off at once from the footer.`,
      };
      const answer = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
      return answer.response === 0;
    },
    refresh: () => link.refreshIdentity(),
  };
}

/** The native side of "Link this PC": the owner's confirmation, naming the relay (electron/remote-link.ts decides the order). */
function remoteLinkDeps(): Parameters<typeof enableRemoteLink>[0] {
  const arabic = settings.load().language === 'ar' || (settings.load().language === 'system' && app.getLocale().toLowerCase().startsWith('ar'));
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  return {
    run: (args) => {
      const spec = remoteLinkSpec(args, projectRoot, controlConfigPath());
      return spec ? runControl(spec) : Promise.resolve({ ok: false as const, error: 'Refused' });
    },
    confirm: async ({ relayHost }) => {
      const options = {
        type: 'question' as const, buttons: arabic ? ['ربط هذا الجهاز', 'إلغاء'] : ['Link this PC', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
        title: arabic ? 'ربط هذا الجهاز' : 'Link this PC',
        message: arabic ? `ربط هذا الجهاز بالخادم الوسيط ${relayHost}؟` : `Link this PC to the relay ${relayHost}?`,
        detail: arabic
          ? 'سيسجَّل هذا الجهاز لدى الخادم الوسيط بمفتاحه العام، ويفتح اتصالاً صادراً إليه.\nلا يصل أحد إلى الجهاز بهذا وحده: كل حساب ChatGPT أو Claude يحتاج رمز موافقة تُدخله أنت هنا.\nما يُسمح به عن بُعد تحدده صفحة «الصلاحيات». يمكنك فصل الجهاز في أي وقت من هذه الشاشة.'
          : 'This PC will register with the relay under its public key and open one outbound connection to it.\nThat alone lets nobody in: each ChatGPT or Claude account needs an approval code that you type here.\nWhat a linked account may do is set on the Permissions page. You can unlink this PC from this screen at any time.',
      };
      const answer = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
      return answer.response === 0;
    },
  };
}

/** The native side of Permissions & Access: file and folder dialogs and the owner's confirmations (electron/permissions.ts decides the order). */
function permissionsDeps(): PermissionsDeps {
  const arabic = settings.load().language === 'ar' || (settings.load().language === 'system' && app.getLocale().toLowerCase().startsWith('ar'));
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  const open = async (options: Electron.OpenDialogOptions): Promise<string | undefined> => {
    const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    return picked.canceled ? undefined : picked.filePaths[0];
  };
  const ask = async (options: Electron.MessageBoxOptions): Promise<boolean> => {
    const answer = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    return answer.response === 0;
  };
  return {
    run: (args) => {
      const spec = permissionsSpec(args, projectRoot, controlConfigPath());
      return spec ? runControl(spec) : Promise.resolve({ ok: false as const, error: 'Refused' });
    },
    pickFile: () => open({ title: arabic ? 'اختر ملف الإعدادات السابق (config.json) لاستيراد صلاحياته' : 'Choose the earlier configuration (config.json) to import its permissions from', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] }),
    pickFolder: (kind) => open({ title: arabic ? (kind === 'write' ? 'اختر مجلداً للقراءة والكتابة' : 'اختر مجلداً للقراءة') : (kind === 'write' ? 'Choose a folder to allow reading and writing' : 'Choose a folder to allow reading'), properties: ['openDirectory'] }),
    confirm: (request) => {
      if (request.kind === 'broad') {
        return ask({
          type: 'warning', buttons: arabic ? ['أقرّ بهذا المجلد الواسع', 'إلغاء'] : ['Acknowledge this broad folder', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
          title: arabic ? 'مجلد واسع' : 'Broad folder',
          message: arabic ? 'هذا المجلد واسع (قرص أو مجلد من المستوى الأعلى أو مجلد المستخدم أو يحوي حالة الوكيل). الإقرار به يمنح وصولاً لكل ما فيه.' : 'This folder is broad (a drive, a top-level folder, the home folder or one that holds agent state). Acknowledging it grants access to everything in it.',
          detail: `${request.folder}\n\n${arabic ? 'الأفضل اختيار مجلد المشروع نفسه. إعدادات الوكيل والأسرار ومجلدات الحالة تبقى محمية ولا يمكن إضافتها.' : 'A project folder is the better choice. Agent settings, secrets and state folders stay protected and cannot be added.'}`,
        });
      }
      if (request.kind === 'revoke') {
        return ask({
          type: 'warning', buttons: arabic ? ['العودة إلى config.json', 'إلغاء'] : ['Go back to config.json', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
          title: arabic ? 'إلغاء السياسة المعتمدة' : 'Revoke the approved policy',
          message: arabic ? 'إلغاء السياسة المعتمدة والعودة إلى صلاحيات config.json؟' : 'Revoke the approved policy and use the permissions in config.json again?',
          detail: arabic ? 'تسري فوراً إذا كانت الخدمة تعمل، وتُحفَظ السياسة الملغاة في سجل التاريخ. لا يُحذف شيء آخر.' : 'Takes effect immediately when the daemon is running. The revoked policy is kept in the history. Nothing else is deleted.',
        });
      }
      const shown = request.lines.slice(0, 30);
      const more = request.lines.length - shown.length;
      return ask({
        type: 'warning', buttons: arabic ? ['اعتماد الصلاحيات', 'إلغاء'] : ['Approve permissions', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
        title: arabic ? 'اعتماد الصلاحيات' : 'Approve permissions',
        message: arabic ? `اعتماد هذه التغييرات؟ (${request.digest.slice(0, 12)})` : `Approve these changes? (${request.digest.slice(0, 12)})`,
        detail: `${shown.join('\n') || (arabic ? '(لا فرق عن المعمول به)' : '(no difference from what is in force)')}${more > 0 ? `\n… +${more}` : ''}\n\n${arabic ? 'تسري فوراً إذا كانت الخدمة تعمل. الأسرار وإعدادات الوكيل لا تدخل في هذه السياسة.' : 'Takes effect immediately when the daemon is running. Secrets and agent settings are never part of this policy.'}`,
      });
    },
    refresh: () => link.refreshIdentity(),
    runningDigest: () => link.state.diagnostics?.daemon?.permissions?.digest ?? null,
    isOnline: () => link.state.link === 'online',
  };
}

type Sender = 'main' | 'companion' | 'monitor' | 'approval' | null;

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

/** Only our own windows' main frames (the main window, the companion, the live monitor and the approval window) may call the main process; anything else (a subframe, a navigated frame, a webview) is refused. */
function senderOf(event: IpcMainInvokeEvent | IpcMainEvent): Sender {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return null;
  const url = event.senderFrame.url ?? '';
  if (!isAllowedUrl(url)) return null;
  if (mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents) return 'main';
  if (companion?.isSender(event.sender)) return 'companion';
  if (monitor?.isSender(event.sender)) return 'monitor';
  if (approval?.isSender(event.sender)) return 'approval';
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
  window.on('closed', () => {
    mainWindow = undefined;
    // The hidden live monitor is still a window, so the app would never see "all windows closed": without a tray or a companion, closing the main window quits.
    if (!quitting && !tray && !companion?.isVisible()) { quitting = true; app.quit(); }
  });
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
      { label: labels.monitor(monitor.isVisible()), click: () => { monitor.toggle(); refresh(); } },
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

/** Remembers where the owner left the approval window and tells the other windows, so the Settings screen never sends a stale position back. */
function saveApprovalPosition(position: { x: number; y: number }): void {
  const current = settings.load();
  const saved = settings.save({ ...current, notifications: { ...notificationsOf(current), x: Math.round(position.x), y: Math.round(position.y) } });
  broadcast(IPC.settings, saved);
}

/** The approval window follows the owner's notification settings: switched off, it stays hidden (the monitor still lists what waits). */
function applyNotifications(before: UiSettings | null, after: UiSettings): void {
  const was = before ? notificationsOf(before) : null;
  const now = notificationsOf(after);
  if (!now.popup) approval?.hide();
  else if (was && !was.popup) void approvalRecovery?.reconcile();
  // A chosen placement moves the window there (the spot it was dragged to is forgotten by the settings screen); the notice applies at once.
  if (was && was.x !== undefined && now.x === undefined) approval?.resetPosition();
  else if (was && was.placement !== now.placement && now.x === undefined) approval?.resetPosition();
  approval?.applyPrefs();
}

app.whenReady().then(() => {
  link = startLink();
  companion = new Companion({ root, preload, devServer, read: () => settings.load().companion, save: saveCompanion, permit: (contents, permission, details) => voice?.permit(contents, permission, details) ?? false });
  monitor = new MonitorWindow({ root, preload, devServer, background: () => (nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light) });
  approval = new ApprovalWindow({
    root, preload, devServer, background: () => (nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light),
    savedPosition: () => { const { x, y } = notificationsOf(settings.load()); return x !== undefined && y !== undefined ? { x, y } : null; },
    savePosition: saveApprovalPosition,
    prefs: () => { const { placement, notice } = notificationsOf(settings.load()); return { placement, notice }; },
  });
  approvalRecovery = new ApprovalRecovery({
    online: () => link.state.link === 'online',
    popupEnabled: () => notificationsOf(settings.load()).popup,
    readPending: async () => parsePendingApprovals(await link.callTool('approvals_pending', {})).pendingApprovals.map((item) => item.id),
    showApproval: () => approval.show(),
    showMonitor: () => monitor.show(),
    warn: (error) => console.warn('Pending approval recovery failed:', error instanceof Error ? error.message : String(error)),
  });
  voice = registerVoice({ root, isOwnWindow: (event) => senderOf(event) !== null, isOwnContents: (contents) => (mainWindow !== undefined && !mainWindow.isDestroyed() && contents === mainWindow.webContents) || companion.isSender(contents) });

  ipcMain.handle(IPC.snapshot, (event) => {
    if (!senderOf(event)) throw new Error('Refused');
    const current = settings.load();
    return { state: link.state, feed: link.feed, settings: current, systemLanguage: app.getLocale(), firstRun: current.setup.completedAt === null };
  });
  ipcMain.handle(IPC.setSettings, (event, value: unknown) => {
    if (!senderOf(event)) throw new Error('Refused');
    const before = settings.load();
    const saved: UiSettings = settings.save(value);
    applyNotifications(before, saved);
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
  ipcMain.handle(IPC.control, async (event, method: unknown) => {
    if (!senderOf(event)) throw new Error('Refused');
    // Switching Developer Mode on is the one command that widens what the daemon may do: the folder and the consent come from native dialogs here, never from the page.
    // Only the main window may ask for it.
    const request = validateControl(method);
    if (request !== null && typeof request === 'object' && request.method === 'dev-mode-on') {
      if (senderOf(event) !== 'main') return { ok: false, error: 'Developer Mode can be switched on from the main window only.' };
      return enableDeveloperMode(request.hours, developerModeDeps());
    }
    // Linking this PC to the relay is the owner's consent to be reachable: it is asked in a native dialog here, and only from the main window.
    if (request !== null && typeof request === 'object' && request.method === 'remote-link-on') {
      if (senderOf(event) !== 'main') return { ok: false, error: 'This PC can be linked from the main window only.' };
      return enableRemoteLink(remoteLinkDeps());
    }
    // Permissions & Access: the owner's flow with native dialogs (electron/permissions.ts). The main window only; the companion, monitor and approval pages never manage permissions.
    if (request !== null && typeof request === 'object' && request.method.startsWith('permissions-')) {
      if (senderOf(event) !== 'main') return { ok: false, error: 'Permissions can be managed from the main window only.' };
      return managePermissions(request as PermissionsControl, permissionsDeps());
    }
    // Restarting the engine and changing a standing approval rule are the owner's actions in the main window only.
    if (request !== null && typeof request === 'object' && (request.method === 'engine-restart' || request.method === 'approval-rule-revoke' || request.method === 'approval-rule-expiry')
      && senderOf(event) !== 'main') return { ok: false, error: 'This can be done from the main window only.' };
    if (request !== null && typeof request === 'object' && request.method === 'engine-restart') {
      const reply = await restartEngine({ port: () => { const c = resolveConnection(controlConfigPath()); return 'error' in c ? null : c.port; } });
      await link.refreshIdentity();
      return reply;
    }
    // Halt and resume, and the desktop emergency stop, resume, approve and deny (approval ids must be UUIDs), and switching Developer Mode off: the daemon's own command line.
    const spec = ownerControlSpec(method, projectRoot, controlConfigPath());
    if (!spec) return { ok: false, error: 'Only halt, resume and the desktop owner commands are allowed.' };
    const result = await runControl(spec);
    // The footer shows Developer Mode from the daemon's /health: read it again now so the chip disappears the moment the switch is off.
    if (method !== null && typeof method === 'object' && (method as { method?: unknown }).method === 'dev-mode-off') await link.refreshIdentity();
    return result;
  });
  ipcMain.on(IPC.openApp, (event, screen: unknown) => {
    if (!senderOf(event)) return;
    showMain(typeof screen === 'string' ? (screen as ScreenId) : undefined);
  });

  // The approval window reports how many requests wait (zero hides it) and asks to come back for a reminder: its own page only.
  ipcMain.on(IPC.approvalSync, (event, waiting: unknown) => {
    if (senderOf(event) !== 'approval' || typeof waiting !== 'number' || !Number.isFinite(waiting)) return;
    if (waiting <= 0) approval.hide();
  });
  ipcMain.on(IPC.approvalShow, (event) => {
    if (mayShowApproval(senderOf(event), notificationsOf(settings.load()).popup)) approval.show();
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

  link.on('state', (state) => {
    broadcast(IPC.state, state);
    approvalRecovery.onConnection(state.link === 'online');
  });
  link.on('event', (entry) => broadcast(IPC.event, entry));
  // The live monitor comes forward by itself when a command starts. A request waiting for the owner opens the separate approval window instead
  // (the monitor only when the owner switched that window off in the notification settings), so the monitor can stay hidden.
  link.on('event', (entry: FeedEntry) => {
    if (entry.event.type === 'run.started') monitor.show();
    else if (entry.event.type === 'approval.requested') {
      if (approvalRecovery.hasSeen(entry.event.id)) return;
      approvalRecovery.markShown(entry.event.id);
      if (notificationsOf(settings.load()).popup) approval.show(); else monitor.show();
    }
  });
  link.start();
  createMainWindow();
  const initial = parseSettings(settings.load());
  if (initial.companion.tray) buildTray();
  if (initial.companion.enabled) companion.show();
  monitor.show();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createMainWindow(); else showMain(); });
});

app.on('second-instance', () => showMain());
app.on('before-quit', () => { quitting = true; link?.stop(); companion?.destroy(); monitor?.destroy(); approval?.destroy(); destroyTray(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin' && (quitting || !tray)) app.quit(); });
