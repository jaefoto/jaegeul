import { expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

it('requires a new close request after the renderer reports a write in flight', async () => {
  const { win, electron } = desktopHarness();
  const close = win.on.mock.calls.find(call => call[0] === 'close')![1];
  const quit = electron.app.on.mock.calls.find(call => call[0] === 'before-quit')![1];
  win.webContents.executeJavaScript.mockResolvedValueOnce(false);
  quit();
  close({ preventDefault: vi.fn() });
  await vi.waitFor(() => expect(electron.dialog.showMessageBoxSync).toHaveBeenCalledOnce());
  expect(electron.app.quit).not.toHaveBeenCalled();
  expect(win.close).not.toHaveBeenCalled();
  close({ preventDefault: vi.fn() });
  await vi.waitFor(() => expect(win.close).toHaveBeenCalledOnce());
  expect(electron.app.quit).not.toHaveBeenCalled();
});

it('asks the frame directly so quitting while the page is still loading does not wait for the load to finish', async () => {
  const { win, electron } = desktopHarness();
  const beforeQuit = electron.app.on.mock.calls.find(([type]) => type === 'before-quit')![1];
  // Electron holds webContents.executeJavaScript until the page has finished loading.
  Object.assign(win.webContents, { executeJavaScript: vi.fn(() => new Promise(() => {})) });
  Object.assign(win.webContents.mainFrame, { executeJavaScript: vi.fn(async () => undefined) });
  beforeQuit();
  win.on.mock.calls.find(([type]) => type === 'close')![1]({ preventDefault: vi.fn() });
  await vi.waitFor(() => expect(electron.app.quit).toHaveBeenCalledOnce());
  expect(electron.dialog.showMessageBoxSync).not.toHaveBeenCalled();
});
