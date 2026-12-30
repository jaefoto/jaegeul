import { Editor, Extension, type JSONContent } from '@tiptap/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createEditorExtensions } from './extensions';
import { paginateSections } from './pagination';
import { caretStatus } from './status';

let editor: Editor | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; });
const metadata = Extension.create({ name: 'statusTestMetadata', addGlobalAttributes: () => [{ types: ['doc'], attributes: { hwpxSections: { default: null, rendered: false } } }] });
const setup = (content: string | JSONContent) => editor = new Editor({ extensions: [...createEditorExtensions(), metadata], content });

describe('caret status computed from document state and optional measured pages', () => {
  it('reports one logical page and an empty first line without inventing layout', () => {
    const e = setup('<p></p>');
    expect(caretStatus(e)).toEqual({ page: 1, pages: 1, line: 1, column: 1, chars: 0, section: 1, sections: 1, insertMode: 'insert' });
  });

  it('counts Korean and emoji columns as code points and text characters across the whole document', () => {
    const e = setup('<p>가😀나</p><p>한 글</p>');
    e.commands.setTextSelection(4); // 가 + 😀 occupy 3 UTF-16 positions.
    expect(caretStatus(e)).toMatchObject({ page: 1, pages: 1, line: 1, column: 3, chars: 6 });
    e.commands.setTextSelection(9); // second paragraph, after 한 + space.
    expect(caretStatus(e)).toMatchObject({ line: 2, column: 3, chars: 6 });
  });

  it('counts hard breaks and empty paragraphs as logical lines without guessing soft wraps', () => {
    const e = setup('<p>가<br>나</p><p></p><p>다</p>');
    e.commands.setTextSelection(3);
    expect(caretStatus(e)).toMatchObject({ line: 2, column: 1, chars: 3 });
    e.commands.setTextSelection(6);
    expect(caretStatus(e)).toMatchObject({ line: 3, column: 1 });
    e.commands.setTextSelection(8);
    expect(caretStatus(e)).toMatchObject({ line: 4, column: 1 });
  });

  it('uses the selection head, including a backwards selection', () => {
    const e = setup('<p>가나다라</p>');
    e.commands.setTextSelection({ from: 4, to: 2 });
    expect(e.state.selection.head).toBe(2);
    expect(caretStatus(e)).toMatchObject({ column: 2 });
  });

  it('uses measured pages and page-local visual lines when supplied', () => {
    const e = setup('<p>가😀나다라마바</p>');
    const layout = paginateSections([{ id: 's0', page: { height: 25.4, marginTop: 0, marginBottom: 0 }, blocks: [{
      id: 'paragraph', from: 1, to: 9, heightPx: 120, lines: [
        { from: 1, to: 5, topPx: 0, heightPx: 40, text: '가😀나' },
        { from: 5, to: 7, topPx: 40, heightPx: 40, text: '다라' },
        { from: 7, to: 9, topPx: 80, heightPx: 40, text: '마바' },
      ],
    }] }]);
    e.commands.setTextSelection(7);
    expect(caretStatus(e, layout)).toMatchObject({ page: 2, pages: 2, line: 1, column: 1, chars: 7 });
  });

  it('still counts Unicode columns when measured lines omit their optional text', () => {
    const e = setup('<p>가😀나</p>');
    const layout = paginateSections([{ id: 's0', page: { height: 25.4, marginTop: 0, marginBottom: 0 }, blocks: [
      { id: 'p', from: 1, to: 5, heightPx: 20, lines: [{ from: 1, to: 5, topPx: 0, heightPx: 20 }] },
    ] }]);
    e.commands.setTextSelection(4);
    expect(caretStatus(e, layout)).toMatchObject({ page: 1, line: 1, column: 3 });
  });

  it('tracks original and newly inserted blocks across sections and metadata count', () => {
    const e = setup({ type: 'doc', attrs: { hwpxSections: [{ id: 's0' }, { id: 's1' }, { id: 's2' }] }, content: [
      { type: 'paragraph', attrs: { hwpxId: 'fingerprint:s0.p0' }, content: [{ type: 'text', text: '가' }] },
      { type: 'paragraph', attrs: { hwpxId: 'fingerprint:s1.p0' }, content: [{ type: 'text', text: '나' }] },
      { type: 'paragraph', content: [{ type: 'text', text: '다' }] },
    ] });
    e.commands.setTextSelection(7);
    expect(caretStatus(e)).toMatchObject({ page: 1, pages: 1, section: 2, sections: 3, line: 3, column: 1 });
  });

  it('reads layout section order instead of assuming arbitrary IDs are numbers', () => {
    const e = setup('<p>가</p><p>나</p>');
    const geometry = { height: 25.4, marginTop: 0, marginBottom: 0 };
    const layout = paginateSections([
      { id: 'first-section', page: geometry, blocks: [{ id: 'a', from: 1, to: 2, heightPx: 20 }] },
      { id: 'second-section', page: geometry, blocks: [{ id: 'b', from: 4, to: 5, heightPx: 20 }] },
    ]);
    e.commands.setTextSelection(4);
    expect(caretStatus(e, layout)).toMatchObject({ page: 2, pages: 2, section: 2, sections: 2 });
  });

  it('updates after text changes and undo without mutating selection or history', () => {
    const e = setup('<p>한글</p>');
    e.commands.setTextSelection(3);
    const before = caretStatus(e);
    e.commands.insertContent('😀');
    const selection = e.state.selection.toJSON();
    expect(caretStatus(e)).toMatchObject({ chars: 3, column: 4 });
    expect(e.state.selection.toJSON()).toEqual(selection);
    e.commands.undo();
    expect(caretStatus(e)).toEqual(before);
    expect(e.commands.undo()).toBe(false);
  });
});
