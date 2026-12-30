import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, saveHwpx } from '../src/core/hwpx';

const studio = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true, createDocumentStudio: studio.create,
}));

// jsdom does not implement the native modal methods in all versions.
const dialog = HTMLDialogElement.prototype;
const methods = Object.getOwnPropertyDescriptors(dialog);
afterEach(() => {
  cleanup();
  delete window.hancraft;
  for (const key of ['showModal', 'close'] as const) {
    if (methods[key]) Object.defineProperty(dialog, key, methods[key]);
    else Reflect.deleteProperty(dialog, key);
  }
});

it.each([
  [true, '원본.hwpx', '원본'],
  [false, '원본.hwpx', '원본'],
  [true, '원본 (복구본).hwpx'.normalize('NFD'), '원본'],
  [true, 'a'.repeat(174) + ' (복구본)', 'a'.repeat(174)],
  [true, 'a'.repeat(172) + ' (복구본).h', 'a'.repeat(172)],
  [true, 'a'.repeat(171) + ' (복구본).hw', 'a'.repeat(171)],
  [true, '제목 (복구본).h', '제목 (복구본).h'],
  [true, 'a'.repeat(167) + ' (복구본).h.hwpx', 'a'.repeat(167) + ' (복구본).h'],
] as const)('restores once and saves a separate copy (cleanup=%s, title=%s)', async (removed, name, stem) => {
  dialog.showModal = function () { this.open = true; };
  dialog.close = function () { this.open = false; };
  const item = { name, id: crypto.randomUUID(), time: Date.now(), broken: false };
  const bytes = saveHwpx(createDocument(), {
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '복구한 문장' }] }],
  });
  const loadFile = vi.fn(async () => ({ pageCount: 1 }));
  studio.create.mockResolvedValue({
    loadFile, exportHwpx: async () => bytes.slice(),
    getDocumentState: async () => ({ documentEpoch: 1 }),
    _request: async () => ({ clean: true }),
    commands: { context: async () => ({ isDirty: false, composing: false }) },
    destroy() {},
  });
  const recoveryRemove = vi.fn(async () => { if (!removed) throw new Error('EACCES'); });
  const saveFile = vi.fn<NonNullable<Window['hancraft']>['saveFile']>()
    .mockResolvedValue({ name: '사본.hwpx', path: '/docs/사본.hwpx' });
  let command!: (id: string) => void;
  window.hancraft = {
    platform: 'darwin', openFile: async () => null, saveFile, exportPdf: async () => null, editAction: async () => {},
    recoveryList: async () => [item], recoveryRead: async () => bytes,
    recoveryUse: async () => {}, recoveryWrite: async () => {}, recoveryRemove,
    onCommand(callback) { command = callback; return () => {}; },
  };
  await act(async () => { render(<App />); });
  const restore = screen.getByRole('button', { name: '복구본 열기' });
  await act(async () => { fireEvent.click(restore); });
  expect(loadFile).toHaveBeenCalledWith(bytes, stem + ' (복구본).hwpx', expect.objectContaining({ suppressDialogs: true }));
  expect(screen.getByTestId('save-status').title).toBe('변경사항 있음');
  await act(async () => { command('file.save'); });
  expect(saveFile).toHaveBeenCalledWith(Array.from(bytes), stem + ' (복구본).hwpx', { mode: 'save', path: undefined });
  expect(recoveryRemove).toHaveBeenCalledWith(item.id);
  expect(screen.getByTestId('save-status').title).toBe('변경사항 없음');
  if (removed) expect(screen.queryByRole('alert')).toBeNull();
  else expect(screen.getByRole('alert').textContent).toContain('복구본');
});
