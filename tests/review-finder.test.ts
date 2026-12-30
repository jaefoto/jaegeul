// @vitest-environment node
import { createRequire } from 'node:module';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

// The shared harness normally reuses the same window. Give each replacement
// its own identity and frame so a late 'closed' event targets the old window.
vi.mock('node:vm', async importOriginal => {
  const vm = await importOriginal<typeof import('node:vm')>();
  return {
    ...vm,
    runInNewContext(code: string, context: { require: (name: string) => any }) {
      const electron = context.require('electron');
      const create = electron.BrowserWindow;
      let first = true;
      electron.BrowserWindow = function (options: unknown) {
        const win = create(options);
        if (first) {
          first = false;
          return win;
        }
        const mainFrame = { url: '' };
        return {
          ...win, on: vi.fn(), once: vi.fn(), isDestroyed: () => false,
          webContents: { ...win.webContents, mainFrame, on: vi.fn(), send: vi.fn() },
          loadURL: (url: string) => { mainFrame.url = url; },
        };
      };
      return vm.runInNewContext(code, context);
    },
  };
});

const first = path.resolve('samples/01-korean.hwpx');
const second = path.resolve('samples/03-table.hwpx');

function finder() {
  const { win, electron, handlers, event, installWindowControls } = desktopHarness();
  electron.app.isReady = () => true;
  const open = electron.app.on.mock.calls.find(([name]) => name === 'open-file')![1];
  const closed = win.on.mock.calls.find(([name]) => name === 'closed')![1];
  const unload = win.webContents.on.mock.calls.find(([name]) => name === 'will-prevent-unload')![1];
  return {
    win, electron, event, closed, handlers, take: handlers.get('hancraft:takeOpenFile')!,
    enqueue: (file: string) => open({ preventDefault() {} }, file),
    discard() {
      electron.dialog.showMessageBoxSync.mockReturnValueOnce(1);
      const preventDefault = vi.fn();
      unload({ preventDefault });
      expect(preventDefault).toHaveBeenCalledOnce();
    },
    replacement() {
      expect(installWindowControls).toHaveBeenCalledTimes(2);
      const sender = installWindowControls.mock.calls[1][0].webContents;
      return { sender, senderFrame: sender.mainFrame };
    },
  };
}

it('leaves Finder requests arriving during discard for the next window', async () => {
  const { win, event, enqueue, discard, take, closed, replacement } = finder();
  discard();
  enqueue(first);
  expect.soft(win.webContents.send).not.toHaveBeenCalledWith('hancraft:openFileAvailable');
  await expect.soft(take(event)).resolves.toBeNull();
  closed();
  const next = replacement();
  await expect(take(next)).resolves.toMatchObject({ path: first });
  await expect(take(next)).resolves.toBeNull();
});

it('keeps an in-flight Finder request when discard starts before the read completes', async () => {
  const { event, enqueue, discard, take, closed, replacement } = finder();
  enqueue(first);
  const pending = take(event);
  discard();
  await expect(pending).resolves.toBeNull();
  closed();
  await expect(take(replacement())).resolves.toMatchObject({ path: first });
});

it('retains Finder order across a frame error, and rejects concurrent consumption', async () => {
  const { event, take, enqueue } = finder();
  enqueue(first);
  enqueue(second);
  const pending = take(event);
  const duplicate = take(event);
  const trusted = event.senderFrame.url;
  event.senderFrame.url = 'https://invalid.example/';
  await expect(duplicate).resolves.toBeNull();
  await expect(pending).rejects.toThrow(/문서 창/);
  event.senderFrame.url = trusted;
  await expect(take(event)).resolves.toMatchObject({ path: first });
  await expect(take(event)).resolves.toMatchObject({ path: second });
  await expect(take(event)).resolves.toBeNull();
});

it('reports a genuine file error once and moves on to the next Finder request', async () => {
  const { event, take, enqueue } = finder();
  enqueue(path.resolve('samples/no-such-document.hwpx'));
  enqueue(second);
  await expect(take(event)).resolves.toMatchObject({ error: expect.any(String) });
  await expect(take(event)).resolves.toMatchObject({ path: second });
  await expect(take(event)).resolves.toBeNull();
});

it('checks the renderer generation before reading a selection from a stale open dialog', async () => {
  const fs = createRequire(import.meta.url)('node:fs/promises') as typeof import('node:fs/promises');
  const stat = vi.spyOn(fs, 'stat');
  try {
    const { win, electron, handlers, event } = finder();
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [first] });
    const pending = handlers.get('hancraft:open')!(event);
    const crash = win.webContents.on.mock.calls.find(([name]) => name === 'render-process-gone')![1];
    crash({}, { reason: 'crashed' });
    await expect(pending).rejects.toThrow(/문서 창/);
    expect(stat).not.toHaveBeenCalledWith(first);
  } finally {
    stat.mockRestore();
  }
});

it('ignores the old closed callback after Finder has already replaced a destroyed window', async () => {
  const { win, enqueue, closed, replacement, take, handlers } = finder();
  win.isDestroyed.mockReturnValue(true);
  enqueue(first);
  const next = replacement();
  const pending = take(next);
  closed();
  await expect(pending).resolves.toMatchObject({ path: first });
  await expect(take(next)).resolves.toBeNull();
});

it('reserves Finder requests for the next window throughout a clean close', async () => {
  const { win, enqueue, take, event, closed, replacement } = finder();
  const close = win.on.mock.calls.find(([name]) => name === 'close')![1];
  close({ preventDefault() {} });
  enqueue(first);
  expect.soft(win.webContents.send).not.toHaveBeenCalledWith('hancraft:openFileAvailable');
  await expect.soft(take(event)).resolves.toBeNull();
  expect(win.close).toHaveBeenCalledOnce();
  close({ preventDefault() {} });
  enqueue(second);
  await expect.soft(take(event)).resolves.toBeNull();
  closed();
  const next = replacement();
  await expect(take(next)).resolves.toMatchObject({ path: first });
  await expect(take(next)).resolves.toMatchObject({ path: second });
  await expect(take(next)).resolves.toBeNull();
});

it.each(['cancel', 'busy', 'error'])('renotifies the original window after an abandoned close (%s)', async reason => {
  const { win, event, enqueue, take } = finder();
  if (reason === 'error') win.webContents.executeJavaScript.mockRejectedValueOnce(new Error('중단'));
  else win.webContents.executeJavaScript.mockResolvedValueOnce(reason !== 'busy');
  const close = win.on.mock.calls.find(([name]) => name === 'close')![1];
  enqueue(first);
  const read = take(event);
  win.webContents.send.mockClear();
  close({ preventDefault() {} });
  await new Promise<void>(resolve => setImmediate(resolve));
  if (reason === 'cancel') {
    close({ preventDefault() {} });
    await expect.soft(read).resolves.toBeNull();
    win.webContents.on.mock.calls.find(([name]) => name === 'will-prevent-unload')![1]({ preventDefault() {} });
  }
  expect(win.webContents.send).toHaveBeenCalledWith('hancraft:openFileAvailable');
  const file = await read ?? await take(event);
  expect(file.path).toBe(first);
  await expect(take(event)).resolves.toBeNull();
});
