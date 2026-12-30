import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { createEditorExtensions } from './extensions';
import { setFindQuery } from './search';

let editor: Editor;
afterEach(() => editor?.destroy());
const setup = () => editor = new Editor({ extensions: createEditorExtensions(), content: { type: 'doc', content: [{ type: 'paragraph', attrs: { hwpxId: 'original-paragraph' }, content: [{ type: 'text', text: '한글 조합과 문서 편집' }] }] } });

describe('real editor document state', () => {
  it('shows every search match while leaving document JSON untouched', () => {
    setup();
    const before = editor.getJSON();
    setFindQuery(editor, '한글');
    expect(editor.view.dom.querySelectorAll('.find-highlight')).toHaveLength(1);
    expect(editor.getJSON()).toEqual(before);
    setFindQuery(editor, '');
    expect(editor.view.dom.querySelectorAll('.find-highlight')).toHaveLength(0);
  });
  it('keeps HWPX paragraph identity through editing', () => {
    setup();
    editor.commands.setTextSelection(3);
    editor.commands.insertContent('새로운 ');
    expect(editor.getJSON().content?.[0].attrs?.hwpxId).toBe('original-paragraph');
    expect(editor.getText()).toContain('새로운 ');
  });
  it('undoes and redoes Korean text without losing composition characters', () => {
    setup();
    editor.commands.insertContentAt(1, '대한민국 ');
    expect(editor.getText()).toBe('대한민국 한글 조합과 문서 편집');
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe('한글 조합과 문서 편집');
    expect(editor.commands.redo()).toBe(true);
    expect(editor.getText()).toBe('대한민국 한글 조합과 문서 편집');
  });
  it('starts a new editing branch after undo and clears the previous redo', () => {
    setup();
    editor.commands.insertContentAt(1, '첫 편집 ');
    editor.commands.undo();
    editor.commands.insertContentAt(1, '새 편집 ');
    expect(editor.commands.redo()).toBe(false);
    expect(editor.getText()).toBe('새 편집 한글 조합과 문서 편집');
  });
  it.each(['toggleBold', 'toggleItalic', 'toggleUnderline'] as const)('keeps %s inside the same undo history', command => {
    setup();
    editor.commands.selectAll();
    editor.commands[command]();
    const marked = JSON.stringify(editor.getJSON());
    expect(marked).toContain('marks');
    editor.commands.undo();
    expect(JSON.stringify(editor.getJSON())).not.toContain('marks');
    editor.commands.redo();
    expect(JSON.stringify(editor.getJSON())).toBe(marked);
  });
  it('edits font size, alignment and a real table with undo', () => {
    setup();
    editor.chain().selectAll().setFontSize('16pt').setFontFamily('serif').setTextAlign('center').run();
    expect(editor.getJSON().content?.[0].attrs?.textAlign).toBe('center');
    expect(editor.getHTML()).toContain('16pt');
    editor.commands.setTextSelection(editor.state.doc.content.size);
    editor.commands.insertTable({ rows: 2, cols: 3, withHeaderRow: true });
    expect(editor.getJSON().content?.some(node => node.type === 'table')).toBe(true);
    editor.commands.undo();
    expect(editor.getJSON().content?.some(node => node.type === 'table')).toBe(false);
  });
});
