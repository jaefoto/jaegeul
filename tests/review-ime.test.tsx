import type { Editor } from '@tiptap/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, openHwpx, saveHwpx } from '../src/core/hwpx';

const studio = vi.hoisted(() => ({ enabled: false, create: vi.fn() }));
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  get rhwpMode() { return studio.enabled; },
  createDocumentStudio: studio.create,
}));

afterEach(() => { cleanup(); delete window.hancraft; vi.useRealTimers(); });

const file = { path: '/docs/원본.hwpx', name: '원본.hwpx', revision: 'a'.repeat(64) };
const canUnload = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

async function canClose() {
  let ready = false;
  await act(async () => { ready = await window.__jaegeulRefreshDirtyBeforeClose!(); });
  return ready && canUnload();
}

async function open(rhwp: boolean, writing = Promise.resolve()) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  studio.enabled = rhwp;
  const blank = createDocument();
  let current = blank.source;
  const context: { isDirty: boolean; composing?: boolean } = { isDirty: false, composing: false };
  const exportHwpx = vi.fn(async () => current.slice());
  studio.create.mockResolvedValue({
    commands: { context: async () => ({ ...context }), execute: async () => ({ ok: true }) },
    loadFile: async () => ({ pageCount: 1 }),
    getDocumentState: async () => ({ documentEpoch: 1 }),
    getSelectionContext: async () => ({ page: 1, documentEpoch: 1 }),
    exportHwpx,
    async _request(method: string) {
      if (method !== 'notifySaved') return { page: 1, pages: 1 };
      context.isDirty = false;
      return { clean: true };
    },
    destroy() {},
  });
  let command!: (id: string) => void;
  const saveFile = vi.fn(async (_bytes: number[]) => { await writing; return file; });
  const closeAfterSave = vi.fn(async () => {});
  window.hancraft = {
    platform: 'darwin', openFile: async () => ({ ...file, bytes: [...blank.source] }),
    saveFile, closeAfterSave, exportPdf: async () => null, editAction: async () => {},
    onCommand(callback) { command = callback; return () => {}; },
  };
  await act(async () => { render(<App />); });
  const canvas = screen.getByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
  if (!rhwp) canvas.editor.view.setProps({ handleScrollToSelection: () => true });
  const run = async (id: string) => { await act(async () => { command(id); }); };
  await run('file.open');
  expect(document.title).toBe(file.name);
  return { run, canvas, saveFile, closeAfterSave, context, exportHwpx,
    commit() {
      context.composing = false;
      context.isDirty = true;
      current = saveHwpx(blank, { type: 'doc', content: [
        { type: 'paragraph', content: [{ type: 'text', text: '확정된 한글' }] },
      ] });
    },
  };
}

it('protects a clean legacy document from close and replacement during IME composition', async () => {
  const { run, canvas } = await open(false);
  expect(await canClose()).toBe(true);
  fireEvent.compositionStart(canvas);
  expect(canvas.editor.view.composing).toBe(true);
  expect.soft(canUnload()).toBe(false);
  expect.soft(await canClose()).toBe(false);
  await run('file.new');
  expect(document.title).toBe(file.name);
});

it('does not save and close a legacy document with an uncommitted composition', async () => {
  const { run, canvas, saveFile, closeAfterSave } = await open(false);
  fireEvent.compositionStart(canvas);
  await run('file.saveAndClose');
  expect(saveFile).not.toHaveBeenCalled();
  expect(closeAfterSave).not.toHaveBeenCalled();
  fireEvent.compositionEnd(canvas);
  await run('file.saveAndClose');
  expect(saveFile).toHaveBeenCalledOnce();
  expect(closeAfterSave).toHaveBeenCalledOnce();
});

it('guards both close and new after Undo to the baseline during a legacy write', async () => {
  let finish!: () => void;
  const writing = new Promise<void>(resolve => { finish = resolve; });
  const { run, canvas: { editor }, saveFile } = await open(false, writing);
  const initial = editor.getJSON();
  act(() => { editor.commands.insertContent('되돌릴 문구'); });
  await run('file.save');
  expect(saveFile).toHaveBeenCalledOnce();
  act(() => { editor.commands.undo(); });
  expect(editor.getJSON()).toEqual(initial);
  expect(await window.__jaegeulRefreshDirtyBeforeClose!()).toBe(false);
  await run('file.new');
  expect.soft(document.title).toBe(file.name);
  await act(async () => { finish(); });
  expect(await canClose()).toBe(false);
});

it.each(['composing', 'missing'] as const)('defers Studio writes and closing while IME status is %s', async status => {
  const { run, saveFile, closeAfterSave, context, exportHwpx, commit } = await open(true);
  if (status === 'missing') delete context.composing;
  else context.composing = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  expect.soft(canUnload()).toBe(false);
  expect.soft(await canClose()).toBe(false);
  await run('file.save');
  await run('file.saveAndClose');
  expect(exportHwpx).not.toHaveBeenCalled();
  expect(saveFile).not.toHaveBeenCalled();
  expect(closeAfterSave).not.toHaveBeenCalled();
  commit();
  await run('file.saveAndClose');
  expect(saveFile).toHaveBeenCalledOnce();
  expect(JSON.stringify(openHwpx(Uint8Array.from(saveFile.mock.calls[0][0])).content)).toContain('확정된 한글');
  expect(closeAfterSave).toHaveBeenCalledOnce();
  expect(await canClose()).toBe(true);
});

it.each(['undo', 'redo'])('한글 조합 중에는 브라우저 편집기에서 %s 명령이 글을 바꾸지 않습니다', async action => {
  const { run, canvas } = await open(false);
  const { editor } = canvas;
  act(() => { editor.commands.insertContent('가나다'); });
  if (action === 'redo') await run('edit.undo');
  const before = editor.getJSON();
  fireEvent.compositionStart(canvas);
  expect(editor.view.composing).toBe(true);
  await run('edit.' + action);
  expect(editor.getJSON()).toEqual(before);
  fireEvent.compositionEnd(canvas);
  await run('edit.' + action);
  expect(editor.getText()).toBe(action === 'undo' ? '' : '가나다');
});

it.each(['file.new', 'help.shortcuts'])('%s 창 뒤에 초점이 남은 편집기에도 되돌리기가 전달되지 않습니다', async id => {
  const { run, canvas } = await open(false);
  act(() => { canvas.editor.commands.insertContent('편집 중'); canvas.focus(); });
  await run(id);
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: id === 'file.new' ? '계속 편집' : '안내 닫기' }));
  // 창을 연 뒤 바깥에서 본문으로 초점을 옮겨도 단축키 차단은 유지해야 합니다.
  act(() => { canvas.focus(); });
  expect(document.activeElement).toBe(canvas);
  fireEvent.keyDown(canvas, { key: 'z', code: 'KeyZ', ctrlKey: true });
  expect(canvas.editor.getText()).toBe('편집 중');
  fireEvent.click(screen.getByRole('button', { name: id === 'file.new' ? '계속 편집' : '안내 닫기' }));
  fireEvent.keyDown(canvas, { key: 'z', code: 'KeyZ', ctrlKey: true });
  expect(canvas.editor.getText()).toBe('');
});

it.each(['insert.pageBreak', 'edit.selectAll', 'format.fontSizeIncrease'])('조합 중 메뉴에서 %s 명령이 와도 본문과 선택을 유지합니다', async id => {
  const { run, canvas } = await open(false);
  const { editor } = canvas;
  act(() => {
    editor.commands.insertContent('한글 입력');
    editor.commands.setTextSelection({ from: 1, to: 3 });
  });
  const snapshot = () => ({ doc: editor.getJSON(), selection: editor.state.selection.toJSON() });
  const before = snapshot();
  fireEvent.compositionStart(canvas);
  expect(editor.view.composing).toBe(true);
  await run(id);
  expect(snapshot()).toEqual(before);
  fireEvent.compositionEnd(canvas);
  await run(id);
  expect(snapshot()).not.toEqual(before);
});

it.each([
  ['file.new', '저장하지 않은 변경사항', '계속 편집'],
  ['help.shortcuts', /안내/, '안내 닫기'],
] as const)('%s 창에서 Enter가 뒤 문서의 글을 지우지 않고 닫으면 선택이 복원됩니다', async (id, name, close) => {
  const { run, canvas } = await open(false);
  const { editor } = canvas;
  act(() => {
    editor.commands.insertContent('앞 한글 뒤');
    editor.commands.setTextSelection({ from: 3, to: 5 });
    editor.view.focus();
  });
  expect(document.getSelection()?.toString()).toBe('한글');
  const before = editor.getJSON();
  await run(id);
  const prompt = screen.getByRole('dialog', { name });
  fireEvent.keyDown(document.activeElement!, { key: 'Enter', keyCode: 13 });
  expect(editor.getJSON()).toEqual(before);
  expect(prompt.contains(document.activeElement)).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: close }));
  expect(document.activeElement).toBe(canvas);
  expect(document.getSelection()?.toString()).toBe('한글');
});
