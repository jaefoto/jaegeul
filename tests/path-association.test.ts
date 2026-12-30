// @vitest-environment node
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

it.each(['closed', 'crashed'])('keeps Finder requests in order when the requesting renderer is %s mid-read', async reason => {
  const root = await mkdtemp(path.join(tmpdir(), 'jaegeul-finder-'));
  try {
    const first = path.join(root, '첫 문서.hwpx');
    const second = path.resolve('samples/03-table.hwpx');
    await copyFile('samples/01-korean.hwpx', first);
    const original = await readFile(first);
    const { electron, handlers, event, win, ready } = desktopHarness(true, '', '새 문서.hwpx', true);
    electron.app.getPath.mockReturnValue(root);
    const open = electron.app.on.mock.calls.find(call => call[0] === 'open-file')![1];
    open({ preventDefault() {} }, first);
    ready();
    electron.app.isReady = () => true;
    const take = handlers.get('hancraft:takeOpenFile')!;
    const pending = take(event);
    // Before the first stat/read resolves, Finder sends another file, then the old frame goes away.
    open({ preventDefault() {} }, second);
    if (reason === 'closed') win.on.mock.calls.find(call => call[0] === 'closed')![1]();
    else win.webContents.on.mock.calls.find(call => call[0] === 'render-process-gone')![1]({}, { reason });
    expect(win.loadURL).toHaveBeenCalledTimes(2);
    const stale = await pending.catch(() => null);
    expect.soft(stale?.bytes).toBeUndefined();
    // The editor that replaced the old frame has not received a document yet.
    await expect.soft(handlers.get('hancraft:save')!(event, Array.from(await readFile(second)),
      path.basename(first), { mode: 'save', path: first, revision: stale?.revision })).rejects.toThrow(/경로/);
    expect.soft(await readFile(first)).toEqual(original);
    await expect(take(event)).resolves.toMatchObject({ path: first, bytes: Array.from(original) });
    await expect(take(event)).resolves.toMatchObject({ path: second });
    await expect(take(event)).resolves.toBeNull();
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
