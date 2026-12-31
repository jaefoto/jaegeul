// @vitest-environment node
import { generateKeyPairSync, sign } from 'node:crypto';
import { createRequire } from 'node:module';
import { afterEach, expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

function fixture() {
  const { win, electron: { app, dialog, BrowserWindow }, handlers, event } = desktopHarness();
  const emit = (name: string) => app.on.mock.calls.find(([type]) => type === name)![1]();
  // The harness reuses its mock window on activation. Select the latest listener.
  const close = () => win.on.mock.calls.filter(([type]) => type === 'close').at(-1)![1]({ preventDefault: vi.fn() });
  const closed = () => win.on.mock.calls.find(([type]) => type === 'closed')![1]();
  const request = (name: string) => handlers.get('hancraft:' + name)!(event);
  return { win, app, dialog, BrowserWindow, emit, close, closed, request };
}

afterEach(() => { vi.useRealTimers(); });

it('allows a fresh close after a hung dirty check and ignores a late reply', async () => {
  vi.useFakeTimers();
  const { win, app, dialog, request, emit, close } = fixture();
  let resume!: (value: boolean) => void;
  win.webContents.executeJavaScript.mockReturnValueOnce(new Promise<boolean>(resolve => { resume = resolve; }));
  await request('quitForUpdate');
  app.quit.mockClear();
  emit('before-quit');
  close();
  close();
  expect(win.webContents.executeJavaScript).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(10_001);
  expect(dialog.showMessageBoxSync).toHaveBeenCalledWith(win, expect.objectContaining({ type: 'warning' }));
  resume(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(win.close).not.toHaveBeenCalled();
  close();
  await vi.advanceTimersByTimeAsync(0);
  expect(win.close).toHaveBeenCalledOnce();
  expect(app.quit).not.toHaveBeenCalled();
  emit('will-quit');
  expect(app.relaunch).not.toHaveBeenCalled();
});

it('does not carry a lost window’s pending update or quit into a new Dock window', async () => {
  const { win, app, BrowserWindow, request, emit, close, closed } = fixture();
  await request('quitForUpdate');
  app.quit.mockClear();
  emit('before-quit');
  close();
  closed();
  Object.assign(BrowserWindow, { getAllWindows: () => [] });
  emit('activate');
  expect(win.loadURL).toHaveBeenCalledTimes(2);
  close();
  await new Promise<void>(resolve => setImmediate(resolve));
  emit('will-quit');
  expect(app.relaunch).not.toHaveBeenCalled();
  expect(app.quit).not.toHaveBeenCalled();
  expect(win.close).toHaveBeenCalledOnce();
});

it.each(['none', 'open-file', 'activate'])('keeps an approved update through closed until will-quit (%s)', async event => {
  const { app, request, emit, close, closed, BrowserWindow, win } = fixture();
  await request('quitForUpdate');
  app.quit.mockClear();
  emit('before-quit');
  close();
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(app.quit).toHaveBeenCalledOnce();
  close();
  closed();
  app.isReady = () => true;
  Object.assign(BrowserWindow, { getAllWindows: () => [] });
  win.loadURL.mockClear();
  if (event === 'open-file') app.on.mock.calls.find(([type]) => type === event)![1]({ preventDefault: vi.fn() }, '/docs/다음.hwpx');
  if (event === 'activate') emit(event);
  expect.soft(win.loadURL).not.toHaveBeenCalled();
  expect(app.relaunch).not.toHaveBeenCalled();
  emit('will-quit');
  expect(app.relaunch).toHaveBeenCalledOnce();
});

it.each(['closeAfterSave', 'quitAfterSave'])('lets %s supersede an unfinished updater check', async name => {
  const { app, request, win, emit } = fixture();
  // Issue both requests in one turn, before fs.access resolves.
  const preparing = request('quitForUpdate');
  await Promise.allSettled([preparing, request(name)]);
  expect(win.close).toHaveBeenCalledTimes(name === 'closeAfterSave' ? 1 : 0);
  expect(app.quit).toHaveBeenCalledTimes(name === 'quitAfterSave' ? 1 : 0);
  emit('will-quit');
  expect(app.relaunch).not.toHaveBeenCalled();
});

it('ignores an update request after discard was confirmed', async () => {
  const { win, app, dialog, request, emit } = fixture();
  dialog.showMessageBoxSync.mockReturnValue(1);
  const preventDefault = vi.fn();
  win.webContents.on.mock.calls.find(([type]) => type === 'will-prevent-unload')![1]({ preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
  await Promise.allSettled([request('quitForUpdate')]);
  expect(app.quit).not.toHaveBeenCalled();
  emit('will-quit');
  expect(app.relaunch).not.toHaveBeenCalled();
});

it('does not report a canceled update as a missing updater', async () => {
  const { createStartupUpdateCheck } = createRequire(import.meta.url)('../electron/update-check.cjs');
  const keys = generateKeyPairSync('ed25519');
  const config = { feedURL: createRequire(import.meta.url)('../updater/update-config.json').feedURL,
    publicKey: Buffer.from(keys.publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64') };
  const release = Buffer.from(JSON.stringify({ schema: 1, version: '0.7.8', minimumSystemVersion: '13.0',
    supportedVersions: ['0.7.7'], history: [{ version: '0.7.8', notes: ['시험'] }],
    artifact: { url: new URL('0.7.8/payload.zip', config.feedURL).href, size: 123, sha256: 'a'.repeat(64) } }));
  const fetchImpl = async () => new Response(JSON.stringify({
    payload: release.toString('base64'), signature: sign(null, release, keys.privateKey).toString('base64'),
  }));
  const showMessageBox = vi.fn(async () => ({ response: 0 }));
  const quit = vi.fn();
  const openUpdater = vi.fn().mockRejectedValue(Object.assign(new Error('취소'), { code: 'UPDATE_CANCELED' }));
  const check = createStartupUpdateCheck({ config, currentVersion: '0.7.7', systemVersion: '14.6.1',
    fetchImpl, showMessageBox, openUpdater, quit, isActive: () => true });
  await check();
  expect(openUpdater).toHaveBeenCalledOnce();
  expect(showMessageBox).toHaveBeenCalledOnce();
  expect(quit).not.toHaveBeenCalled();
});
