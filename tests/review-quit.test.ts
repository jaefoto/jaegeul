// @vitest-environment node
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

