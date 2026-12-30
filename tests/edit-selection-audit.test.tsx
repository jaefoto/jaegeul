import { Editor } from '@tiptap/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { EditorDialogs } from '../src/components/EditorDialogs';
import { createEditorExtensions } from '../src/editor/extensions';

it('replaces a 200-character selection without leaving half of the trailing emoji', () => {
  const word = '가'.repeat(199) + '😀';
  const editor = new Editor({ extensions: createEditorExtensions(), content: '<p>' + word + '끝</p>' });
  try {
    editor.commands.setTextSelection({ from: 1, to: 1 + word.length });
    render(<EditorDialogs kind="replace" editor={editor} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('바꿀 내용'), { target: { value: '교체' } });
    fireEvent.click(screen.getByRole('button', { name: '모두 바꾸기' }));
    expect(editor.getText()).toBe('교체끝');
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe(word + '끝');
  } finally { cleanup(); editor.destroy(); }
});
