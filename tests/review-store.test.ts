// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

const require = createRequire(import.meta.url);
const { createRecoveryStore } = require('../electron/recovery-store.cjs');
const original = readFileSync('samples/01-korean.hwpx');
const edited = readFileSync('samples/03-table.hwpx');
const name = '공동 작업.hwpx';
let root: string;
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'jaegeul-review-store-')); });
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

async function draft() {
  const writer = createRecoveryStore(root);
  const id = randomUUID();
  writer.use(id);
  await writer.write(id, name, original);
  return { writer, id };
}

function documentWindow() {
  const { electron, win, ready, handlers, event } = desktopHarness(true, '', name, true);
  electron.app.getPath.mockReturnValue(root);
  ready();
  electron.app.isReady = () => true;
  const ipc = (command: string, ...args: unknown[]) => handlers.get('hancraft:' + command)!(event, ...args);
  return { electron, win, ipc };
}

it('does not delete another editor’s recreated snapshot on a repeated removal', async () => {
  const { writer, id } = await draft();
  const reader = createRecoveryStore(root);
  await reader.list();
  reader.remove(id);
  await writer.write(id, name, edited);
  reader.remove(id);
  expect(Buffer.from(await createRecoveryStore(root).read(id))).toEqual(edited);
});

it('does not pin an unknown version when a directory entry vanishes and opening it fails', async () => {
  const reader = createRecoveryStore(root);
  const writer = createRecoveryStore(root);
  const id = randomUUID();
  mkdirSync(path.join(root, 'Recovery'), { mode: 0o700 });
  // The directory listing is stale. The lookup finds no file and the open reports an I/O error.
  const fs = require('node:fs').promises;
  vi.spyOn(fs, 'readdir').mockResolvedValueOnce([id + '.draft']);
  vi.spyOn(fs, 'open').mockRejectedValueOnce(Object.assign(new Error('EIO'), { code: 'EIO' }));
  await reader.list();
  writer.use(id);
  await writer.write(id, name, edited);
  expect(Buffer.from(await reader.read(id))).toEqual(edited);
});

it('offers a recreated draft again after closing and reopening the document window', async () => {
  const { writer, id } = await draft();
  const { electron, win, ipc } = documentWindow();
  await expect(ipc('recoveryList')).resolves.toMatchObject([{ id }]);
  await ipc('recoveryRemove', id);
  await writer.write(id, name, edited);
  win.on.mock.calls.find(call => call[0] === 'closed')![1]();
  Object.assign(electron.BrowserWindow, { getAllWindows: () => [] });
  electron.app.on.mock.calls.find(call => call[0] === 'activate')![1]();
  expect(win.loadURL).toHaveBeenCalledTimes(2);
  await expect(ipc('recoveryList')).resolves.toMatchObject([{ id, name }]);
  expect(Buffer.from(await ipc('recoveryRead', id))).toEqual(edited);
});

it('reports a recovery conflict over IPC while keeping filesystem errors private', async () => {
  const { writer, id } = await draft();
  const { ipc } = documentWindow();
  await expect(ipc('recoveryRead', randomUUID())).rejects.toThrow(/복구본을 처리하지 못했습니다/);
  await ipc('recoveryRead', id);
  await ipc('recoveryUse', id);
  await writer.write(id, name, edited);
  await expect(ipc('recoveryWrite', id, name, original)).rejects.toThrow(/다른 창|충돌/);
  expect(Buffer.from(await createRecoveryStore(root).read(id))).toEqual(edited);
});

it.each(['read', 'remove', 'current'])('uses only the newest recovery listing to check %s', async action => {
  const { writer, id } = await draft();
  const reader = createRecoveryStore(root);
  const fs = require('node:fs').promises;
  let release!: () => void, notify!: () => void;
  const waiting = new Promise<void>(resolve => { notify = resolve; });
  const pause = new Promise<void>(resolve => { release = resolve; });
  if (action === 'current') {
    // Pause after the old contents have been read but before listing them.
    const open = fs.open;
    vi.spyOn(fs, 'open').mockImplementationOnce(async (...args: unknown[]) => {
      const handle = await open(...args);
      const close = handle.close.bind(handle);
      handle.close = async () => { await close(); notify(); await pause; };
      return handle;
    });
  } else {
    // Pause before reading. The ignored request will encounter a newer version.
    const readdir = fs.readdir;
    vi.spyOn(fs, 'readdir').mockImplementationOnce(async (...args: unknown[]) => {
      notify(); await pause;
      return readdir(...args);
    });
  }
  const ignored = reader.list();
  await waiting;
  const replace = async () => {
    await writer.write(id, '다른 문서.hwpx', edited);
    writer.use(null);
  };
  if (action === 'current') await replace();
  const displayed = await reader.list();
  if (action !== 'current') await replace();
  release();
  await ignored;
  expect(displayed).toMatchObject([{ id, name: action === 'current' ? '다른 문서.hwpx' : name }]);
  if (action === 'current') expect(Buffer.from(await reader.read(id))).toEqual(edited);
  if (action === 'read') await expect(reader.read(id)).rejects.toThrow(/다른 창/);
  if (action === 'remove') expect(() => reader.remove(id)).toThrow(/다른 창/);
  expect(Buffer.from(await createRecoveryStore(root).read(id))).toEqual(edited);
});
