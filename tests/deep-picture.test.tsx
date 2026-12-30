import { runInNewContext } from 'node:vm';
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
afterEach(() => { cleanup(); delete window.hancraft; vi.useRealTimers(); });

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

async function start() {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const { handlers, win, event } = desktopHarness();
  const response = gate();
  let epoch = 1;
  const context = vi.fn(async () => ({ isDirty: false, composing: false }));
  const loadFile = vi.fn(async () => { epoch++; return { pageCount: 1 }; });
  createStudio.mockResolvedValue({
    loadFile, commands: { context }, getSelectionContext: async () => ({ page: 1, documentEpoch: epoch }),
    getDocumentState: async () => ({ documentEpoch: epoch }), destroy() {},
  });
  // Delay the IPC return after the studio requested a native paste. Changing
  // the document replaces neither the Electron window nor the focused frame.
  const execute = vi.fn(async (_id: string) => ({ ok: true }));
  const frame = {
    url: 'https://studio.jaegeul.local/',
    executeJavaScript: vi.fn(async (code: string) => {
      const result = await runInNewContext(code, {
        window: { focus() {}, rhwpStudio: { automation: { execute } } },
        document: { activeElement: null, addEventListener() {}, removeEventListener() {} },
        HTMLInputElement: class {}, HTMLTextAreaElement: class {},
      });
      await response.wait;
      return result;
    }),
  };
  Object.assign(win.webContents.mainFrame, { frames: [frame] });
  Object.assign(win.webContents, { focusedFrame: frame });
  const pastedIn: number[] = [];
  win.webContents.paste.mockImplementation(() => { pastedIn.push(epoch); });
  let command!: (id: string) => void;
  window.hancraft = {
    platform: 'darwin', saveFile: async () => null, exportPdf: async () => null, editAction: async () => {},
    openFile: async () => ({ name: '다음.hwpx', path: '/docs/다음.hwpx', bytes: Array.from(createDocument().source) }),
    studioEditAction: action => handlers.get('hancraft:studioEdit')!(event, action),
    onCommand(listener) { command = listener; return () => {}; },
  };
  await act(async () => { render(<App />); });
  const run = async (id: string) => { await act(async () => { command(id); }); };
  return { run, response, execute, loadFile, pastedIn, context };
}

it.each(['file.open', 'file.new'])('keeps a delayed native paste on its original document across %s', async id => {
  const { run, response, execute, pastedIn, loadFile } = await start();
  await run('edit.paste');
  expect(execute).toHaveBeenCalledWith('edit:paste');
  await run(id);
  await act(async () => { response.release(); });
  expect(pastedIn).toEqual([1]);
  if (loadFile.mock.calls.length === 0) await run(id);
  expect(loadFile).toHaveBeenCalledOnce();
  await run('edit.paste');
  expect(pastedIn).toEqual([1, 2]);
});

it('does not let an older clean reply replace a document while a paste is pending', async () => {
  const { run, response, context, pastedIn, execute } = await start();
  const checking = gate();
  context.mockImplementationOnce(async () => { await checking.wait; return { isDirty: false, composing: false }; });
  await run('file.open');
  await run('edit.paste');
  expect(execute).toHaveBeenCalledWith('edit:paste');
  await act(async () => { checking.release(); });
  await act(async () => { response.release(); });
  expect(pastedIn).toEqual([1]);
});

it('allows replacement after a rejected paste', async () => {
  const { run, response, execute, pastedIn, loadFile } = await start();
  execute.mockRejectedValueOnce(new Error('붙여넣기에 실패했습니다.'));
  await run('edit.paste');
  await act(async () => { response.release(); });
  expect(document.querySelector('.toast')?.textContent).toMatch(/붙여넣기/);
  await run('file.new');
  expect(loadFile).toHaveBeenCalledOnce();
  expect(pastedIn).toEqual([]);
});
