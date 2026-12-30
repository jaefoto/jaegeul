// @vitest-environment node
import path from 'node:path';
import { expect, it } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

function lastWindowClosed() {
  const fixture = desktopHarness();
  const { electron, win } = fixture;
  const menu = electron.Menu.setApplicationMenu.mock.calls[0][0].find((item: any) => item.label === '파일').submenu;
  win.on.mock.calls.find(call => call[0] === 'closed')![1]();
  electron.app.isReady = () => true;
  return { ...fixture, click: (id: string) => menu.find((item: any) => item.id === id).click() };
}

it('reopens a blank editor from the macOS File menu', async () => {
  const { click, win, electron } = lastWindowClosed();
  await click('file.new');
  expect(win.loadURL).toHaveBeenCalledTimes(2);
  expect(electron.dialog.showOpenDialog).not.toHaveBeenCalled();
});

it('queues the chosen document until the next renderer asks for it', async () => {
  const { click, win, electron, handlers, event } = lastWindowClosed();
  const file = path.resolve('samples/07-merged-table.hwpx');
  electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    .mockResolvedValueOnce({ filePaths: [file] });
  await click('file.open');
  expect(win.loadURL).toHaveBeenCalledOnce();
  await click('file.open');
  expect(electron.dialog.showOpenDialog).toHaveBeenCalledTimes(2);
  expect(win.loadURL).toHaveBeenCalledTimes(2);
  const take = handlers.get('hancraft:takeOpenFile')!;
  await expect(take(event)).resolves.toMatchObject({ path: file, name: path.basename(file) });
  await expect(take(event)).resolves.toBeNull();
});

it.each(['unavailable', 'quitting'])('does not start a document while %s', async reason => {
  const { click, win, electron, license } = lastWindowClosed();
  if (reason === 'quitting') electron.app.on.mock.calls.find(call => call[0] === 'before-quit')![1]();
  else license.allows.mockReturnValue(false);
  await click('file.open');
  await click('file.new');
  expect(win.loadURL).toHaveBeenCalledOnce();
  expect(electron.dialog.showOpenDialog).not.toHaveBeenCalled();
});

it.each(['activate', 'open-file'])('does not cancel Quit when macOS sends %s after the last window closed', signal => {
  const { win, electron } = lastWindowClosed();
  Object.assign(electron.BrowserWindow, { getAllWindows: () => [] });
  electron.app.on.mock.calls.find(call => call[0] === 'before-quit')![1]();
  const callback = electron.app.on.mock.calls.find(call => call[0] === signal)![1];
  callback({ preventDefault() {} }, path.resolve('samples/01-korean.hwpx'));
  expect(win.loadURL).toHaveBeenCalledOnce();
});
