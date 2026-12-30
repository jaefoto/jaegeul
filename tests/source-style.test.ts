import { Editor, type JSONContent } from '@tiptap/core';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { createDocument, openHwpx, saveHwpx } from '../src/core/hwpx';
import { createEditorExtensions } from '../src/editor/extensions';
import { applySourceStyle } from '../src/editor/source-style';
import { readFileSync } from 'node:fs';

let editor: Editor | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; });
const all = (node: JSONContent): JSONContent[] => [node, ...(node.content ?? []).flatMap(all)];
const textStyle = (node: JSONContent) => node.marks?.find(mark => mark.type === 'textStyle')?.attrs;
function source() {
  const files = unzipSync(createDocument().source);
  let header = strFromU8(files['Contents/header.xml']);
  const character = header.match(/<hh:charPr id="0"[\s\S]*?<\/hh:charPr>/)![0]
    .replace('id="0"', 'id="99"').replace('height="1000"', 'height="1700"')
    .replace('textColor="#000000"', 'textColor="#004488"').replace('</hh:charPr>', '<hh:bold/></hh:charPr>')
    .replace(/(<hh:spacing[^>]*hangul=")0/, '$1-7');
  const paragraph = header.match(/<hh:paraPr id="0"[\s\S]*?<\/hh:paraPr>/)![0]
    .replace('id="0"', 'id="99"').replace('horizontal="JUSTIFY"', 'horizontal="RIGHT"')
    .replace('value="160"', 'value="210"').replace('<hc:left value="0"', '<hc:left value="2400"')
    .replace('keepWithNext="0"', 'keepWithNext="1"');
  header = header.replace('</hh:charProperties>', character + '</hh:charProperties>')
    .replace('</hh:paraProperties>', paragraph + '</hh:paraProperties>')
    .replace('</hh:styles>', '<hh:style id="99" type="PARA" name="공동 제목" engName="Shared heading" paraPrIDRef="99" charPrIDRef="99" nextStyleIDRef="0" langID="1042" lockForm="0"/>'
      + '<hh:style id="100" type="PARA" name="동일 모양" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0"/>'
      + '</hh:styles>')
    .replace('<hh:charProperties itemCnt="1"', '<hh:charProperties itemCnt="2"')
    .replace('<hh:paraProperties itemCnt="1"', '<hh:paraProperties itemCnt="2"')
    .replace('<hh:styles itemCnt="1"', '<hh:styles itemCnt="3"');
  files['Contents/header.xml'] = strToU8(header);
  files['Contents/section0.xml'] = strToU8(strFromU8(files['Contents/section0.xml']).replace('<hp:t/>', '<hp:t>첫 문단 한글😀</hp:t>')
    .replace('</hs:sec>', '<hp:p id="1" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>둘째 문단</hp:t></hp:run></hp:p></hs:sec>'));
  return zipSync(files);
}
const load = () => {
  const document = openHwpx(source());
  editor = new Editor({ extensions: createEditorExtensions(), content: document.content });
  return document;
};
const section = (bytes: Uint8Array) => new DOMParser().parseFromString(strFromU8(unzipSync(bytes)['Contents/section0.xml']), 'application/xml');
const paragraphs = (bytes: Uint8Array) => Array.from(section(bytes).getElementsByTagNameNS('http://www.hancom.co.kr/hwpml/2011/paragraph', 'p'));

describe('source style selection', () => {
  it.each(['03-table.hwpx', '07-merged-table.hwpx'])('gives a new paragraph below the real %s table the body style and preserves it through save and history', filename => {
    const document = openHwpx(new Uint8Array(readFileSync(`samples/${filename}`)));
    editor = new Editor({ extensions: createEditorExtensions(), content: document.content });
    const table = editor.getJSON().content!.findIndex(node => node.type === 'table');
    expect(table).toBeGreaterThanOrEqual(0);
    const tablePosition = editor.state.doc.content.content.slice(0, table).reduce((sum, node) => sum + node.nodeSize, 0);
    const bodyStyle = document.styles.find(style => style.id === '0');
    expect(bodyStyle?.name).toBe('기본');
    editor.commands.setNodeSelection(tablePosition);
    const before = editor.getJSON();
    expect(editor.chain().createParagraphNear().insertContent('표 아래 새 문단 한글').run()).toBe(true);
    const after = editor.getJSON(), paragraph = after.content![table + 1];
    expect(paragraph.type).toBe('paragraph');
    expect(paragraph.attrs?.hwpxStyleId).toBe('0');
    expect(document.styles.find(style => style.id === editor!.getAttributes('paragraph').hwpxStyleId)?.name).toBe(bodyStyle!.name);
    expect(editor.state.doc.child(table + 1).textContent).toBe('표 아래 새 문단 한글');
    const reopened = openHwpx(saveHwpx(document, after));
    expect(reopened.content.content![table + 1].attrs?.hwpxStyleId).toBe('0');
    expect(editor.commands.undo()).toBe(true); expect(editor.getJSON()).toEqual(before);
    expect(editor.commands.redo()).toBe(true); expect(editor.getJSON()).toEqual(after);
  });

  it('uses the body style for newly inserted and HTML-pasted paragraphs without rewriting loaded null or unknown IDs', () => {
    load();
    editor!.commands.insertContentAt(editor!.state.doc.content.size, '<p>붙인 한글</p>');
    expect(editor!.getJSON().content!.at(-1)?.attrs?.hwpxStyleId).toBe('0');
    editor!.commands.insertContentAt(editor!.state.doc.content.size, { type: 'paragraph', content: [{ type: 'text', text: '새 노드' }] });
    expect(editor!.getJSON().content!.at(-1)?.attrs?.hwpxStyleId).toBe('0');
    const content = editor!.getJSON(); content.content![0].attrs!.hwpxStyleId = null; content.content![1].attrs!.hwpxStyleId = '777';
    editor!.commands.setContent(content);
    expect(editor!.getJSON().content![0].attrs?.hwpxStyleId).toBeNull();
    expect(editor!.getJSON().content![1].attrs?.hwpxStyleId).toBe('777');
  });

  it.each(['PERCENT', 'FIXED'] as const)('replaces a previous spacing kind with the source style %s kind, preserves source XML and undoes once', type => {
    const files = unzipSync(source());
    if (type === 'FIXED') files['Contents/header.xml'] = strToU8(strFromU8(files['Contents/header.xml']).replace(/<hh:paraPr id="99"[\s\S]*?<\/hh:paraPr>/, paragraph => paragraph.replace('type="PERCENT" value="210"', 'type="FIXED" value="2011"')));
    const document = openHwpx(zipSync(files));
    editor = new Editor({ extensions:createEditorExtensions(),content:document.content });
    editor.commands.setTextSelection(2);
    editor.commands.updateAttributes('paragraph',{ lineSpacingType:type === 'FIXED' ? 'PERCENT' : 'FIXED',lineSpacing:33 });
    const before = editor.getJSON();
    applySourceStyle(editor,'99');
    const after = editor.getJSON();
    expect(after.content![0].attrs).toMatchObject({ lineSpacingType:type,lineSpacing:type === 'FIXED' ? 20.11 : 210 });
    expect(after.content![1]).toEqual(before.content![1]);
    const saved = saveHwpx(document,after);
    expect(Array.from(unzipSync(saved)['Contents/header.xml'])).toEqual(Array.from(files['Contents/header.xml']));
    expect(openHwpx(saved).content.content![0].attrs).toMatchObject({ lineSpacingType:type,lineSpacing:type === 'FIXED' ? 20.11 : 210 });
    expect(editor.commands.undo()).toBe(true); expect(editor.getJSON()).toEqual(before);
    expect(editor.commands.redo()).toBe(true); expect(editor.getJSON()).toEqual(after);
  });

  it('reads actual source style shapes while retaining the public style list and exact no-op bytes', () => {
    const document = load();
    expect(document.styles.find(style => style.id === '99')).toEqual({ id: '99', name: '공동 제목' });
    const style = document.content.attrs!.hwpxStyles.find((style: { id: string }) => style.id === '99');
    expect(style.paragraph).toMatchObject({ textAlign: 'right', lineSpacing: 210, marginLeft: 12 });
    expect(style.marks).toContainEqual({ type: 'bold' });
    expect(style.marks.find((mark: { type: string }) => mark.type === 'textStyle').attrs).toMatchObject({ fontSize: '17pt', color: '#004488' });
    expect(style.marks.find((mark: { type: string }) => mark.type === 'hwpxChar').attrs.ref).toMatch(/:99$/);
    expect(saveHwpx(document, editor!.getJSON())).toEqual(document.source);
  });

  it('applies a style to the caret paragraph, saves source references and restores everything with one undo', () => {
    const document = load();
    editor!.commands.setTextSelection(4);
    const before = editor!.getJSON(), selection = editor!.state.selection.toJSON();
    expect(applySourceStyle(editor!, '99')).toBe(true);
    expect(editor!.state.selection.toJSON()).toEqual(selection);
    const content = editor!.getJSON(), first = content.content![0];
    expect(first.attrs).toMatchObject({ hwpxStyleId: '99', textAlign: 'right', lineSpacing: 210, marginLeft: 12 });
    expect(all(first).filter(node => node.type === 'text').every(node => node.marks?.some(mark => mark.type === 'bold') && textStyle(node)?.fontSize === '17pt')).toBe(true);
    expect(content.content![1]).toEqual(before.content![1]);
    const saved = saveHwpx(document, content), [p] = paragraphs(saved);
    expect(p.getAttribute('styleIDRef')).toBe('99');
    expect(p.getAttribute('paraPrIDRef')).toBe('99');
    expect(Array.from(p.getElementsByTagNameNS('http://www.hancom.co.kr/hwpml/2011/paragraph', 'run')).some(run => run.getAttribute('charPrIDRef') === '99')).toBe(true);
    expect(unzipSync(saved)['Contents/header.xml']).toEqual(unzipSync(document.source)['Contents/header.xml']);
    expect(openHwpx(saved).content.content![0].attrs).toMatchObject({ hwpxStyleId: '99', textAlign: 'right', lineSpacing: 210, marginLeft: 12 });
    expect(editor!.commands.undo()).toBe(true);
    expect(editor!.getJSON()).toEqual(before);
    expect(editor!.state.selection.toJSON()).toEqual(selection);
    expect(saveHwpx(document, editor!.getJSON())).toEqual(document.source);
    expect(editor!.commands.redo()).toBe(true);
    expect(editor!.getJSON()).toEqual(content);
  });

  it('applies across whole selected paragraphs, replaces direct marks and keeps the selection', () => {
    load();
    editor!.commands.selectAll(); editor!.commands.setItalic(); editor!.commands.setHighlight({ color: '#FFFF00' });
    editor!.commands.setTextSelection({ from: 3, to: editor!.state.doc.content.size - 2 });
    const selection = editor!.state.selection.toJSON();
    applySourceStyle(editor!, '99');
    expect(editor!.state.selection.toJSON()).toEqual(selection);
    for (const paragraph of editor!.getJSON().content!) {
      expect(paragraph.attrs?.hwpxStyleId).toBe('99');
      for (const text of all(paragraph).filter(node => node.type === 'text')) {
        expect(text.marks?.some(mark => mark.type === 'bold')).toBe(true);
        expect(text.marks?.some(mark => ['italic', 'highlight'].includes(mark.type))).toBe(false);
      }
    }
  });

  it('persists a style id change even when its visible format equals the original style', () => {
    const document = load();
    editor!.commands.setTextSelection(2);
    applySourceStyle(editor!, '100');
    const saved = saveHwpx(document, editor!.getJSON());
    expect(paragraphs(saved)[0].getAttribute('styleIDRef')).toBe('100');
    expect(openHwpx(saved).content.content![0].attrs?.hwpxStyleId).toBe('100');
  });

  it('does not create an undo step or alter data when reapplying an already applied style', () => {
    load(); editor!.commands.setTextSelection(2); applySourceStyle(editor!, '99');
    const before = editor!.getJSON();
    let transactions = 0;
    editor!.on('transaction', () => transactions++);
    expect(applySourceStyle(editor!, '99')).toBe(false);
    expect(transactions).toBe(0);
    expect(editor!.getJSON()).toEqual(before);
    editor!.commands.undo();
    expect(editor!.getJSON().content![0].attrs?.hwpxStyleId).toBe('0');
  });

  it('rejects unknown styles both at selection and save without changing the editor', () => {
    const document = load(), before = editor!.getJSON();
    expect(() => applySourceStyle(editor!, 'missing')).toThrow(/스타일/);
    expect(editor!.getJSON()).toEqual(before);
    const forged = JSON.parse(JSON.stringify(before)) as JSONContent;
    forged.content![0].attrs!.hwpxStyleId = 'missing';
    expect(() => saveHwpx(document, forged)).toThrow(/스타일/);
  });

  it('keeps exact original bytes and emits no transactions for an already matching source style', () => {
    const document = load(); editor!.commands.setTextSelection(2);
    let transactions = 0;
    editor!.on('transaction', () => transactions++);
    expect(applySourceStyle(editor!, '0')).toBe(false);
    expect(transactions).toBe(0);
    expect(saveHwpx(document, editor!.getJSON())).toEqual(document.source);
  });

  it('reapplying the same style replaces a direct paragraph shape including its hidden source properties', () => {
    const files = unzipSync(source());
    const header = strFromU8(files['Contents/header.xml']);
    const direct = header.match(/<hh:paraPr id="99"[\s\S]*?<\/hh:paraPr>/)![0]
      .replace('id="99"', 'id="88"').replace('horizontal="RIGHT"', 'horizontal="LEFT"')
      .replace('keepWithNext="1"', 'keepWithNext="0"');
    files['Contents/header.xml'] = strToU8(header.replace('</hh:paraProperties>', direct + '</hh:paraProperties>').replace('<hh:paraProperties itemCnt="2"', '<hh:paraProperties itemCnt="3"'));
    files['Contents/section0.xml'] = strToU8(strFromU8(files['Contents/section0.xml']).replace('paraPrIDRef="0" styleIDRef="0"', 'paraPrIDRef="88" styleIDRef="99"'));
    const document = openHwpx(zipSync(files));
    editor = new Editor({ extensions: createEditorExtensions(), content: document.content });
    editor.commands.setTextSelection(2);
    expect(editor.getJSON().content![0].attrs).toMatchObject({ hwpxStyleId: '99', textAlign: 'left' });
    applySourceStyle(editor, '99');
    const saved = saveHwpx(document, editor.getJSON());
    expect(paragraphs(saved)[0].getAttribute('paraPrIDRef')).toBe('99');
    expect(Array.from(unzipSync(saved)['Contents/header.xml'])).toEqual(Array.from(files['Contents/header.xml']));
    expect(openHwpx(saved).content.content![0].attrs).toMatchObject({ hwpxStyleId: '99', textAlign: 'right' });
  });

  it('keeps an empty styled paragraph and applies its character shape to later Korean typing', () => {
    const files = unzipSync(source());
    files['Contents/section0.xml'] = strToU8(strFromU8(files['Contents/section0.xml']).replace('첫 문단 한글😀', ''));
    const document = openHwpx(zipSync(files));
    editor = new Editor({ extensions: createEditorExtensions(), content: document.content });
    editor.commands.setTextSelection(1); applySourceStyle(editor, '99');
    const empty = paragraphs(saveHwpx(document, editor.getJSON()))[0];
    expect(empty.getAttribute('paraPrIDRef')).toBe('99');
    expect(empty.getElementsByTagNameNS('http://www.hancom.co.kr/hwpml/2011/paragraph', 'run')[1]?.getAttribute('charPrIDRef')
      ?? empty.getElementsByTagNameNS('http://www.hancom.co.kr/hwpml/2011/paragraph', 'run')[0].getAttribute('charPrIDRef')).toBe('99');
    editor.commands.insertContent('한국어 입력');
    const typed = all(editor.getJSON().content![0]).find(node => node.type === 'text')!;
    expect(typed.text).toBe('한국어 입력');
    expect(textStyle(typed)?.fontSize).toBe('17pt');
    expect(typed.marks?.some(mark => mark.type === 'bold')).toBe(true);
  });

  it('does not style a following paragraph when the selection ends at its text start', () => {
    load();
    const before = editor!.getJSON(), boundary = editor!.state.doc.child(0).nodeSize + 1;
    editor!.commands.setTextSelection({ from: 2, to: boundary });
    applySourceStyle(editor!, '99');
    expect(editor!.getJSON().content![0].attrs?.hwpxStyleId).toBe('99');
    expect(editor!.getJSON().content![1]).toEqual(before.content![1]);
  });

  it('preserves an unknown original style on ordinary text edits while refusing to newly apply it', () => {
    const files = unzipSync(source());
    files['Contents/section0.xml'] = strToU8(strFromU8(files['Contents/section0.xml']).replace('styleIDRef="0"', 'styleIDRef="777"'));
    const document = openHwpx(zipSync(files));
    editor = new Editor({ extensions: createEditorExtensions(), content: document.content });
    expect(saveHwpx(document, editor.getJSON())).toEqual(document.source);
    editor.commands.setTextSelection(2); editor.commands.insertContent('수정');
    expect(paragraphs(saveHwpx(document, editor.getJSON()))[0].getAttribute('styleIDRef')).toBe('777');
    expect(() => applySourceStyle(editor!, '777')).toThrow(/스타일/);
  });
});
