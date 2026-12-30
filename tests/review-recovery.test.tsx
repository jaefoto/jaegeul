import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import type { RecoveryBridge } from '../src/native';
import { Recovery } from '../src/rhwp/recovery';
import { desktopHarness } from './fixtures/desktopHarness';

const studio = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true, createDocumentStudio: studio.create,
}));

const dialog = HTMLDialogElement.prototype;
const methods = Object.getOwnPropertyDescriptors(dialog);
const sample = readFileSync('samples/01-korean.hwpx');
let root: string | undefined;
afterEach(() => {
  cleanup();
  delete window.hancraft;
  for (const key of ['showModal', 'close'] as const) {
    if (methods[key]) Object.defineProperty(dialog, key, methods[key]);
    else Reflect.deleteProperty(dialog, key);
  }
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

function desktopRecovery() {
  const { electron, event, handlers, license, ready } = desktopHarness(true, '', '새 문서.hwpx', true);
  root = mkdtempSync(path.join(tmpdir(), 'jaegeul-review-recovery-'));
  electron.app.getPath.mockReturnValue(root);
  ready();
  const invoke = (method: keyof RecoveryBridge, ...args: unknown[]) => handlers.get('hancraft:' + method)!(event, ...args);
  const bridge: RecoveryBridge = {
    recoveryUse: id => invoke('recoveryUse', id),
    recoveryRemove: id => invoke('recoveryRemove', id),
    recoveryWrite: (id, name, bytes) => invoke('recoveryWrite', id, name, bytes),
    recoveryList: () => invoke('recoveryList'),
    recoveryRead: id => invoke('recoveryRead', id),
  };
  const warn = vi.fn();
  return { bridge, license, warn, recovery: new Recovery(bridge, warn) };
}

it('cleans the current draft after activation is revoked and only saving is allowed', async () => {
  const { bridge, license, warn, recovery } = desktopRecovery();
  const id = crypto.randomUUID();
  await recovery.replace(id);
  await bridge.recoveryWrite(id, '원본.hwpx', sample);
  expect(await bridge.recoveryList()).toMatchObject([{ id }]);
  license.allows.mockImplementation(action => action === 'file.save');
  await expect(bridge.recoveryList()).rejects.toThrow(/승인/);
  expect(await recovery.replace()).toBe(true);
  expect(warn).not.toHaveBeenCalled();
  license.allows.mockReturnValue(true);
  expect(await bridge.recoveryList()).toEqual([]);
});

it('creates a fresh draft after the restored ID was discarded before activation', async () => {
  const { bridge, warn, recovery } = desktopRecovery();
  const id = crypto.randomUUID();
  await bridge.recoveryRemove(id);
  expect(await recovery.replace(id)).toBe(false);
  expect(warn).toHaveBeenCalled();
  expect(recovery.restored).toBe(true);
  const context = { isDirty: true, composing: false, recoveryRevision: 1 };
  const target = {
    exportHwpx: async () => sample,
    commands: { context: async () => context, execute: vi.fn() },
  };
  for (const now of [0, 1600]) await recovery.poll(context, target, '새 문서.hwpx', () => true, now);
  const drafts = await bridge.recoveryList();
  expect(drafts).toHaveLength(1);
  expect(drafts[0].id).not.toBe(id);
  expect(Buffer.from(await bridge.recoveryRead(drafts[0].id))).toEqual(sample);
});

async function restoredDocument(editAt?: 'cleanup' | 'saved') {
  dialog.showModal = function () { this.open = true; };
  dialog.close = function () { this.open = false; };
  const item = { name: '원본.hwpx', id: crypto.randomUUID(), time: Date.now(), broken: false };
  let dirty = false;
  studio.create.mockResolvedValue({
    loadFile: async () => ({ pageCount: 1 }),
    exportHwpx: async () => new Uint8Array(sample),
    getDocumentState: async () => ({ documentEpoch: 1 }),
    _request: async (method: string) => {
      if (method === 'notifySaved') dirty = editAt === 'saved';
      return { clean: true };
    },
    commands: { context: async () => ({ isDirty: dirty, composing: false }) },
    destroy() {},
  });
  const leave = vi.fn(async () => {});
  const recoveryRemove = vi.fn(async () => {
    if (editAt === 'cleanup') dirty = true;
    throw new Error('EACCES');
  });
  const saveFile = vi.fn(async () => ({ name: '사본.hwpx', path: '/docs/사본.hwpx' }));
  let command!: (id: string) => void;
  window.hancraft = {
    platform: 'darwin', openFile: async () => null, saveFile, exportPdf: async () => null, editAction: async () => {},
    recoveryList: async () => [item], recoveryRead: async () => new Uint8Array(sample),
    recoveryUse: async () => {}, recoveryWrite: async () => {}, recoveryRemove,
    closeAfterSave: leave, quitAfterSave: leave, quitForUpdate: leave,
    onCommand(callback) { command = callback; return () => {}; },
  };
  await act(async () => { render(<App />); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '복구본 열기' })); });
  expect(screen.getByTestId('save-status').title).toBe('변경사항 있음');
  return { leave, recoveryRemove, saveFile, item, command, undo: () => { dirty = false; } };
}

it.each(['file.saveAndClose', 'file.saveAndQuit', 'file.saveAndUpdate'])(
  'keeps the cleanup warning visible after a successful save with %s', async action => {
    const { leave, recoveryRemove, saveFile, item, command } = await restoredDocument();
    await act(async () => { command(action); });
    expect(saveFile).toHaveBeenCalledOnce();
    expect(recoveryRemove).toHaveBeenCalledWith(item.id);
    expect(leave).not.toHaveBeenCalled();
    const warning = screen.getByRole('alert').textContent;
    expect(warning).toContain('복구본');
    expect(warning).toMatch(/저장했|저장되었|저장됐|저장.*완료/);
  },
);

it('reports both unsaved edits and cleanup failure when they overlap', async () => {
  const { command, recoveryRemove, leave } = await restoredDocument('cleanup');
  await act(async () => { command('file.saveAndClose'); });
  expect(recoveryRemove).toHaveBeenCalledOnce();
  expect(leave).not.toHaveBeenCalled();
  expect(screen.getByTestId('save-status').title).toBe('변경사항 있음');
  const warning = screen.getByRole('alert').textContent;
  expect(warning).toContain('복구본');
  expect(warning).toMatch(/아직 저장|저장되지 않|미저장|저장되지 않았/);
});

it('keeps the restored draft guarded after an intervening edit and undo skipped cleanup', async () => {
  const { command, saveFile, recoveryRemove, undo } = await restoredDocument('saved');
  await act(async () => { command('file.save'); });
  expect(saveFile).toHaveBeenCalledOnce();
  expect(recoveryRemove).not.toHaveBeenCalled();
  undo();
  await act(async () => { await window.__jaegeulRefreshDirtyBeforeClose!(); });
  expect(screen.getByTestId('save-status').title).toBe('변경사항 있음');
});
