import { act, cleanup, render, screen } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, openHwpx } from '../src/core/hwpx';

afterEach(() => { cleanup(); delete window.hancraft; });

it('keeps close protection when undo restores the old baseline during an outstanding overwrite', async () => {
  const file = { path: '/documents/원본.hwpx', name: '원본.hwpx' };
  let command!: (id: string) => void;
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const saveFile = vi.fn(async (_bytes: number[]) => { await pending; return file; });
  window.hancraft = {
    platform: 'darwin', openFile: async () => ({ ...file, bytes: [...createDocument().source] }),
    saveFile, exportPdf: async () => null, editAction: async () => {},
    onCommand(callback) { command = callback; return () => {}; },
  };
  render(<App/>);
  const canvas = await screen.findByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
  const { editor } = canvas;
  editor.view.setProps({ handleScrollToSelection: () => true });
  const blocksClose = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  await act(async () => { command('file.open'); });
  expect(window.document.title).toBe(file.name);
  expect(blocksClose()).toBe(false);
  const initial = editor.getJSON();
  act(() => { editor.commands.insertContent('되돌릴 문구'); });
  expect(blocksClose()).toBe(true);
  await act(async () => { command('file.save'); });
  expect(saveFile).toHaveBeenCalledOnce();
  expect(JSON.stringify(openHwpx(Uint8Array.from(saveFile.mock.calls[0][0])).content)).toContain('되돌릴 문구');
  act(() => { editor.commands.undo(); });
  expect(editor.getJSON()).toEqual(initial);
  const protectedDuringWrite = blocksClose();
  await act(async () => { finish(); });
  expect(blocksClose()).toBe(true);
  expect(protectedDuringWrite).toBe(true);
});
