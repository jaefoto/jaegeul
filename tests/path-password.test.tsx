import { readFileSync } from 'node:fs';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, saveHwpx } from '../src/core/hwpx';

const createStudio = vi.hoisted(() => vi.fn());
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true, createDocumentStudio: createStudio,
}));
afterEach(() => { cleanup(); delete window.hancraft; });

it.each(['cancel', 'after timeout', 'during export', 'after separate save', 'failed after swap', 'failed new document'])(
  'protects the previous destination after a password prompt (%s)', async when => {
  const late = when !== 'cancel';
  const original = { revision: 'a'.repeat(64), name: '이전.hwpx', path: '/docs/이전.hwpx', bytes: Array.from(readFileSync('samples/01-korean.hwpx')) };
  const locked = { revision: '', name: '보호.hwp', path: '/docs/보호.hwp', bytes: Array.from(readFileSync('tests/fixtures/hwp/12-encrypted.hwp')) };
  let next = original;
  let epoch = 0, current = new Uint8Array(original.bytes);
  // A transport timeout drops the response but does not cancel the iframe's
  // password dialog. No password is supplied or protected content read here.
  const loadFile = vi.fn(async (_bytes: Uint8Array, name: string) => {
    if (name !== original.name && when.startsWith('failed')) {
      swap();
      throw new Error('문서 화면 초기화 실패');
    }
    if (name === locked.name) throw new Error(late ? 'Request timeout: loadFile' : '문서 열기가 취소되었습니다.');
    epoch++;
    return { pageCount: 1 };
  });
  const swap = () => {
    epoch++;
    const blank = createDocument();
    current = new Uint8Array(saveHwpx(blank, blank.content));
  };
  createStudio.mockResolvedValue({
    loadFile, commands: { context: async () => ({ isDirty: false, composing: false }) },
    exportHwpx: async () => { if (when === 'during export') swap(); return current.slice(); },
    getDocumentState: async () => ({ documentEpoch: epoch }),
    getSelectionContext: async () => ({ page: 1, documentEpoch: epoch }),
    _request: async () => ({ clean: true }), destroy() {},
  });
  let command!: (id: string) => void;
  const saveFile = vi.fn<NonNullable<Window['hancraft']>['saveFile']>().mockResolvedValue(null);
  window.hancraft = {
    platform: 'darwin', openFile: async () => next, saveFile,
    exportPdf: async () => null, editAction: async () => {},
    onCommand(callback) { command = callback; return () => {}; },
  };
  render(<App />);
  await screen.findByRole('textbox', { name: '문서 편집 영역' });
  const run = async (id: string) => { await act(async () => { command(id); }); };
  await run('file.open');
  next = locked;
  await run(when === 'failed new document' ? 'file.new' : 'file.open');
  expect(loadFile).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('alert')).toBeDefined();
  if (when === 'after separate save') {
    saveFile.mockResolvedValueOnce({ name: '사본.hwpx', path: '/docs/사본.hwpx', revision: 'b'.repeat(64) });
    await run('file.saveAs');
    expect(saveFile).toHaveBeenCalledOnce();
    saveFile.mockClear();
  }
  if (when === 'after timeout' || when === 'after separate save') swap();
  await run('file.save');
  if (late) {
    // Either refuse the save or require an explicit new destination.
    expect(saveFile.mock.calls.some(([, , options]) => Boolean(options?.path))).toBe(false);
  } else {
    expect(saveFile).toHaveBeenCalledOnce();
    expect(saveFile.mock.calls[0][2]?.path).toBe(original.path);
    expect(saveFile.mock.calls[0][0]).toEqual(original.bytes);
  }
});
