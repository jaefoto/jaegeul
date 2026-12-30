import { readFileSync } from 'node:fs';
import type { Editor } from '@tiptap/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function setup() {
  render(<App />);
  const root = await screen.findByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
  root.editor.view.setProps({ handleScrollToSelection: () => true });
  function select(name: string) {
    let finish!: (data: ArrayBuffer) => void, fail!: (reason: Error) => void;
    const read = new Promise<ArrayBuffer>((resolve, reject) => { finish = resolve; fail = reject; });
    const file = new File([], name);
    const arrayBuffer = vi.fn(() => read);
    Object.defineProperty(file, 'arrayBuffer', { value: arrayBuffer });
    fireEvent.change(screen.getByLabelText('문서 파일 선택'), { target: { files: [file] } });
    expect(arrayBuffer).toHaveBeenCalledOnce();
    return {
      complete: () => act(async () => { finish(new Uint8Array(readFileSync('samples/01-korean.hwpx')).buffer); }),
      reject: () => act(async () => { fail(new Error('파일 읽기 실패')); }),
    };
  }
  return { root, select };
}

it('keeps the last selection when a previous browser file read finishes out of order', async () => {
  const { root, select } = await setup();
  const late = select('먼저.hwpx');
  await select('마지막.hwpx').complete();
  await late.complete();
  expect(document.title).toBe('마지막.hwpx');
  expect(root.textContent).toContain('안녕하세요');
});

it('reports a browser read failure without clearing edits or preventing a retry', async () => {
  const { root, select } = await setup();
  const file = select('사본.hwpx');
  await act(async () => { root.editor.commands.insertContent('읽기 중 편집'); });
  await file.reject();
  expect(screen.getByRole('alert').textContent).toContain('파일 읽기 실패');
  expect(root.textContent).toContain('읽기 중 편집');
  await select('사본.hwpx').complete();
  fireEvent.click(screen.getByRole('button', { name: '계속 편집' }));
  expect(root.textContent).toContain('읽기 중 편집');
});

it.each(['save', 'replace'])('retains edits when a browser download is requested but never saved (%s)', async mode => {
  const { root, select } = await setup();
  // No Electron bridge and no file write. Simulate a browser suppressing the download.
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:pending'; }
    static revokeObjectURL() {}
  });
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const file = mode === 'replace' ? select('열려던 문서.hwpx') : undefined;
  await act(async () => { root.editor.commands.insertContent('다운로드하지 못한 편집'); });
  if (file) await file.complete();
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: file ? '저장 후 계속' : '저장' })[0]);
  });
  expect(download).toHaveBeenCalledOnce();
  expect.soft(root.textContent).toContain('다운로드하지 못한 편집');
  expect.soft(screen.getByTestId('save-status').textContent).toContain('변경사항 있음');
  expect.soft(document.querySelector('.toast')?.textContent).not.toContain('저장했습니다');
  const close = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(close);
  expect(close.defaultPrevented).toBe(true);
  if (file) {
    const prompt = screen.getByRole('dialog', { name: '저장하지 않은 변경사항' });
    expect(prompt.textContent).toContain('다운로드');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '저장하지 않고 계속' })); });
    expect(root.textContent).toContain('안녕하세요');
  }
});
