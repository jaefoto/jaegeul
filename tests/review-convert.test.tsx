import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { importHwp } from '../src/core/hwp-import';
import { createDocument } from '../src/core/hwpx';
import { desktopHarness } from './fixtures/desktopHarness';

const hml = Buffer.from('\uFEFF<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<HWPML Version="2.9"><HEAD/><BODY><SECTION><P><TEXT><CHAR>본문</CHAR></TEXT></P></SECTION></BODY><TAIL/></HWPML>');

// Studio can load HML and export HWPX. Its document agent rejects HML for
// getDocumentState but still reports the loaded generation through selection.
const studio = vi.hoisted(() => ({
  loaded: false,
  request: vi.fn(async () => ({ clean: true })),
}));
vi.mock('../src/rhwp/studio', async importOriginal => ({
  ...await importOriginal<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true,
  createDocumentStudio: async () => ({
    loadFile: async () => { studio.loaded = true; return { pageCount: 1 }; },
    exportHwpx: async () => createDocument().source,
    getDocumentState: async () => {
      if (studio.loaded) throw Object.assign(new Error('document agent는 HWP/HWPX만 지원합니다: hml'), { code: 'CAPABILITY_UNSUPPORTED' });
      return { documentEpoch: 1 };
    },
    getSelectionContext: async () => ({ page: 1, documentEpoch: studio.loaded ? 2 : 1 }),
    _request: studio.request,
    commands: { context: async () => ({ isDirty: false, composing: false }) },
    destroy() {},
  }),
}));

afterEach(() => {
  cleanup();
  delete window.hancraft;
  studio.loaded = false;
  studio.request.mockClear();
});

it.each([
  ['원본.hwpx', 'save'], ['원본.hwpx', 'saveAs'], ['원본.hwp', 'save'], ['원본.hwp', 'saveAs'],
] as const)('converts HML named %s to a separate HWPX on %s', async (name, mode) => {
  let command!: (id: string) => void;
  const converted = { name: '사본.hwpx', path: '/documents/사본.hwpx', revision: 'b'.repeat(64) };
  const saveFile = vi.fn<NonNullable<Window['hancraft']>['saveFile']>(async () => converted);
  window.hancraft = {
    platform: 'darwin',
    openFile: async () => ({ name, path: '/documents/' + name, revision: 'a'.repeat(64), bytes: [...hml] }),
    saveFile, exportPdf: async () => null, editAction: async () => {},
    onCommand(callback) { command = callback; return () => {}; },
  };
  render(createElement(App));
  await screen.findByRole('textbox', { name: '문서 편집 영역' });
  await act(async () => { command('file.open'); });
  expect(studio.loaded).toBe(true);
  await act(async () => { command('file.' + mode); });
  expect(saveFile).toHaveBeenCalledOnce();
  const [bytes, suggested, options] = saveFile.mock.calls[0];
  expect(bytes.slice(0, 4)).toEqual([0x50, 0x4b, 0x03, 0x04]);
  expect(suggested).toMatch(/^원본 [^.]+\.hwpx$/);
  expect(options?.mode).toBe(mode);
  expect(options?.path).toBeUndefined();
  expect(options?.revision).toBeUndefined();
  expect(studio.request).toHaveBeenCalledWith('notifySaved', expect.objectContaining({ expectedDocumentEpoch: 2 }));
  await act(async () => { command('file.save'); });
  expect(saveFile.mock.calls[1][2]).toEqual({ mode: 'save', path: converted.path, revision: converted.revision });
});

it('strips a misleading HWPX suffix from the non-Studio HWP 5 import name', async () => {
  const source = await readFile('tests/fixtures/hwp/10-import.hwp');
  const converted = await importHwp(new Uint8Array(source), '원본.hwpx');
  expect(converted.name).toBe('원본 (HWP 변환).hwpx');
});

it.each(['HWP 3', 'HWP 5', 'HML'])('does not authorize an IPC overwrite of %s named .hwpx', async format => {
  const dir = await mkdtemp(path.join(tmpdir(), 'jaegeul-convert-'));
  try {
    const original = format === 'HML' ? hml : format === 'HWP 5'
      ? await readFile('tests/fixtures/hwp/10-import.hwp')
      : Buffer.from('HWP Document File V3.00 \x1a\x01\x02\x03\x04\x05');
    const name = '원본.hwpx', file = path.join(dir, name);
    await writeFile(file, original);
    const { handlers, event, electron } = desktopHarness();
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] });
    const opened = await handlers.get('hancraft:open')!(event);
    expect(opened.bytes).toEqual([...original]);
    expect.soft(opened.revision).toBeUndefined();
    // Even a caller supplying the correct hash cannot bypass the save dialog.
    const revision = createHash('sha256').update(original).digest('hex');
    await expect(handlers.get('hancraft:save')!(event, [...createDocument().source], name,
      { mode: 'save', path: file, revision })).rejects.toThrow(/경로/);
    expect(await readFile(file)).toEqual(original);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
