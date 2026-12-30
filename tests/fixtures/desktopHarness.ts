import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { vi } from 'vitest';

const require = createRequire(import.meta.url);
export function desktopHarness(success = true, failure = '', documentName = '새 문서.hwpx', deferReady = false, startupUpdate?: any) {
  const handlers = new Map<string, (...args: any[]) => any>();
  // A fresh user data folder per harness. A fixed path is writable on some machines (Linux as root), and then
  // one test's 나중에 (update-postponed.json) silently skips the startup prompt in every later test.
  const userData = mkdtempSync(path.join(tmpdir(), 'hancraft-userdata-'));
  const readyCallbacks: (() => void)[] = [];
  let licenseOptions: any;
  let options: any;
  const win = {
    webContents: {
      // The close check runs on the frame itself; tests set and count it through webContents.executeJavaScript.
      mainFrame: { url: '', executeJavaScript: (code: string): Promise<unknown> => win.webContents.executeJavaScript(code) }, setWindowOpenHandler: vi.fn(), on: vi.fn(),
      focus: vi.fn(), send: vi.fn(), paste: vi.fn(), cut: vi.fn(), copy: vi.fn(), selectAll: vi.fn(), undo: vi.fn(), redo: vi.fn(),
      session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
      executeJavaScript: vi.fn(async (_code?: string): Promise<unknown> => true),
      print: vi.fn((_options: any, callback: (success: boolean, reason: string) => void) => callback(success, failure)),
      printToPDF: vi.fn(),
    },
    once: vi.fn(), on: vi.fn(), close: vi.fn(), showInactive: vi.fn(), isDestroyed: vi.fn(() => false), getTitle: vi.fn(() => documentName),
    loadURL: vi.fn((url: string) => { win.webContents.mainFrame.url = url; }),
  };
  const electron = {
    app: { getVersion: () => startupUpdate?.currentVersion ?? '0.6.1', getPath: vi.fn(() => userData), isPackaged: Boolean(startupUpdate), isReady: () => false, setName: vi.fn(), quit: vi.fn(), relaunch: vi.fn(), whenReady: () => ({ then: (ready: () => void) => deferReady ? readyCallbacks.push(ready) : ready() }), on: vi.fn() },
    BrowserWindow: function (value: any) { options = value; return win; },
    dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn(), showMessageBox: vi.fn(async (_window: any, _options: any) => ({ response: 1 })), showMessageBoxSync: vi.fn((_window: any, _options: any) => 2) },
    ipcMain: { handle: (channel: string, handler: (...args: any[]) => any) => handlers.set(channel, handler) },
    Menu: { buildFromTemplate: (template: any) => template, setApplicationMenu: vi.fn() },
    session: { defaultSession: { protocol: { handle: vi.fn() } } }, net: { fetch: startupUpdate?.fetchImpl ?? vi.fn() },
    shell: { openPath: vi.fn(async (_path: string) => ''), openExternal: vi.fn(async (_url: string) => {}) },
  };
  const main = require.resolve('../../electron/main.cjs');
  const localRequire = createRequire(main);
  const fs = localRequire('node:fs/promises');
  const fsMock = {
    ...fs, access: vi.fn(async () => {}),
    stat: (file: unknown, ...args: unknown[]) => file === '/unit-only/Resources/JaegeulUpdater.app/Contents/MacOS/JaegeulUpdater'
      ? Promise.resolve({ isFile: () => true, size: 1 }) : fs.stat(file, ...args),
  };
  const getInstalledFonts = vi.fn(async () => ['함초롬바탕', '함초롬돋움']);
  const installWindowControls = vi.fn();
  const maintenance = { unref: vi.fn(), on: vi.fn() };
  const spawn = vi.fn(() => maintenance);
  const license = { sendFeedback: vi.fn(async (value: any) => ({ status: 'accepted', feedbackId: value.requestId })), productKey: vi.fn((): string | undefined => 'JG-DEMO-KEY-NOT-REAL'), status: vi.fn(() => ({ status: 'active' })), start: vi.fn(async () => ({ status: 'active' })), activate: vi.fn(async () => ({ status: 'active' })), refresh: vi.fn(async () => ({ status: 'active' })), allows: vi.fn((_command: string) => true), dispose: vi.fn() };
  runInNewContext(readFileSync(main, 'utf8'), {
    require: (name: string) => name === 'node:child_process' ? { ...localRequire(name), spawn } : name === 'electron' ? electron : name === 'node:fs/promises' ? fsMock : name === '../updater/update-config.json' && startupUpdate ? startupUpdate.config : name === './font-catalog.cjs' ? { getInstalledFonts } : name === './license-client.cjs' ? { createLicenseClient: (value: any) => { licenseOptions = value; return license; } } : name === './window-controls.cjs' ? { installWindowControls } : localRequire(name),
    __dirname: path.dirname(main), process: { platform: 'darwin', env: {}, resourcesPath: '/unit-only/Resources', getSystemVersion: () => '14.6.1' },
    setTimeout, clearTimeout,
    setInterval: (callback: () => void, ms: number) => setInterval(callback, ms),
  });
  const event = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
  return { win, electron, options, event, handlers, getInstalledFonts, license, installWindowControls, spawn, maintenance, onLicenseState: (state: any) => licenseOptions.onState(state), ready: () => readyCallbacks.forEach(callback => callback()) };
}
