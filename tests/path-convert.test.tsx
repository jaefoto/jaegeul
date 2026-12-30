import { createElement } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument } from '../src/core/hwpx';

// Exercise the host's choice of destination after a successful Studio import.
// Only the file header matters here. Studio's conversion is mocked.
const studio = vi.hoisted(() => ({ loadFile: vi.fn(async () => ({ pageCount: 1 })) }));
vi.mock('../src/rhwp/studio', async importOriginal => ({
  ...await importOriginal<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true,
  createDocumentStudio: async () => ({
    loadFile: studio.loadFile,
    exportHwpx: async () => createDocument().source,
    getDocumentState: async () => ({ documentEpoch: 1 }),
    _request: async () => ({ clean: true }),
    commands: { context: async () => ({ isDirty: false, composing: false }) },
    destroy() {},
  }),
}));

afterEach(() => { cleanup(); delete window.hancraft; studio.loadFile.mockClear(); });

it.each([
  ['HWP 3', Array.from(new TextEncoder().encode('HWP Document File V3.00 \x1a\x01\x02\x03\x04\x05'))],
  ['HWP 5', [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]],
] as const)('preserves a %s original with a misleading .hwpx extension on ordinary save', async (_, header) => {
  const name = '원본.hwpx', path = '/documents/' + name;
  const converted = { name: '사본.hwpx', path: '/documents/사본.hwpx', revision: 'b'.repeat(64) };
  let command!: (id: string) => void;
  const saveFile = vi.fn<NonNullable<Window['hancraft']>['saveFile']>(async () => converted);
  window.hancraft = {
    platform: 'darwin', openFile: async () => ({ name, path, revision: 'a'.repeat(64), bytes: [...header] }),
    saveFile, exportPdf: async () => null, editAction: async () => {},
    onCommand(callback) { command = callback; return () => {}; },
  };
  render(createElement(App));
  await screen.findByRole('textbox', { name: '문서 편집 영역' });
  await act(async () => { command('file.open'); });
  expect(studio.loadFile).toHaveBeenCalledOnce();
  await act(async () => { command('file.save'); });
  expect(saveFile).toHaveBeenCalledOnce();
  expect(saveFile.mock.calls[0][2]).toEqual({ mode: 'save', path: undefined });
  expect(saveFile.mock.calls[0][1]).not.toBe(name);
  await act(async () => { command('file.save'); });
  expect(saveFile.mock.calls[1][2]).toEqual({ mode: 'save', path: converted.path, revision: converted.revision });
});
