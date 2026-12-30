import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument } from '../src/core/hwpx';

const createStudio = vi.hoisted(() => vi.fn());
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true, createDocumentStudio: createStudio,
}));

const dialog = HTMLDialogElement.prototype;
const methods = Object.getOwnPropertyDescriptors(dialog);
afterEach(() => {
  cleanup(); delete window.hancraft; vi.useRealTimers();
  for (const key of ['showModal', 'close'] as const) {
    if (methods[key]) Object.defineProperty(dialog, key, methods[key]);
    else Reflect.deleteProperty(dialog, key);
  }
});

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

const original = { name: '원본.hwpx', path: '/docs/원본.hwpx', revision: 'a'.repeat(64) };
const copy = { name: '사본.hwpx', path: '/docs/사본.hwpx', revision: 'b'.repeat(64) };
const other = { name: '다른.hwpx', path: '/docs/다른.hwpx', revision: 'c'.repeat(64) };
type Native = NonNullable<Window['hancraft']>;
const savedMessage = /저장했|저장됐|저장되었|저장 완료/;

async function start(restore = false) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const item = { id: crypto.randomUUID(), name: original.name, broken: false, time: Date.now() };
  const bytes = createDocument().source;
  let epoch = 0;
  const context = vi.fn(async () => ({ isDirty: false, composing: false }));
  const load = vi.fn(async () => {});
  const mark = vi.fn(async () => {});
  const selection = vi.fn(async () => ({ page: 1, documentEpoch: epoch }));
  createStudio.mockResolvedValue({
    async loadFile() { await load(); epoch++; return { pageCount: 1 }; },
    commands: { context }, exportHwpx: async () => bytes.slice(),
    getDocumentState: async () => ({ documentEpoch: epoch }),
    getSelectionContext: selection,
    async _request(method: string, params: { expectedDocumentEpoch: number }) {
      if (method !== 'notifySaved') return { page: 1, pages: 1 };
      await mark();
      return { clean: params.expectedDocumentEpoch === epoch };
    },
    destroy() {},
  });
  let command!: (id: string) => void;
  const saveFile = vi.fn<Native['saveFile']>().mockResolvedValue(copy);
  const recoveryRemove = vi.fn(async (_id: string) => {});
  window.hancraft = {
    platform: 'darwin', exportPdf: async () => null, editAction: async () => {},
    openFile: vi.fn<Native['openFile']>()
      .mockResolvedValueOnce({ ...original, bytes: Array.from(bytes) })
      .mockResolvedValue({ ...other, bytes: Array.from(bytes) }),
    recoveryList: async () => restore ? [item] : [], recoveryRead: async () => bytes,
    recoveryUse: async () => {}, recoveryWrite: async () => {}, recoveryRemove,
    saveFile, onCommand(listener) { command = listener; return () => {}; },
  };
  const run = async (id: string) => { await act(async () => { command(id); }); };
  if (restore) {
    dialog.showModal = function () { this.open = true; };
    dialog.close = function () { this.open = false; };
  }
  await act(async () => { render(<App />); });
  if (restore) await act(async () => { fireEvent.click(screen.getByRole('button', { name: '복구본 열기' })); });
  else await run('file.open');
  expect(load).toHaveBeenCalledOnce();
  return { run, load, mark, context, selection, item, recoveryRemove, saveFile };
}

it.each([
  ['file.new', 'edit'], ['file.new', 'composition'], ['file.open', 'edit'], ['file.open', 'composition'],
])('asks before %s replaces input during the document identity check (%s)', async (action, input) => {
  const { run, load, selection, context, recoveryRemove } = await start();
  const check = gate();
  selection.mockClear().mockImplementationOnce(async () => { await check.wait; return { page: 1, documentEpoch: 1 }; });
  await run(action);
  expect(selection).toHaveBeenCalled();
  context.mockResolvedValue({ isDirty: input === 'edit', composing: input === 'composition' });
  await act(async () => { check.release(); });
  expect(load).toHaveBeenCalledOnce();
  expect(screen.getByRole('dialog', { name: '저장하지 않은 변경사항' })).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '계속 편집' })); });
  expect(document.title).toBe(original.name);
  expect(recoveryRemove).not.toHaveBeenCalled();
});

it.each([true, false])('finishes Save As before a slow load settles (load succeeds=%s)', async success => {
  const { run, load, saveFile } = await start();
  const write = gate(), opening = gate();
  saveFile.mockImplementationOnce(async () => { await write.wait; return copy; });
  load.mockImplementationOnce(async () => {
    await opening.wait;
    if (!success) throw new Error('열기 취소');
  });
  await run('file.saveAs');
  expect(saveFile.mock.calls[0][2]?.mode).toBe('saveAs');
  await run('file.open');
  expect(load).toHaveBeenCalledTimes(2);
  expect(await window.__jaegeulRefreshDirtyBeforeClose!()).toBe(false);
  await act(async () => { write.release(); });
  const feedback = document.querySelector('.toast')?.textContent;
  const status = screen.getByTestId('save-status').textContent;
  let ready = false;
  await act(async () => { ready = await window.__jaegeulRefreshDirtyBeforeClose!(); });
  await act(async () => { opening.release(); });
  expect(feedback).toMatch(savedMessage);
  expect(status).not.toContain('저장 중');
  expect(ready).toBe(true);
  const target = success ? other : copy;
  expect(document.title).toBe(target.name);
  await run('file.save');
  expect(saveFile.mock.calls[1][2]).toMatchObject({ mode: 'save', path: target.path, revision: target.revision });
});


it('reports a completed write even when a new document supersedes the check after draft removal', async () => {
  const { run, context, recoveryRemove, item } = await start(true);
  const recheck = gate();
  const pending = vi.fn(async () => { await recheck.wait; return { isDirty: false, composing: false }; });
  recoveryRemove.mockImplementationOnce(async () => { context.mockImplementationOnce(pending); });
  await run('file.saveAs');
  expect(recoveryRemove).toHaveBeenCalledWith(item.id);
  expect(pending).toHaveBeenCalledOnce();
  await run('file.new');
  await act(async () => { recheck.release(); });
  expect(document.querySelector('.toast')?.textContent).toMatch(savedMessage);
  expect(screen.getByTestId('save-status').textContent).not.toContain('저장 중');
});

it('does not mistake a competing new-document check for an edit before draft cleanup', async () => {
  const { run, mark, context, recoveryRemove, item } = await start(true);
  const saved = gate(), replacing = gate();
  const first = vi.fn(async () => { await saved.wait; return { isDirty: false, composing: false }; });
  mark.mockImplementationOnce(async () => {
    context.mockImplementationOnce(first).mockImplementationOnce(async () => {
      await replacing.wait;
      return { isDirty: false, composing: false };
    });
  });
  await run('file.saveAs');
  expect(first).toHaveBeenCalledOnce();
  expect(recoveryRemove).not.toHaveBeenCalled();
  await run('file.new');
  await act(async () => { saved.release(); });
  await act(async () => { replacing.release(); });
  expect(recoveryRemove).toHaveBeenCalledWith(item.id);
  const feedback = document.querySelector('.toast')?.textContent;
  expect(feedback).toMatch(savedMessage);
  expect(feedback).not.toContain('저장 중 바뀐 내용');
});
