import type { Editor } from '@tiptap/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import App from '../src/App';

afterEach(cleanup);

async function setup() {
  render(<App />);
  const { editor } = await screen.findByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
  editor.view.setProps({ handleScrollToSelection: () => true });
  await act(async () => {});
  const field = screen.getByRole('spinbutton', { name: '줄 간격' }) as HTMLInputElement;
  expect(field.value).toBe('160');
  expect(editor.can().undo()).toBe(false);
  return { editor, field };
}

it('does not apply zero spacing or create undo history when leaving the line spacing field blank', async () => {
  const { editor, field } = await setup();
  const before = editor.getJSON();
  fireEvent.change(field, { target: { value: '' } });
  fireEvent.blur(field);
  expect(editor.getJSON()).toEqual(before);
  expect(editor.can().undo()).toBe(false);
  expect(field.value).toBe('160');
});

it('steps from the current paragraph spacing when the line spacing field is blank', async () => {
  const { editor, field } = await setup();
  fireEvent.change(field, { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: '줄 간격 늘리기' }));
  expect(editor.getAttributes('paragraph').lineSpacing).toBe(170);
});

it('still accepts an explicit zero in the line spacing field and supports undo', async () => {
  const { editor, field } = await setup();
  const before = editor.getJSON();
  fireEvent.change(field, { target: { value: '0' } });
  fireEvent.blur(field);
  expect(editor.getAttributes('paragraph').lineSpacing).toBe(0);
  act(() => { expect(editor.commands.undo()).toBe(true); });
  expect(editor.getJSON()).toEqual(before);
});
