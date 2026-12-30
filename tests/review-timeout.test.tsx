import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, saveHwpx } from '../src/core/hwpx';
import type { RecoveryBridge } from '../src/native';

const createStudio = vi.hoisted(() => vi.fn());
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true, createDocumentStudio: createStudio,
}));

const dialog = HTMLDialogElement.prototype;
const methods = Object.getOwnPropertyDescriptors(dialog);
afterEach(() => {
  cleanup();
  delete window.hancraft;
  vi.useRealTimers();
  for (const key of ['showModal', 'close'] as const) {
    if (methods[key]) Object.defineProperty(dialog, key, methods[key]);
    else Reflect.deleteProperty(dialog, key);
  }
});

const documentBytes = (text: string) => saveHwpx(createDocument(), {
  type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(2400); });
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

async function afterTimeout(options: { restore?: boolean; selection?: 'reject' | 'missing'; overlap?: boolean; lostCheck?: boolean } = {}) {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'] });
  dialog.showModal = function () { this.open = true; };
  dialog.close = function () { this.open = false; };
  const item = { name: 'B.hwpx', id: crypto.randomUUID(), time: Date.now(), broken: false };
  const bytes = documentBytes('B 문서');
  const file = { name: item.name, path: '/docs/B.hwpx', bytes: Array.from(bytes), revision: 'b'.repeat(64) };
  const locked = { name: '보호.hwp', path: '/docs/보호.hwp', bytes: [0xd0, 0xcf] };
  const state = { epoch: 0, revision: 0, bytes, composing: false, waitForIdentity: undefined as Promise<void> | undefined };
  let checkingB = false, beforeLoad = false;
  const loadFile = vi.fn(async (_data: Uint8Array, name: string) => {
    checkingB = beforeLoad = false;
    if (name === locked.name) throw new Error('문서 열기가 취소되었습니다.');
    state.epoch++;
    if (options.overlap) {
      // B is installed first, then the timed-out request installs A before B replies.
      state.epoch++;
      state.bytes = documentBytes('늦게 열린 A');
    }
    return { pageCount: 1 };
  }).mockRejectedValueOnce(new Error('Request timeout: loadFile'));
  const exportHwpx = vi.fn(async () => state.bytes.slice());
  const quitAfterSave = vi.fn(async () => {});
  createStudio.mockResolvedValue({
    loadFile, exportHwpx, destroy() {},
    _request: async (method: string, options: { expectedDocumentEpoch: number }) => {
      if (method === 'notifySaved') return { clean: options.expectedDocumentEpoch === state.epoch };
      if (method === 'exportHwpx') return exportHwpx();
      return { page: 1, pages: 1 };
    },
    commands: { context: async () => ({
      isDirty: state.revision > 0, composing: state.composing, recoveryRevision: state.revision,
    }) },
    getDocumentState: async () => {
      if (beforeLoad && options.lostCheck) throw new Error('State unavailable');
      return { documentEpoch: state.epoch };
    },
    getSelectionContext: async () => {
      if (state.waitForIdentity) await state.waitForIdentity;
      if (beforeLoad && options.lostCheck) throw new Error('Selection unavailable');
      beforeLoad = checkingB;
      if (options.selection === 'reject') throw new Error('Selection unavailable');
      return options.selection === 'missing' ? { page: 1 } : { page: 1, documentEpoch: state.epoch };
    },
    hwpctrl: { call: async (method: string) => method === 'PageCount' ? 1 : '' },
  });
  const saveFile = vi.fn<NonNullable<Window['hancraft']>['saveFile']>().mockResolvedValue(null);
  const recoveryWrite = vi.fn<RecoveryBridge['recoveryWrite']>().mockResolvedValue(undefined);
  const recoveryRemove = vi.fn<RecoveryBridge['recoveryRemove']>().mockResolvedValue(undefined);
  let command!: (id: string) => void;
  let next = locked;
  const run = (id: string) => act(async () => { command(id); });
  window.hancraft = {
    platform: 'darwin', openFile: async () => next, saveFile, quitAfterSave, exportPdf: async () => null, editAction: async () => {},
    recoveryList: async () => options.restore ? [item] : [], recoveryRead: async () => bytes,
    recoveryUse: async () => {}, recoveryWrite, recoveryRemove,
    onCommand(callback) { command = callback; return () => {}; },
  };
  await act(async () => { render(<App />); });
  // A failed restore leaves the recovery dialog open so the same draft can be retried.
  const open = () => options.restore ? click('복구본 열기') : run('file.open');
  await open();
  expect(loadFile).toHaveBeenCalledOnce();
  next = file;
  // Simulate both epoch sources failing after the dirty check but before loadFile.
  checkingB = true;
  await open();
  expect(state.epoch).toBe(options.overlap ? 2 : 1);
  next = locked;
  return { state, run, loadFile, exportHwpx, saveFile, quitAfterSave, recoveryWrite, recoveryRemove, file };
}

it.each(['edit', 'composition'])('keeps a last %s during the close identity check after a load timeout', async input => {
  const { state } = await afterTimeout();
  let release!: () => void;
  state.waitForIdentity = new Promise(resolve => { release = resolve; });
  let closing!: Promise<boolean>;
  await act(async () => { closing = window.__jaegeulRefreshDirtyBeforeClose!(); });
  if (input === 'edit') state.revision++;
  else state.composing = true;
  await act(async () => {
    release();
    expect(await closing).toBe(true);
  });
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
  state.revision = 0;
  state.composing = false;
  await act(async () => { expect(await window.__jaegeulRefreshDirtyBeforeClose!()).toBe(true); });
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
});

it.each([false, true])('does not save the late document over B when two swaps occur within one load (lost check=%s)', async lostCheck => {
  const { run, state, file, saveFile } = await afterTimeout({ overlap: true, lostCheck });
  await run('file.save');
  expect(saveFile).toHaveBeenCalledOnce();
  const [bytes, name, destination] = saveFile.mock.calls[0];
  expect(bytes).toEqual([...state.bytes]);
  expect.soft(destination?.path).toBeUndefined();
  expect(name).not.toBe(file.name);
});

it('retains the current destination after a previous timeout and a later password cancellation', async () => {
  const { run, file, state, saveFile, loadFile } = await afterTimeout();
  await run('file.open');
  expect(loadFile).toHaveBeenCalledTimes(3);
  expect(state.epoch).toBe(1);
  expect(document.title).toBe(file.name);
  await run('file.save');
  expect(saveFile).toHaveBeenCalledWith(file.bytes, file.name, {
    mode: 'save', path: file.path, revision: file.revision,
  });
});

it('detaches the saved name and path if a delayed load swaps documents during a native write', async () => {
  const { run, file, state, saveFile, quitAfterSave } = await afterTimeout();
  const copy = { name: '사본.hwpx', path: '/docs/사본.hwpx', revision: 'c'.repeat(64) };
  let finish!: () => void;
  const writing = new Promise<void>(resolve => { finish = resolve; });
  saveFile.mockImplementationOnce(async () => { await writing; return copy; });
  await run('file.saveAndQuit');
  expect(saveFile).toHaveBeenCalledWith(file.bytes, file.name, expect.objectContaining({ path: file.path }));
  state.epoch++;
  state.bytes = documentBytes('나중에 열린 문서');
  await act(async () => { finish(); });
  expect(quitAfterSave).not.toHaveBeenCalled();
  expect(document.title).not.toContain(file.name);
  expect(document.title).not.toContain(copy.name);
  await run('file.save');
  expect(saveFile).toHaveBeenCalledTimes(2);
  const [bytes, suggested, target] = saveFile.mock.calls[1];
  expect(bytes).toEqual([...state.bytes]);
  expect([file.name, copy.name]).not.toContain(suggested);
  expect(target?.path).toBeUndefined();
  expect(target?.revision).toBeUndefined();
});

it('keeps a restored draft unsaved after a past timeout and a later password cancellation', async () => {
  const { run, loadFile, recoveryRemove } = await afterTimeout({ restore: true });
  expect(screen.getByTestId('save-status').title).toBe('변경사항 있음');
  await run('file.open');
  await click('저장하지 않고 계속');
  expect(loadFile).toHaveBeenCalledTimes(3);
  await act(async () => { await window.__jaegeulRefreshDirtyBeforeClose!(); });
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
  expect(screen.getByTestId('save-status').title).toBe('변경사항 있음');
  expect(recoveryRemove).not.toHaveBeenCalled();
});

it.each(['reject', 'missing'] as const)('uses the state epoch after a timeout when selection is %s', async selection => {
  const { run, saveFile, file } = await afterTimeout({ selection });
  await run('file.save');
  expect(saveFile).toHaveBeenCalledWith(file.bytes, file.name, expect.objectContaining({ path: file.path }));
  await run('file.saveAs');
  expect(saveFile).toHaveBeenCalledWith(file.bytes, file.name, expect.objectContaining({ mode: 'saveAs' }));
});

it.each(['before poll', 'during export'])('preserves the active draft when a timed-out load swaps documents %s', async when => {
  const { state, file, recoveryWrite, recoveryRemove, exportHwpx } = await afterTimeout();
  state.revision = 1;
  state.bytes = documentBytes('B의 미저장 편집');
  await advance();
  expect(recoveryWrite).toHaveBeenCalledOnce();
  const [id] = recoveryWrite.mock.calls[0];
  expect(recoveryWrite).toHaveBeenCalledWith(id, file.name, state.bytes);
  const swap = () => {
    state.epoch++;
    state.bytes = documentBytes('뒤늦게 열린 다른 문서의 편집');
    return state.bytes.slice();
  };
  state.revision++;
  if (when === 'before poll') swap();
  else exportHwpx.mockImplementationOnce(async () => swap());
  await advance();
  expect(state.epoch).toBe(2);
  expect(recoveryWrite.mock.calls.filter(([key]) => key === id)).toHaveLength(1);
  expect(recoveryRemove).not.toHaveBeenCalledWith(id);
});

it('keeps the unsaved draft if a late load replaces it with a clean document before New', async () => {
  const { state, recoveryWrite, recoveryRemove, run, loadFile } = await afterTimeout();
  state.revision = 1;
  state.bytes = documentBytes('B의 미저장 편집');
  await advance();
  expect(recoveryWrite).toHaveBeenCalledOnce();
  const [id] = recoveryWrite.mock.calls[0];
  state.epoch++;
  state.revision = 0;
  state.bytes = documentBytes('늦게 열린 A');
  await advance();
  await run('file.new');
  expect(recoveryRemove).not.toHaveBeenCalledWith(id);
  expect(loadFile).toHaveBeenCalledTimes(2);
  expect(document.title).not.toBe('B.hwpx');
});
