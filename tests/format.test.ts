import { Editor, type JSONContent } from '@tiptap/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createEditorExtensions } from '../src/editor/extensions';
import { applyCharacterStyle, applyParagraphStyle, applyPageSettings } from '../src/editor/format';

let editor: Editor | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; });
const setup = (content: string | JSONContent) => editor = new Editor({ extensions: createEditorExtensions(), content });
const allNodes = (node: JSONContent): JSONContent[] => [node, ...(node.content ?? []).flatMap(allNodes)];
const textNodes = (e: Editor) => allNodes(e.getJSON()).filter(n => n.type === 'text');
const markNames = (node: JSONContent) => node.marks?.map(m => m.type) ?? [];
const styleOf = (node: JSONContent) => node.marks?.find(m => m.type === 'textStyle')?.attrs ?? {};

describe('Mac fidelity: dialog formatting is one real editor operation', () => {
  it('changes only the requested character property across mixed formatting', () => {
    const e = setup({ type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'text', text: '앞', marks: [{ type: 'italic' }] },
      { type: 'text', text: '가', marks: [{ type: 'bold' }, { type: 'textStyle', attrs: { fontSize: '12pt', color: '#FF0000' } }, { type: 'hwpxChar', attrs: { ref: 'original:first' } }] },
      { type: 'text', text: '나', marks: [{ type: 'italic' }, { type: 'textStyle', attrs: { fontSize: '18pt', color: '#0000FF' } }, { type: 'hwpxChar', attrs: { ref: 'original:second' } }] },
      { type: 'text', text: '뒤', marks: [{ type: 'underline' }] },
    ] }] });
    const before = textNodes(e);
    e.commands.setTextSelection({ from: 2, to: 4 });
    applyCharacterStyle(e, { backgroundColor: '#FFFF00' });
    const after = textNodes(e);
    expect(after[0]).toEqual(before[0]);
    expect(after[3]).toEqual(before[3]);
    expect(styleOf(after[1])).toMatchObject({ fontSize: '12pt', color: '#FF0000', backgroundColor: '#FFFF00' });
    expect(styleOf(after[2])).toMatchObject({ fontSize: '18pt', color: '#0000FF', backgroundColor: '#FFFF00' });
    expect(markNames(after[1])).toContain('bold');
    expect(markNames(after[2])).toContain('italic');
    expect(after[1].marks).toContainEqual({ type: 'hwpxChar', attrs: { ref: 'original:first', fontSpace: null, tableSegment: null } });
    expect(after[2].marks).toContainEqual({ type: 'hwpxChar', attrs: { ref: 'original:second', fontSpace: null, tableSegment: null } });
  });

  it('applies all character controls together with one undo and redo', () => {
    const e = setup('<p>한글 서식</p>');
    const before = e.getJSON();
    e.commands.selectAll();
    applyCharacterStyle(e, { fontFamily: 'Arial', fontSize: 17, color: '#123456', backgroundColor: '#FFFF00', bold: true, italic: true, underline: true, strike: true });
    const after = e.getJSON();
    expect(styleOf(textNodes(e)[0])).toMatchObject({ fontFamily: 'Arial', fontSize: '17pt', color: '#123456', backgroundColor: '#FFFF00' });
    expect(markNames(textNodes(e)[0])).toEqual(expect.arrayContaining(['bold', 'italic', 'underline', 'strike']));
    expect(e.commands.undo()).toBe(true);
    expect(e.getJSON()).toEqual(before);
    expect(e.commands.undo()).toBe(false);
    expect(e.commands.redo()).toBe(true);
    expect(e.getJSON()).toEqual(after);
  });

  it('explicit false removes only the selected character toggle', () => {
    const e = setup('<p><strong><em>가나다</em></strong></p>');
    e.commands.setTextSelection({ from: 2, to: 3 });
    applyCharacterStyle(e, { bold: false });
    const text = textNodes(e);
    expect(text.map(n => n.text)).toEqual(['가', '나', '다']);
    expect(markNames(text[0])).toEqual(expect.arrayContaining(['bold', 'italic']));
    expect(markNames(text[1])).not.toContain('bold');
    expect(markNames(text[1])).toContain('italic');
    expect(markNames(text[2])).toEqual(expect.arrayContaining(['bold', 'italic']));
  });

  it('changes one paragraph property without resetting that paragraph or its neighbor', () => {
    const e = setup({ type: 'doc', content: [
      { type: 'paragraph', attrs: { hwpxId: 'paragraph-one', textAlign: 'right', lineSpacing: 140, marginLeft: 12, marginRight: 6, textIndent: -3, spaceBefore: 5, spaceAfter: 7 }, content: [{ type: 'text', text: '첫 문단' }] },
      { type: 'paragraph', attrs: { hwpxId: 'paragraph-two', textAlign: 'center', lineSpacing: 180, marginLeft: 20 }, content: [{ type: 'text', text: '이웃 문단' }] },
    ] });
    const neighbor = e.getJSON().content![1];
    e.commands.setTextSelection(2);
    applyParagraphStyle(e, { lineSpacing: 200 });
    expect(e.getJSON().content![0].attrs).toMatchObject({ hwpxId: 'paragraph-one', textAlign: 'right', lineSpacing: 200, marginLeft: 12, marginRight: 6, textIndent: -3, spaceBefore: 5, spaceAfter: 7 });
    expect(e.getJSON().content![1]).toEqual(neighbor);
  });

  it('applies paragraph controls to selected paragraphs as one undoable operation', () => {
    const e = setup('<p>첫 문단</p><p>둘째 문단</p><p>선택 밖</p>');
    const before = e.getJSON();
    e.commands.setTextSelection({ from: 1, to: 10 });
    const changes = { textAlign: 'center', lineSpacing: 180, marginLeft: 12, marginRight: 9, textIndent: -4, spaceBefore: 6, spaceAfter: 8 };
    applyParagraphStyle(e, changes);
    const after = e.getJSON();
    expect(after.content![0].attrs).toMatchObject(changes);
    expect(after.content![1].attrs).toMatchObject(changes);
    expect(after.content![2]).toEqual(before.content![2]);
    expect(e.commands.undo()).toBe(true);
    expect(e.getJSON()).toEqual(before);
    expect(e.commands.undo()).toBe(false);
    expect(e.commands.redo()).toBe(true);
    expect(e.getJSON()).toEqual(after);
  });

  it.each(['character', 'paragraph'] as const)('empty %s changes do not mutate document, selection or history', kind => {
    const e = setup('<p><strong>한글</strong> 문서</p>');
    e.commands.setTextSelection({ from: 1, to: 3 });
    const before = e.getJSON(), selection = e.state.selection.toJSON();
    if (kind === 'character') applyCharacterStyle(e, {}); else applyParagraphStyle(e, {});
    expect(e.getJSON()).toEqual(before);
    expect(e.state.selection.toJSON()).toEqual(selection);
    expect(e.commands.undo()).toBe(false);
  });

  it('keeps page settings in the document with one undo and redo and no body change', () => {
    const e = setup('<p><strong>본문</strong>과 <em>서식</em></p>');
    e.commands.setTextSelection({ from: 2, to: 4 });
    const before = e.getJSON(), selection = e.state.selection.toJSON();
    const settings = { width: 297, height: 210, marginTop: 15, marginBottom: 18, marginLeft: 20, marginRight: 22, header: 8, footer: 9, gutter: 3 };
    applyPageSettings(e, settings);
    const after = e.getJSON();
    expect(after.attrs?.pageSettings).toEqual(settings);
    expect(after.content).toEqual(before.content);
    expect(e.state.selection.toJSON()).toEqual(selection);
    expect(e.commands.undo()).toBe(true);
    expect(e.getJSON()).toEqual(before);
    expect(e.commands.undo()).toBe(false);
    expect(e.commands.redo()).toBe(true);
    expect(e.getJSON()).toEqual(after);
  });
});
