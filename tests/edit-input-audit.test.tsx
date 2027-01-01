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

it.each([
  ['조합 표시', { isComposing: true, keyCode: 13 }],
  ['조합 키 코드', { keyCode: 229 }],
] as const)('%s가 붙은 Enter가 본문에서 선택한 글을 지우거나 문단을 나누지 않습니다', async (_, ime) => {
  render(<App />);
  const root = await screen.findByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
  const { editor } = root;
  onTestFinished(() => editor.destroy());
  editor.view.setProps({ handleScrollToSelection: () => true });
  act(() => {
    editor.commands.insertContent('앞 한글 뒤');
    editor.commands.setTextSelection({ from: 3, to: 5 });
  });
  // 조합 경계에서는 편집기의 내부 상태와 마지막 키 이벤트의 표시가 다를 수 있습니다.
  const before = editor.getJSON();
  expect.soft(fireEvent.keyDown(root, { key: 'Enter', code: 'Enter', ...ime })).toBe(true);
  expect(editor.getJSON()).toEqual(before);
  fireEvent.keyDown(root, { key: 'Enter', code: 'Enter', keyCode: 13 });
  expect(editor.state.doc.childCount).toBe(2);
});
