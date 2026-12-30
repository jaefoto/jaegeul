import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, openHwpx, saveHwpx } from '../src/core/hwpx';

const createStudio = vi.hoisted(() => vi.fn());
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true, createDocumentStudio: createStudio,
}));
afterEach(() => { cleanup(); delete window.hancraft; vi.useRealTimers(); });

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

it.each(['file.open', 'file.new'])('protects edits when a save recheck supersedes the %s dirty check', async replace => {
  // Exercise direct checks before the 300 ms background poll can see the edit.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const saved = gate(), replacing = gate(), rechecking = gate();
  const blank = createDocument();
  let current = blank.source;
  let dirty = false;
  const context = vi.fn(async () => ({ isDirty: dirty, composing: false }));
  const loadFile = vi.fn(async (bytes: Uint8Array) => {
    current = bytes.slice(); dirty = false;
    return { pageCount: 1 };
  });
  createStudio.mockResolvedValue({
    loadFile, commands: { context }, exportHwpx: async () => current.slice(),
    getDocumentState: async () => ({ documentEpoch: 1 }),
    getSelectionContext: async () => ({ page: 1, documentEpoch: 1 }),
    async _request(method: string) {
      if (method !== 'notifySaved') return { page: 1, pages: 1 };
      dirty = false;
      await saved.wait;
      return { clean: true };
    },
    destroy() {},
  });
  let command!: (id: string) => void;
  const writes: string[] = [];
  window.hancraft = {
    platform: 'darwin', exportPdf: async () => null, editAction: async () => {},
    openFile: async () => ({ name: '다른.hwpx', path: '/docs/다른.hwpx', bytes: Array.from(blank.source) }),
    saveFile: async bytes => {
      writes.push(JSON.stringify(openHwpx(new Uint8Array(bytes)).content));
      return { name: '사본.hwpx', path: '/docs/사본.hwpx' };
    },
    onCommand: callback => { command = callback; return () => {}; },
  };
  await act(async () => { render(<App />); });
  await act(async () => { command('file.saveAs'); });
  expect(writes).toHaveLength(1);
  current = saveHwpx(blank, {
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '사본 저장 후 추가 입력' }] }],
  });
  dirty = true;
  context.mockClear()
    .mockImplementationOnce(async () => { await replacing.wait; return { isDirty: true, composing: false }; })
    .mockImplementationOnce(async () => { await rechecking.wait; return { isDirty: true, composing: false }; });
  await act(async () => { command(replace); });
  expect(context).toHaveBeenCalledOnce();
  await act(async () => { saved.release(); });
  expect(context).toHaveBeenCalledTimes(2);
  // The replacement's reply is now older than the pending save recheck.
  await act(async () => { replacing.release(); });
  await act(async () => { rechecking.release(); });
  expect(loadFile).not.toHaveBeenCalled();
  expect(screen.getByTestId('save-status').title).toBe('변경사항 있음');
  const cancel = screen.queryByRole('button', { name: '계속 편집' });
  if (cancel) await act(async () => { fireEvent.click(cancel); });
  await act(async () => { command('file.save'); });
  expect(writes[0]).not.toContain('사본 저장 후 추가 입력');
  expect(writes[1]).toContain('사본 저장 후 추가 입력');
});
