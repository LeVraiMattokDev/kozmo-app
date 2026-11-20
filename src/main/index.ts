/**
 * The main process: window, security policy, IPC, and the core's lifecycle.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  BrowserWindow,
  Menu,
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  safeStorage,
  screen,
  session,
  shell,
  type WebContents,
} from 'electron';
import type { EventName, EventPayload } from '../shared/api';
import { describeError } from '../shared/errors';
import { checkEventPayload, dispatchCall, ipcChannels, type EventSink } from '../shared/ipc';
import type { WindowState } from '../shared/model';
import type { AgentTimeouts } from './agents/manager';
import { Core, type Platform } from './core';
import { createSecretStore } from './secrets';
import { contentSecurityPolicy, isAllowedRendererRequest, isSafeExternalUrl } from './security';
import { isVisibleOnSomeDisplay, loadWindowBounds, saveWindowBounds } from './window-state';

// --- Paths and flags ---------------------------------------------------------------------------

// Tests and side-by-side runs use their own data directory. Must happen before anything reads it.
const userDataOverride = process.env['KOZMO_USER_DATA_DIR'];
if (userDataOverride) app.setPath('userData', path.resolve(userDataOverride));

const devServerUrl = !app.isPackaged ? (process.env['ELECTRON_RENDERER_URL'] ?? null) : null;
const devServerOrigin = devServerUrl ? new URL(devServerUrl).origin : null;
/** The folder the interface was built into: the only files of this machine it may load. */
const rendererDir = path.join(import.meta.dirname, '../renderer');
const isDevelopment = !app.isPackaged || process.env['KOZMO_ENABLE_FAKE_AGENT'] === '1';
const userData = app.getPath('userData');
const logDir = path.join(userData, 'logs');

function log(message: string): void {
  const line = `${new Date().toISOString()} ${message}\n`;
  try {
    mkdirSync(logDir, { recursive: true });
    appendFileSync(path.join(logDir, 'main.log'), line);
  } catch {
    // Logging must never take the app down; fall through to the console.
  }
  if (!app.isPackaged) process.stderr.write(line);
}

function envNumber(name: string): number | undefined {
  const value = process.env[name];
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/** Shorter agent timeouts for end-to-end tests. */
function testTimeouts(): Partial<AgentTimeouts> {
  const timeouts: Partial<AgentTimeouts> = {};
  const cancelGraceMs = envNumber('KOZMO_CANCEL_GRACE_MS');
  const inactivityMs = envNumber('KOZMO_INACTIVITY_MS');
  if (cancelGraceMs !== undefined) timeouts.cancelGraceMs = cancelGraceMs;
  if (inactivityMs !== undefined) timeouts.inactivityMs = inactivityMs;
  return timeouts;
}

// --- Process-wide security ---------------------------------------------------------------------

app.enableSandbox();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  start();
}

function start(): void {
  let mainWindow: BrowserWindow | null = null;
  let core: Core | null = null;
  let shutdownStarted = false;
  let shutdownDone = false;

  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.on('web-contents-created', (_event, contents) => hardenWebContents(contents));

  const events: EventSink = {
    emit<E extends EventName>(name: E, payload: EventPayload<E>): void {
      if (name === 'settings.changed')
        applyWindowTheme((payload as EventPayload<'settings.changed'>).settings.theme);
      if (isDevelopment) {
        const problem = checkEventPayload(name, payload);
        if (problem) log(`Event ${name} does not match its schema: ${problem}`);
      }
      const contents = mainWindow?.webContents;
      if (contents && !contents.isDestroyed()) contents.send(ipcChannels.event, name, payload);
    },
  };

  const windowState = (): WindowState => ({
    maximized: mainWindow?.isMaximized() ?? false,
    fullScreen: mainWindow?.isFullScreen() ?? false,
    focused: mainWindow?.isFocused() ?? false,
  });

  const platform: Platform = {
    isDevelopment,
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    openExternal: (url) => shell.openExternal(url),
    copyText: async (text) => {
      await clipboard.writeText(text);
    },
    async pickFolder(title) {
      const options: Electron.OpenDialogOptions = {
        properties: ['openDirectory', 'createDirectory'],
        ...(title ? { title } : {}),
      };
      const result = mainWindow
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    async pickFilesToUpload() {
      const options: Electron.OpenDialogOptions = { properties: ['openFile', 'multiSelections'] };
      const result = mainWindow
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);
      return result.canceled ? [] : result.filePaths;
    },
    async pickSaveLocation(defaultName) {
      const options: Electron.SaveDialogOptions = {
        defaultPath: path.join(app.getPath('downloads'), defaultName),
      };
      const result = mainWindow
        ? await dialog.showSaveDialog(mainWindow, options)
        : await dialog.showSaveDialog(options);
      return result.canceled || result.filePath === '' ? null : result.filePath;
    },
    window: {
      getState: windowState,
      minimize: () => mainWindow?.minimize(),
      toggleMaximize: () => {
        if (!mainWindow) return;
        if (mainWindow.isMaximized()) mainWindow.unmaximize();
        else mainWindow.maximize();
      },
      close: () => mainWindow?.close(),
    },
    quit: () => app.quit(),
    secrets: createSecretStore({
      keychain: {
        // On Linux without a keyring Electron falls back to a fixed key; that is not a keychain.
        isAvailable: async () =>
          (await safeStorage.isAsyncEncryptionAvailable()) &&
          (process.platform !== 'linux' ||
            safeStorage.getSelectedStorageBackend() !== 'basic_text'),
        encrypt: async (text) => new Uint8Array(await safeStorage.encryptStringAsync(text)),
        decrypt: async (data) => (await safeStorage.decryptStringAsync(Buffer.from(data))).result,
      },
      keyFile: path.join(userData, 'secrets.key'),
      allowKeyFile: process.platform === 'linux',
    }),
  };

  ipcMain.handle(ipcChannels.call, async (event, name: unknown, input: unknown) => {
    // Only the app's own top frame may call the core.
    if (
      !mainWindow ||
      event.sender !== mainWindow.webContents ||
      event.senderFrame !== mainWindow.webContents.mainFrame
    ) {
      return { ok: false, error: { code: 'VALIDATION', message: 'Not allowed.' } };
    }
    if (!core) return { ok: false, error: { code: 'APP_CLOSING', message: 'Kozmo is closing.' } };
    return dispatchCall(core.handlers, name, input, undefined, {
      validateOutput: isDevelopment,
      onUnexpectedError: (callName, error) =>
        log(`Call ${callName} failed: ${describeError(error)}`),
    });
  });

  app.on('before-quit', (event) => {
    if (shutdownDone) return;
    event.preventDefault();
    if (shutdownStarted) return;
    shutdownStarted = true;
    const finish = (): void => {
      shutdownDone = true;
      app.quit();
    };
    // Never hang on quit: stop waiting after a few seconds.
    const timer = setTimeout(() => {
      log('Shutdown took too long; quitting anyway.');
      finish();
    }, 8000);
    void (core?.shutdown() ?? Promise.resolve())
      .catch((error: unknown) => log(`Shutdown failed: ${describeError(error)}`))
      .finally(() => {
        clearTimeout(timer);
        core = null;
        finish();
      });
  });

  app.on('window-all-closed', () => app.quit());

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => app.quit());
  }

  void app.whenReady().then(() => {
    const defaultSession = session.defaultSession;
    defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    );
    defaultSession.setPermissionCheckHandler(() => false);
    // No remote content and no other file of this machine: only the interface's own files, the
    // dev server in development, and data/blob URLs.
    defaultSession.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !isAllowedRendererRequest(details.url, rendererDir, devServerOrigin) });
    });
    defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [contentSecurityPolicy(devServerOrigin)],
        },
      });
    });

    core = new Core({
      dataDir: userData,
      platform,
      events,
      nodeExecutable: process.execPath,
      fakeAgentPath:
        process.env['KOZMO_FAKE_AGENT_PATH'] ??
        path.join(app.getAppPath(), 'tests', 'fake-agent', 'agent.mjs'),
      includeDevelopmentProviders: isDevelopment,
      timeouts: testTimeouts(),
      log,
      computerDir: app.isPackaged
        ? path.join(process.resourcesPath, 'computer')
        : path.join(app.getAppPath(), 'computer'),
      ...(process.env['KOZMO_ENGINE_PREFIX']
        ? { enginePrefix: process.env['KOZMO_ENGINE_PREFIX'] }
        : {}),
    });

    // The native window frame follows the theme chosen in Kozmo.
    void Promise.resolve(core.handlers['settings.get']({}, undefined))
      .then((settings) => applyWindowTheme(settings.theme))
      .catch(() => undefined);
    mainWindow = createWindow();
    for (const name of [
      'maximize',
      'unmaximize',
      'enter-full-screen',
      'leave-full-screen',
      'focus',
      'blur',
    ] as const) {
      mainWindow.on(name as 'maximize', () =>
        events.emit('window.changed', { state: windowState() }),
      );
    }
    mainWindow.on('closed', () => {
      mainWindow = null;
    });
  });

  function createWindow(): BrowserWindow {
    const boundsFile = path.join(userData, 'window.json');
    const saved = loadWindowBounds(boundsFile);
    const displays = screen.getAllDisplays().map((d) => d.workArea);
    const position =
      saved && isVisibleOnSomeDisplay(saved, displays) ? { x: saved.x, y: saved.y } : {};
    const window = new BrowserWindow({
      width: saved?.width ?? 1280,
      height: saved?.height ?? 820,
      ...position,
      minWidth: 720,
      minHeight: 480,
      show: false,
      title: 'Kozmo',
      // The interface's canvas colour, so the window never flashes another colour.
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#101115' : '#fbfbfc',
      autoHideMenuBar: true,
      // A packaged Linux build names its own icon: an AppImage that was never added to the
      // menu has no desktop entry to take one from.
      ...(process.platform === 'linux' && app.isPackaged
        ? { icon: path.join(process.resourcesPath, 'icon.png') }
        : {}),
      // macOS: the interface draws the top bar and leaves room for the traffic lights, which
      // sit centred in its 48 px header. Windows and Linux keep the system frame, which handles
      // snapping, resizing edges and window managers best.
      ...(process.platform === 'darwin'
        ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 18, y: 17 } }
        : {}),
      webPreferences: {
        preload: path.join(import.meta.dirname, '../preload/index.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        spellcheck: true,
        navigateOnDragDrop: false,
      },
    });
    if (saved?.maximized) window.maximize();
    // Shown on its first painted frame. Some Wayland compositors never report that frame for a
    // hidden window, so the loaded page and a short delay also show it.
    const reveal = (): void => {
      if (!window.isDestroyed() && !window.isVisible()) window.show();
    };
    window.once('ready-to-show', reveal);
    window.webContents.once('did-finish-load', () => setTimeout(reveal, 150));
    setTimeout(reveal, 3000);

    const remember = (): void => {
      if (window.isDestroyed() || window.isMinimized() || window.isFullScreen()) return;
      const b = window.getNormalBounds();
      saveWindowBounds(boundsFile, { ...b, maximized: window.isMaximized() }, log);
    };
    window.on('close', remember);
    window.on('resized', remember);
    window.on('moved', remember);

    if (devServerUrl) void window.loadURL(devServerUrl);
    else void window.loadFile(path.join(rendererDir, 'index.html'));
    return window;
  }
}

/** Lets the system frame (title bar, menus, dialogs) use the theme chosen in Kozmo. */
function applyWindowTheme(theme: 'system' | 'dark' | 'light'): void {
  nativeTheme.themeSource = theme;
}

function hardenWebContents(contents: WebContents): void {
  // Links never open inside Kozmo: safe ones go to the system browser, the rest nowhere.
  contents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    const isApp =
      devServerOrigin !== null ? url.startsWith(devServerOrigin) : url.startsWith('file:');
    if (!isApp || url !== contents.getURL()) {
      event.preventDefault();
      if (isSafeExternalUrl(url)) void shell.openExternal(url);
    }
  });
  contents.on('will-redirect', (event) => event.preventDefault());
  // A right click offers cut, copy and paste where they apply: in fields, in terminals (which
  // hold a hidden field under the pointer) and on selected text.
  contents.on('context-menu', (_event, params) => {
    const template: Electron.MenuItemConstructorOptions[] = [];
    if (params.isEditable) {
      template.push(
        { role: 'cut', enabled: params.editFlags.canCut },
        { role: 'copy', enabled: params.editFlags.canCopy },
        { role: 'paste', enabled: params.editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll', enabled: params.editFlags.canSelectAll },
      );
    } else if (params.selectionText.trim() !== '') {
      template.push({ role: 'copy' });
    }
    if (template.length > 0) Menu.buildFromTemplate(template).popup();
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
}
