import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, expect, it, onTestFinished } from 'vitest';
import App from '../src/App';

afterEach(cleanup);

async function startTableShortcut() {
  render(<App />);
  const root = await screen.findByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
  // Tiptap의 지연 해제가 jsdom 종료 뒤에 실행되지 않도록 정리한다.
  const { editor } = root;
  onTestFinished(() => editor.destroy());
  editor.view.setProps({ handleScrollToSelection: () => true });
  await act(async () => {});
  expect(fireEvent.keyDown(root, { key: 'n', ctrlKey: true })).toBe(false);
  return root;
}

it.each([
  ['Escape', { key: 'Escape' }],
  ['an IME keystroke', { key: 'Process', isComposing: true }],
  ['a legacy IME keystroke', { key: 'Process', keyCode: 229 }],
  ['Undo', { key: 'z', ctrlKey: true }],
] as const)('does not turn typed t into a table after Ctrl+N interrupted by %s', async (_, interruption) => {
  const root = await startTableShortcut();
  fireEvent.keyDown(root, interruption);
  const allowTyping = fireEvent.keyDown(root, { key: 't' });
  expect(root.editor.getJSON().content?.map(node => node.type)).toEqual(['paragraph']);
  expect(allowTyping).toBe(true);
});

it('keeps the uninterrupted Ctrl+N then T table shortcut', async () => {
  const root = await startTableShortcut();
  expect(fireEvent.keyDown(root, { key: 't' })).toBe(false);
  expect(root.editor.getJSON().content?.some(node => node.type === 'table')).toBe(true);
});
