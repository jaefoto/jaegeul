import { Editor, type JSONContent } from '@tiptap/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createEditorExtensions } from '../src/editor/extensions';
import { replaceMatches } from '../src/editor/replace';

let editor: Editor | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; });
const setup = (content: string | JSONContent) => editor = new Editor({ extensions: createEditorExtensions(), content });
const nodes = (node: JSONContent): JSONContent[] => [node, ...(node.content ?? []).flatMap(nodes)];

describe('Mac fidelity: real editor find and replace contract', () => {
  it('replaces a Korean match crossing marks and preserves surrounding text formatting', () => {
    const e = setup('<p><em>앞 </em><strong>한</strong>글<em> 뒤</em></p>');
    expect(replaceMatches(e, '한글', '한국어', true)).toBe(1);
    expect(e.getText()).toBe('앞 한국어 뒤');
    const text = nodes(e.getJSON()).filter(n => n.type === 'text');
    expect(text.find(n => n.text?.includes('앞'))?.marks).toContainEqual({ type: 'italic' });
    expect(text.find(n => n.text?.includes('뒤'))?.marks).toContainEqual({ type: 'italic' });
    expect(text.find(n => n.text?.includes('한국어'))?.marks).toContainEqual({ type: 'bold' });
  });

  it('uses UTF-16 document positions after emoji without damaging a surrogate pair', () => {
    const e = setup('<p>😀한글😀한글끝</p>');
    expect(replaceMatches(e, '한글', '가', true)).toBe(2);
    expect(e.getText()).toBe('😀가😀가끝');
    expect(nodes(e.getJSON()).filter(n => n.type === 'text').map(n => n.text).join('')).not.toMatch(/[\uFFFD]/);
  });

  it('replaces matches inside separate table cells without changing the table structure', () => {
    const e = setup({ type: 'doc', content: [{ type: 'table', content: [{ type: 'tableRow', content: [
      { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '한글 사과' }] }] },
      { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '배 한글' }] }] },
    ] }] }, { type: 'paragraph' }] });
    expect(replaceMatches(e, '한글', '한국어', true)).toBe(2);
    const all = nodes(e.getJSON());
    expect(all.filter(n => n.type === 'table')).toHaveLength(1);
    expect(all.filter(n => n.type === 'tableRow')).toHaveLength(1);
    expect(all.filter(n => n.type === 'tableCell')).toHaveLength(2);
    expect(all.filter(n => n.type === 'text').map(n => n.text)).toEqual(['한국어 사과', '배 한국어']);
  });

  it('replaces only original matches when replacement itself contains the query', () => {
    const e = setup('<p>a a</p>');
    expect(replaceMatches(e, 'a', 'aa', true)).toBe(2);
    expect(e.getText()).toBe('aa aa');
  });

  it('treats query and replacement literally rather than as a regular expression or template', () => {
    const e = setup('<p>a.b axb a.b</p>');
    expect(replaceMatches(e, 'a.b', '$&', true)).toBe(2);
    expect(e.getText()).toBe('$& axb $&');
  });

  it('allows an empty replacement to delete every original match', () => {
    const e = setup('<p>한글 시작 한글 끝</p>');
    expect(replaceMatches(e, '한글', '', true)).toBe(2);
    expect(e.getText()).toBe(' 시작  끝');
  });

  it('undoes all replacements in one step and redoes them together', () => {
    const e = setup('<p><strong>한글</strong> 한글</p><p>한글 끝</p>');
    const before = e.getJSON();
    expect(replaceMatches(e, '한글', '긴 한국어', true)).toBe(3);
    const after = e.getJSON();
    expect(e.commands.undo()).toBe(true);
    expect(e.getJSON()).toEqual(before);
    expect(e.commands.undo()).toBe(false);
    expect(e.commands.redo()).toBe(true);
    expect(e.getJSON()).toEqual(after);
  });

  it.each(['', '일치하지 않음'])('does not mutate content, selection or history for query %j', query => {
    const e = setup('<p>한글 문서</p>');
    e.commands.setTextSelection({ from: 2, to: 4 });
    const before = e.getJSON(), selection = e.state.selection.toJSON();
    expect(replaceMatches(e, query, '새 내용', true)).toBe(0);
    expect(e.getJSON()).toEqual(before);
    expect(e.state.selection.toJSON()).toEqual(selection);
    expect(e.commands.undo()).toBe(false);
  });

  it('prefers an exactly selected match for single replacement', () => {
    const e = setup('<p>한글 한글 한글</p>');
    e.commands.setTextSelection({ from: 4, to: 6 });
    expect(replaceMatches(e, '한글', '선택', false)).toBe(1);
    expect(e.getText()).toBe('한글 선택 한글');
  });

  it('uses the next match from the caret and wraps after the last match', () => {
    const e = setup('<p>한글 한글 끝</p>');
    e.commands.setTextSelection(3);
    expect(replaceMatches(e, '한글', '다음', false)).toBe(1);
    expect(e.getText()).toBe('한글 다음 끝');
    e.commands.setTextSelection(e.state.doc.content.size - 1);
    expect(replaceMatches(e, '한글', '처음', false)).toBe(1);
    expect(e.getText()).toBe('처음 다음 끝');
  });

  it('does not match across paragraphs or opaque original objects', () => {
    const e = setup({ type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: '가' }] },
      { type: 'paragraph', content: [{ type: 'text', text: '나' }] },
      { type: 'paragraph', content: [{ type: 'text', text: '가' },
        { type: 'hwpxObject', attrs: { hwpxRef: 'opaque-object', label: '그림' } }, { type: 'text', text: '나' }] },
    ] });
    const before = e.getJSON();
    expect(replaceMatches(e, '가나', '변경', true)).toBe(0);
    expect(e.getJSON()).toEqual(before);
    expect(nodes(e.getJSON()).filter(n => n.type === 'hwpxObject')).toHaveLength(1);
  });
});
