// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const main = createRequire(import.meta.url).resolve('../electron/main.cjs');
const local = createRequire(main);
const fs: typeof import('node:fs/promises') = local('node:fs/promises');

it('rejects a nonempty stale cloud read before granting overwrite access and allows retry', async () => {
  const current = readFileSync('samples/03-table.hwpx');
  const stale = readFileSync('samples/01-korean.hwpx');
  expect(stale.length).toBeLessThan(current.length);
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'jaegeul-sync-'));
  const file = path.join(dir, '동기화.hwpx');
  try {
    await fs.writeFile(file, current);
    // The provider reports the current length but returns an older, valid HWPX on the first read.
    const readFile = vi.fn(fs.readFile).mockResolvedValueOnce(stale);
    const handlers = new Map<string, (...args: any[]) => Promise<any>>();
    const electron = {
      ipcMain: { handle: (key: string, fn: any) => handlers.set(key, fn) },
      app: { setName() {}, on() {}, whenReady: () => ({ then() {} }) },
      dialog: { showOpenDialog: async () => ({ filePaths: [file] }) },
    };
    const sender = { mainFrame: { url: local('./rhwp-host.cjs').APP_ENTRY } };
    const event = { sender, senderFrame: sender.mainFrame };
    runInNewContext(readFileSync(main, 'utf8') +
      '\nwindow = { webContents: sender }; license = { allows: () => true };', {
      sender, process: { env: {} }, Buffer, __dirname: path.dirname(main),
      require: (id: string) => id === 'electron' ? electron :
        id === 'node:fs/promises' ? { ...fs, readFile } : local(id),
    });
    const open = handlers.get('hancraft:open')!;
    const save = handlers.get('hancraft:save')!;
    await expect(open(event)).rejects.toThrow(/크기|변경|다시|동기화/);
    await expect(save(event, [...stale], '동기화.hwpx', { mode: 'save', path: file })).rejects.toThrow(/경로/);
    expect(await fs.readFile(file)).toEqual(current);
    expect((await open(event)).bytes).toEqual([...current]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
