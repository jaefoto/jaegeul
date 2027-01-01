import type { Editor } from '@tiptap/core';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { openHwpx } from '../src/core/hwpx';

afterEach(() => { cleanup(); delete window.hancraft; vi.useRealTimers(); });

it('편집기가 만들어진 직후 입력한 글도 닫기 전에 확인하고 실제 파일에 저장합니다', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let command!: (id: string) => void;
  const saveFile = vi.fn(async (_bytes: number[]) => ({ name: '첫 글.hwpx', path: '/docs/첫 글.hwpx' }));
  window.hancraft = {
    platform: 'darwin', editAction: async () => {}, exportPdf: async () => null,
    openFile: async () => null, saveFile, onCommand(fn) { command = fn; return () => {}; },
  };
  render(<App />);
  const { editor } = screen.getByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
  editor.view.setProps({ handleScrollToSelection: () => true });
  const mayClose = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  expect(mayClose()).toBe(true);
  expect(editor.isInitialized).toBe(false);
  act(() => { editor.commands.insertContent('한글 첫 입력'); });
  expect.soft(mayClose()).toBe(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(editor.isInitialized).toBe(true);
  expect.soft(mayClose()).toBe(false);
  await act(async () => { command('file.save'); });
  expect(saveFile).toHaveBeenCalledOnce();
  const saved = openHwpx(Uint8Array.from(saveFile.mock.calls[0][0]));
  expect(JSON.stringify(saved.content)).toContain('한글 첫 입력');
  expect(mayClose()).toBe(true);
});
