import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { access as checkAccess, chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

async function setup(access: typeof checkAccess, resourcesPath = '/unit-only/Resources') {
  const main = createRequire(import.meta.url).resolve('../electron/main.cjs');
  const local = createRequire(main);
  const handlers = new Map<string, (event: unknown) => Promise<void>>();
  const app = Object.assign(new EventEmitter(), {
    setName: vi.fn(), getPath: () => '/unit-only', getVersion: () => '0.9.7',
    whenReady: () => Promise.resolve(), quit: vi.fn(), relaunch: vi.fn(),
  });
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: { url: '' }, setWindowOpenHandler: vi.fn(), send: vi.fn(),
    session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
  });
  const win = Object.assign(new EventEmitter(), {
    webContents: contents, getTitle: () => '작업.hwpx', isDestroyed: () => false,
    loadURL: (url: string) => { contents.mainFrame.url = url; },
  });
  const dialog = { showMessageBoxSync: vi.fn(() => 2) }; // 취소
  const mocks: Record<string, unknown> = {
    electron: {
      app, dialog, BrowserWindow: function () { return win; },
      ipcMain: { handle: handlers.set.bind(handlers) },
      Menu: { buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn() },
      session: { defaultSession: { protocol: { handle: vi.fn() } } },
    },
    'node:fs/promises': { ...local('node:fs/promises'), access },
    './license-client.cjs': { createLicenseClient: () => ({ allows: () => true, start: vi.fn(), dispose: vi.fn() }) },
    './window-controls.cjs': { installWindowControls: vi.fn() },
    './diagnostics.cjs': { diagnostics: () => vi.fn() },
  };
  runInNewContext(readFileSync(main, 'utf8'), {
    require: (id: string) => mocks[id] ?? local(id),
    __dirname: path.dirname(main), process: { platform: 'darwin', env: {}, resourcesPath, getSystemVersion: () => '14.6.1' },
  });
  await Promise.resolve();

  const prepare = () => handlers.get('hancraft:quitForUpdate')!({ sender: contents, senderFrame: contents.mainFrame });
  return { app, contents, dialog, prepare };
}

it('stays open if the updater exists but cannot be executed', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'jaegeul-updater-'));
  try {
    const file = path.join(dir, 'JaegeulUpdater.app/Contents/MacOS/JaegeulUpdater');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '#!/bin/sh\nexit 0\n', { mode: 0o644 });
    const { app, prepare } = await setup(checkAccess, dir);
    await expect.soft(prepare()).rejects.toMatchObject({ code: 'EACCES' });
    expect.soft(app.quit).not.toHaveBeenCalled();
    app.emit('will-quit');
    expect.soft(app.relaunch).not.toHaveBeenCalled();
    await chmod(file, 0o755);
    const retry = await setup(checkAccess, dir);
    await retry.prepare();
    expect(retry.app.quit).toHaveBeenCalledOnce();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it.each(['directory', 'empty file'])('keeps editing if the updater executable was replaced by a %s', async kind => {
  const dir = await mkdtemp(path.join(tmpdir(), 'jaegeul-updater-dir-'));
  try {
    const file = path.join(dir, 'JaegeulUpdater.app/Contents/MacOS/JaegeulUpdater');
    await mkdir(path.dirname(file), { recursive: true });
    if (kind === 'directory') await mkdir(file);
    else await writeFile(file, '', { mode: 0o755 });
    const { app, prepare } = await setup(checkAccess, dir);
    await expect.soft(prepare()).rejects.toThrow(/업데이트/);
    expect.soft(app.quit).not.toHaveBeenCalled();
    app.emit('will-quit');
    expect(app.relaunch).not.toHaveBeenCalled();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it('honours a later quit cancellation while the updater executable check is still pending', async () => {
  let release!: () => void;
  const check = new Promise<void>(resolve => { release = resolve; });
  const access = vi.fn(() => check);
  const { app, contents, dialog, prepare } = await setup(access);
  const preparing = prepare();
  expect(access).toHaveBeenCalledOnce();
  // After saving, another edit triggers the unsaved changes prompt on a second Quit.
  app.emit('before-quit');
  const preventDefault = vi.fn();
  contents.emit('will-prevent-unload', { preventDefault });
  expect(dialog.showMessageBoxSync).toHaveBeenCalledOnce();
  expect(preventDefault).not.toHaveBeenCalled();
  release();
  await Promise.allSettled([preparing]);
  expect(app.quit).not.toHaveBeenCalled();
  // An unrelated normal exit later must not install the cancelled update.
  app.emit('will-quit');
  expect(app.relaunch).not.toHaveBeenCalled();
});
