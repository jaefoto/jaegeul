import { createElement } from 'react';
import { Editor } from '@tiptap/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { EditorDialogs } from '../src/components/EditorDialogs';
import { createEditorExtensions } from '../src/editor/extensions';
import { createDocument, openHwpx, saveHwpx } from '../src/core/hwpx';

let editor: Editor | undefined;
afterEach(() => { cleanup(); editor?.destroy(); editor = undefined; });
function setup() {
  const doc = createDocument();
  editor = new Editor({ extensions: createEditorExtensions(), content: '<p>한글 크기</p>' });
  editor.commands.selectAll();
  let closed = false;
  render(createElement(EditorDialogs, { kind: 'font', editor, onClose() { closed = true; } }));
  const size = screen.getByLabelText('글자 크기') as HTMLInputElement;
  return { doc, size, get closed() { return closed; } };
}

describe('character dialog size acceptance and preservation', () => {
  it.each(['1.1', '120', '4096'])('accepts %s pt, saves it and makes the whole dialog one undoable action', value => {
    const app = setup();
    const before = editor!.getJSON();
    fireEvent.change(app.size, { target: { value } });
    expect(app.size.checkValidity()).toBe(true);
    fireEvent.submit(app.size.closest('form')!);
    expect(app.closed).toBe(true);
    const after = editor!.getJSON();
    const reopened = openHwpx(saveHwpx(app.doc, after));
    expect(reopened.content.content?.[0].content?.[0].marks?.find(mark => mark.type === 'textStyle')?.attrs?.fontSize).toBe(`${Number(value)}pt`);
    expect(editor!.commands.undo()).toBe(true);
    expect(editor!.getJSON()).toEqual(before);
    expect(editor!.commands.undo()).toBe(false);
    expect(editor!.commands.redo()).toBe(true);
    expect(editor!.getJSON()).toEqual(after);
  });

  it.each(['0.9', '4096.1', '17.15'])('refuses %s pt even if a caller bypasses HTML form validation', value => {
    const app = setup();
    const before = editor!.getJSON();
    fireEvent.change(app.size, { target: { value } });
    fireEvent.submit(app.size.closest('form')!);
    expect(app.closed).toBe(false);
    expect(screen.getByRole('alert').textContent).toMatch(/1.*4096.*0\.1/);
    expect(editor!.getJSON()).toEqual(before);
    expect(editor!.commands.undo()).toBe(false);
  });
});
