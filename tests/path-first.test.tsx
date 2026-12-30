import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, openHwpx, saveHwpx } from '../src/core/hwpx';

const studio = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true, createDocumentStudio: studio.create,
}));

afterEach(() => { cleanup(); delete window.hancraft; vi.resetAllMocks(); });

it('saves the first edit while the startup recovery list is still pending', async () => {
  const text = '처음 쓴 문장';
  const bytes = saveHwpx(createDocument(), {
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  });
  let dirty = true;
  studio.create.mockResolvedValue({
    getDocumentState: async () => ({ documentEpoch: 1 }),
    exportHwpx: async () => bytes.slice(),
    _request: async (method: string) => {
      if (method === 'notifySaved') dirty = false;
      return { clean: !dirty };
    },
    commands: { context: async () => ({ isDirty: dirty, composing: false }) },
    destroy() {},
  });
  let command!: (id: string) => void;
  let finishList!: () => void;
  const recoveryList = vi.fn(() => new Promise<[]>(resolve => { finishList = () => resolve([]); }));
  const revision = 'a'.repeat(64);
  const saveFile = vi.fn<NonNullable<Window['hancraft']>['saveFile']>()
    .mockResolvedValue({ name: '첫 문서.hwpx', path: '/documents/첫 문서.hwpx', revision });
  window.hancraft = {
    platform: 'darwin', openFile: async () => null, saveFile,
    exportPdf: async () => null, editAction: async () => {},
    recoveryList, recoveryRead: async () => new Uint8Array(),
    recoveryUse: async () => {}, recoveryWrite: async () => {}, recoveryRemove: async () => {},
    onCommand(listener) { command = listener; return () => {}; },
  };
  render(<App />);
  await screen.findByRole('textbox', { name: '문서 편집 영역' });
  expect(recoveryList).toHaveBeenCalledOnce();
  await act(async () => { command('file.save'); });
  expect(saveFile).toHaveBeenCalledOnce();
  const [written, , options] = saveFile.mock.calls[0];
  expect(options).toEqual({ mode: 'save', path: undefined });
  expect(JSON.stringify(openHwpx(new Uint8Array(written)).content)).toContain(text);
  await act(async () => { finishList(); });
  await act(async () => { command('file.save'); });
  expect(saveFile.mock.calls[1][2]).toEqual({ mode: 'save', path: '/documents/첫 문서.hwpx', revision });
});
