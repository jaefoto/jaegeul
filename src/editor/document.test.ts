import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { createEditorExtensions } from './extensions';
import { documentStatistics, findTextMatches, clampZoom } from './document';

describe('AC-13/14/15 document view helpers', () => {
  it('counts Korean characters and nested table paragraphs, without counting XML metadata', () => {
    expect(documentStatistics({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '한글 문서' }] }, { type: 'paragraph' }, { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '표 1' }] }] }] }] }] })).toEqual({ characters: 8, charactersNoSpaces: 6, paragraphs: 3, tables: 1 });
  });
  it('finds Korean across different marks and reports document positions without editing', () => {
    const editor = new Editor({ extensions: createEditorExtensions(), content: '<p>한<strong>글</strong> 문서 한글</p>' });
    const before = editor.getJSON();
    expect(findTextMatches(editor.state.doc, '한글')).toEqual([{ from: 1, to: 3 }, { from: 7, to: 9 }]);
    expect(findTextMatches(editor.state.doc, '없는 말')).toEqual([]);
    expect(editor.getJSON()).toEqual(before);
    editor.destroy();
  });
  it('bounds zoom without changing document content', () => {
    expect(clampZoom(1)).toBe(10);
    expect(clampZoom(10)).toBe(10);
    expect(clampZoom(500)).toBe(500);
    expect(clampZoom(1000)).toBe(500);
    expect(clampZoom(110)).toBe(110);
  });
});
