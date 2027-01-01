import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { EditorView } from '@tiptap/pm/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { openHwpx } from '../src/core/hwpx';

type Native = NonNullable<Window['hancraft']>;
type SaveOptions = Parameters<Native['saveFile']>[2];
type Saved = Awaited<ReturnType<Native['saveFile']>>;
const sample = Array.from(readFileSync('samples/01-korean.hwpx'));
const originalPath = '/documents/original.hwpx';
const otherPath = '/documents/other.hwpx';
const originalRevision = 'a'.repeat(64);
const otherRevision = 'b'.repeat(64);
const savedRevision = 'c'.repeat(64);

afterEach(() => { cleanup(); delete window.hancraft; });

async function setup() {
  let command: (id: string) => void = () => {};
  let nextOpen: Awaited<ReturnType<Native['openFile']>> = null;
  let destination = originalPath;
  let saveOverride: ((bytes: number[], name: string, options: SaveOptions) => Promise<Saved>) | undefined;
  const writes = new Map<string, Uint8Array>();
  const requests: { name: string; options: SaveOptions; bytes: Uint8Array }[] = [];
  const closeAfterSave = vi.fn(async () => {});
  const quitAfterSave = vi.fn(async () => {});
  window.hancraft = {
    platform: 'darwin', openFile: async () => nextOpen,
    async saveFile(bytes, name, options) {
      requests.push({ name, options, bytes: new Uint8Array(bytes) });
      if (saveOverride) return saveOverride(bytes, name, options);
      const path = options?.mode === 'save' && options.path ? options.path : destination;
      writes.set(path, new Uint8Array(bytes));
      return { path, name: path.split('/').at(-1)!, revision: savedRevision };
    },
    exportPdf: async () => null, editAction: async () => {}, closeAfterSave, quitAfterSave,
    onCommand(callback) { command = callback; return () => { command = () => {}; }; },
  } as Native;
  render(createElement(App));
  const canvas = await screen.findByRole('textbox', { name: '문서 편집 영역' });
  const view = (canvas as unknown as { editor: { view: EditorView } }).editor.view;
  const run = async (id: string) => { await act(async () => { command(id); }); };
  const open = async (path = originalPath, bytes = sample) => {
    nextOpen = { path, name: path.split('/').at(-1)!, bytes, revision: path === originalPath ? originalRevision : otherRevision };
    await run('file.open');
  };
  const edit = (text: string) => act(() => { view.dispatch(view.state.tr.insertText(text, 1)); });
  const saved = async () => { await waitFor(() => expect(screen.getByTestId('save-status').textContent).toContain('변경사항 없음')); };
  return { run, open, edit, saved, requests, writes, closeAfterSave, quitAfterSave,
    destination(path: string) { destination = path; },
    override(fn: typeof saveOverride) { saveOverride = fn; },
  };
}

describe('native renderer save destination and document session', () => {
  it('keeps the native window title synchronized with new, opened and renamed documents for close confirmation', async () => {
    const app = await setup();
    expect(window.document.title).toBe('새 문서.hwpx');
    await app.open();
    expect(window.document.title).toBe('original.hwpx');
    app.destination(otherPath);
    await app.run('file.saveAs');
    expect(window.document.title).toBe('other.hwpx');
    await app.run('file.new');
    expect(window.document.title).toBe('새 문서.hwpx');
  });

  it('ordinary saves overwrite the opened destination and retain the returned path for the next save', async () => {
    const app = await setup();
    await app.open();
    app.edit('첫 저장 ');
    await app.run('file.save');
    await app.saved();
    expect(app.requests[0].options).toEqual({ mode: 'save', path: originalPath, revision: originalRevision });
    expect(openHwpx(app.writes.get(originalPath)!).content.content?.[0].content?.map(n => n.text ?? '').join('')).toContain('첫 저장 ');
    app.edit('두 번째 저장 ');
    await app.run('file.save');
    expect(app.requests[1].options).toEqual({ mode: 'save', path: originalPath, revision: savedRevision });
    expect(openHwpx(app.writes.get(originalPath)!).content.content?.[0].content?.map(n => n.text ?? '').join('')).toContain('두 번째 저장 ');
    expect(app.closeAfterSave).not.toHaveBeenCalled();
  });

  it('save-as explicitly requests a new destination and subsequent ordinary saves use that destination', async () => {
    const app = await setup();
    await app.open();
    app.destination(otherPath);
    await app.run('file.saveAs');
    expect(app.requests[0].options).toEqual({ mode: 'saveAs' });
    expect(app.writes.has(originalPath)).toBe(false);
    expect(app.writes.get(otherPath)).toEqual(new Uint8Array(sample));
    app.edit('새 경로 ');
    await app.run('file.save');
    expect(app.requests[1].options).toEqual({ mode: 'save', path: otherPath, revision: savedRevision });
  });

  it('an unnamed document prompts once and then uses the successful save destination', async () => {
    const app = await setup();
    app.edit('이름 없는 문서');
    await app.run('file.save');
    expect(app.requests[0].options).toEqual({ mode: 'save', path: undefined });
    await app.run('file.save');
    expect(app.requests[1].options).toEqual({ mode: 'save', path: originalPath, revision: savedRevision });
  });

  it('a new document clears the old native destination', async () => {
    const app = await setup();
    await app.open();
    await app.run('file.new');
    app.edit('새 문서 본문');
    app.destination(otherPath);
    await app.run('file.save');
    expect(app.requests[0].options).toEqual({ mode: 'save', path: undefined });
    expect(app.writes.has(originalPath)).toBe(false);
    expect(app.writes.has(otherPath)).toBe(true);
  });

  it('a malformed native open retains the prior destination and document', async () => {
    const app = await setup();
    await app.open();
    await app.open(otherPath, [1, 2, 3]);
    expect(screen.getByRole('alert').textContent).toMatch(/[가-힣]/);
    await app.run('file.save');
    expect(app.requests[0].options).toEqual({ mode: 'save', path: originalPath, revision: originalRevision });
    expect(app.writes.get(originalPath)).toEqual(new Uint8Array(sample));
  });

  it('opening bytes through the browser file input clears a prior native destination', async () => {
    const app = await setup();
    await app.open();
    const file = new File([new Uint8Array(sample)], 'browser.hwpx');
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new Uint8Array(sample).buffer });
    fireEvent.change(screen.getByLabelText('문서 파일 선택'), { target: { files: [file] } });
    await screen.findByText('browser.hwpx');
    app.destination(otherPath);
    await app.run('file.save');
    expect(app.requests[0].options).toEqual({ mode: 'save', path: undefined });
    expect(app.writes.has(originalPath)).toBe(false);
  });

  it('cancelled save-as keeps the prior path and unsaved changes', async () => {
    const app = await setup();
    await app.open();
    app.edit('취소해도 보존 ');
    app.override(async () => null);
    await app.run('file.saveAs');
    expect(screen.getByTestId('save-status').textContent).toContain('변경사항 있음');
    app.override(undefined);
    await app.run('file.save');
    expect(app.requests[1].options).toEqual({ mode: 'save', path: originalPath, revision: originalRevision });
    expect(openHwpx(app.writes.get(originalPath)!).content.content?.[0].content?.map(n => n.text ?? '').join('')).toContain('취소해도 보존 ');
  });

  it('failed save-as keeps the old destination and dirty state', async () => {
    const app = await setup();
    await app.open();
    app.edit('실패 후 본문 ');
    app.override(async () => { throw new Error('시험용 쓰기 실패'); });
    await app.run('file.saveAs');
    expect(screen.getByRole('alert').textContent).toContain('시험용 쓰기 실패');
    expect(screen.getByTestId('save-status').textContent).toContain('변경사항 있음');
    app.override(undefined);
    await app.run('file.save');
    expect(app.requests[1].options).toEqual({ mode: 'save', path: originalPath, revision: originalRevision });
  });

  it('a late save result cannot replace a newer document destination', async () => {
    const app = await setup();
    await app.open();
    let finish: ((result: Saved) => void) | undefined;
    app.override(() => new Promise(resolve => { finish = resolve; }));
    await app.run('file.saveAs');
    await app.open(otherPath);
    await act(async () => { finish!({ path: '/documents/stale.hwpx', name: 'stale.hwpx', revision: savedRevision }); });
    expect(screen.getByText('other.hwpx')).toBeDefined();
    app.override(undefined);
    await app.run('file.save');
    expect(app.requests[1].options).toEqual({ mode: 'save', path: otherPath, revision: otherRevision });
  });

  it('repeated save commands share one in-flight write and preserve edits made meanwhile', async () => {
    const app = await setup();
    await app.open();
    app.edit('저장 전 ');
    let finish: ((result: Saved) => void) | undefined;
    app.override(() => new Promise(resolve => { finish = resolve; }));
    await app.run('file.save');
    await app.run('file.save');
    expect(app.requests).toHaveLength(1);
    app.edit('저장 중 ');
    await act(async () => { finish!({ path: originalPath, name: 'original.hwpx', revision: savedRevision }); });
    expect(screen.getByTestId('save-status').textContent).toContain('변경사항 있음');
    expect(openHwpx(app.requests[0].bytes).content.content?.[0].content?.map(n => n.text ?? '').join('')).not.toContain('저장 중 ');
    app.override(undefined);
    fireEvent.click(screen.getAllByRole('button', { name: /^저장$/ })[0]);
    await app.saved();
    expect(app.requests[1].options).toEqual({ mode: 'save', path: originalPath, revision: savedRevision });
    expect(openHwpx(app.writes.get(originalPath)!).content.content?.[0].content?.map(n => n.text ?? '').join('')).toContain('저장 중 ');
  });

  it('save-and-close closes once only after the current document has been saved successfully', async () => {
    const app = await setup();
    await app.open();
    app.edit('저장하고 닫을 본문 ');
    let finish: ((result: Saved) => void) | undefined;
    app.override(() => new Promise(resolve => { finish = resolve; }));
    await app.run('file.saveAndClose');
    expect(app.requests).toHaveLength(1);
    expect(app.closeAfterSave).not.toHaveBeenCalled();
    expect(openHwpx(app.requests[0].bytes).content.content?.[0].content?.map(n => n.text ?? '').join('')).toContain('저장하고 닫을 본문 ');
    await act(async () => { finish!({ path: originalPath, name: 'original.hwpx', revision: savedRevision }); });
    await app.saved();
    expect(app.closeAfterSave).toHaveBeenCalledTimes(1);
  });

  it('save-and-close keeps the window open when the user cancels the save dialog', async () => {
    const app = await setup();
    app.edit('취소한 저장 본문 ');
    app.override(async () => null);
    await app.run('file.saveAndClose');
    expect(app.requests).toHaveLength(1);
    expect(app.closeAfterSave).not.toHaveBeenCalled();
    expect(screen.getByTestId('save-status').textContent).toContain('변경사항 있음');
    expect(screen.getByRole('textbox', { name: '문서 편집 영역' }).textContent).toContain('취소한 저장 본문 ');
  });

  it('save-and-close keeps the window open and dirty when writing fails', async () => {
    const app = await setup();
    await app.open();
    app.edit('실패해도 남는 본문 ');
    app.override(async () => { throw new Error('닫기 전 시험용 쓰기 실패'); });
    await app.run('file.saveAndClose');
    expect(app.requests).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toContain('닫기 전 시험용 쓰기 실패');
    expect(app.closeAfterSave).not.toHaveBeenCalled();
    expect(screen.getByTestId('save-status').textContent).toContain('변경사항 있음');
  });

  it('save-and-close keeps the window open when text is added during the pending write', async () => {
    const app = await setup();
    await app.open();
    app.edit('저장 전 본문 ');
    let finish: ((result: Saved) => void) | undefined;
    app.override(() => new Promise(resolve => { finish = resolve; }));
    await app.run('file.saveAndClose');
    expect(app.requests).toHaveLength(1);
    app.edit('저장 중 추가 본문 ');
    expect(openHwpx(app.requests[0].bytes).content.content?.[0].content?.map(n => n.text ?? '').join('')).not.toContain('저장 중 추가 본문 ');
    await act(async () => { finish!({ path: originalPath, name: 'original.hwpx', revision: savedRevision }); });
    expect(app.closeAfterSave).not.toHaveBeenCalled();
    expect(screen.getByTestId('save-status').textContent).toContain('변경사항 있음');
    expect(screen.getByRole('textbox', { name: '문서 편집 영역' }).textContent).toContain('저장 중 추가 본문 ');
  });

  it('save-and-close cannot close a newer document session after an older write completes', async () => {
    const app = await setup();
    let finish: ((result: Saved) => void) | undefined;
    app.override(() => new Promise(resolve => { finish = resolve; }));
    await app.run('file.saveAndClose');
    expect(app.requests).toHaveLength(1);
    // Both blank documents have the same content: their session identity must prevent a stale close.
    await app.run('file.new');
    expect(screen.getByText('새 문서.hwpx')).toBeDefined();
    await act(async () => { finish!({ path: originalPath, name: 'original.hwpx', revision: savedRevision }); });
    expect(app.closeAfterSave).not.toHaveBeenCalled();
    expect(screen.getByText('새 문서.hwpx')).toBeDefined();
    expect(screen.getByRole('textbox', { name: '문서 편집 영역' }).textContent).toBe('');
    expect(screen.getByTestId('save-status').textContent).toContain('변경사항 없음');
  });
});

describe('native save-and-quit intent', () => {
  it('quits the application after a successful current save instead of only closing its window', async () => {
    const app = await setup(); app.edit('저장 후 종료할 내용');
    await app.run('file.saveAndQuit');
    expect(app.requests).toHaveLength(1);
    expect(app.quitAfterSave).toHaveBeenCalledTimes(1);
    expect(app.closeAfterSave).not.toHaveBeenCalled();
  });
  it('keeps the application running after save cancellation and preserves ordinary close semantics', async () => {
    const app = await setup(); app.edit('종료 저장 취소');
    app.override(async () => null); await app.run('file.saveAndQuit');
    expect(app.requests).toHaveLength(1);
    expect(app.quitAfterSave).not.toHaveBeenCalled();
    app.override(undefined); await app.run('file.saveAndClose');
    expect(app.closeAfterSave).toHaveBeenCalledTimes(1);
    expect(app.quitAfterSave).not.toHaveBeenCalled();
  });
});

it('저장 중 요청한 다른 이름으로 저장이 생략되면 첫 저장 결과와 구분해 알립니다', async () => {
  const app = await setup();
  await app.open();
  app.edit('원본에만 저장된 글');
  let finish!: (result: Saved) => void;
  app.override(() => new Promise(resolve => { finish = resolve; }));
  await app.run('file.save');
  await app.run('file.saveAs');
  expect(app.requests).toHaveLength(1);
  expect.soft(screen.queryByRole('alert')?.textContent).toContain('다른 이름으로 저장');
  await act(async () => { finish({ path: originalPath, name: 'original.hwpx', revision: savedRevision }); });
  await app.saved();
  const message = screen.queryByRole('alert')?.textContent;
  expect.soft(message).toContain('저장했습니다');
  expect.soft(message).toContain('다른 이름으로 저장');
  app.override(undefined);
  app.destination(otherPath);
  await app.run('file.saveAs');
  expect(app.writes.has(otherPath)).toBe(true);
  expect(screen.queryByRole('alert')).toBeNull();
});
