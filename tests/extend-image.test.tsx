import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument } from '../src/core/hwpx';
import { desktopHarness } from './fixtures/desktopHarness';

const createStudio = vi.hoisted(() => vi.fn());
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true, createDocumentStudio: createStudio,
}));
afterEach(() => { cleanup(); delete window.hancraft; });

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

it.each(['crash', 'discard', 'same frame'])('checks the document window again before native paste after %s', async mode => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-paste-'));
  try {
    const { handlers, event, win, electron, ready } = desktopHarness(true, '', '새 문서.hwpx', true);
    electron.app.getPath.mockReturnValue(dir);
    ready();
    const gatePaste = gate();
    const frame = { url: 'https://studio.jaegeul.local/', executeJavaScript: vi.fn(async () => {
      await gatePaste.wait;
      return { ok: true, nativePaste: true };
    }) };
    Object.assign(win.webContents.mainFrame, { frames: [frame] });
    Object.assign(win.webContents, { focusedFrame: frame });
    const paste = handlers.get('hancraft:studioEdit')!(event, 'paste');
    expect(frame.executeJavaScript).toHaveBeenCalledOnce();
    const listener = (key: string) => win.webContents.on.mock.calls.find(call => call[0] === key)![1];
    if (mode === 'crash') listener('render-process-gone')({}, { reason: 'crashed' });
    if (mode === 'discard') {
      electron.dialog.showMessageBoxSync.mockReturnValueOnce(1);
      const preventDefault = vi.fn();
      listener('will-prevent-unload')({ preventDefault });
      expect(preventDefault).toHaveBeenCalledOnce();
    }
    gatePaste.release();
    const result = await paste.catch((error: Error) => ({ ok: false, message: error.message }));
    expect.soft(win.webContents.paste).toHaveBeenCalledTimes(mode === 'same frame' ? 1 : 0);
    expect(result.ok).toBe(mode === 'same frame');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('does not dispatch paste while the studio is replacing the document', async () => {
  const loading = gate();
  const loadFile = vi.fn(async () => { await loading.wait; return { pageCount: 1 }; });
  createStudio.mockResolvedValue({
    loadFile, commands: { context: async () => ({ isDirty: false, composing: false }) },
    getSelectionContext: async () => ({ page: 1, documentEpoch: 1 }),
    getDocumentState: async () => ({ documentEpoch: 1 }), destroy() {},
  });
  let command!: (id: string) => void;
  const studioEditAction = vi.fn(async (_action: string) => ({ ok: true }));
  window.hancraft = {
    platform: 'darwin', saveFile: async () => null, exportPdf: async () => null,
    openFile: async () => ({ name: '다른.hwpx', path: '/docs/다른.hwpx', bytes: Array.from(createDocument().source) }),
    editAction: async () => {}, studioEditAction,
    onCommand(callback) { command = callback; return () => {}; },
  };
  await act(async () => { render(<App />); });
  await act(async () => { command('file.open'); });
  expect(loadFile).toHaveBeenCalledOnce();
  await act(async () => { command('edit.paste'); });
  expect.soft(studioEditAction).not.toHaveBeenCalled();
  expect.soft(document.querySelector('.toast')?.textContent).toMatch(/문서|열기|붙여/);
  await act(async () => { loading.release(); });
  expect(document.title).toBe('다른.hwpx');
  await act(async () => { command('edit.paste'); });
  expect(studioEditAction).toHaveBeenCalledExactlyOnceWith('paste');
});
