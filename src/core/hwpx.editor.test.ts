// Contract test between the data module and the real editor schema: JSON that went through
// TipTap (schema defaults, normalisation, plugins) must still save byte-exact when untouched.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Editor, type JSONContent } from '@tiptap/core';
import { createEditorExtensions } from '../editor/extensions';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { openHwpx, saveHwpx } from './hwpx';

const files = readdirSync(resolve('samples')).filter(name => name.endsWith('.hwpx')).sort();
const sample = (name: string) => new Uint8Array(readFileSync(resolve('samples', name)));
const all = (node: JSONContent): JSONContent[] => [node, ...(node.content ?? []).flatMap(all)];
let editor: Editor | undefined;
afterEach(() => editor?.destroy());
const load = (content: JSONContent, images?: Record<string, string>) => (editor = new Editor({ extensions: createEditorExtensions(images ? { imageSource: key => images[key] } : undefined), content }));
const posOf = (text: string) => {
  let at = -1;
  editor!.state.doc.descendants((node, pos) => { if (at < 0 && node.isText && node.text!.includes(text)) at = pos + node.text!.indexOf(text); });
  return at;
};

describe('HWPX through the real editor schema', () => {
  it('table-wide source fill is visible behind transparent cells and preserved on edit', () => {
    const files = unzipSync(sample('03-table.hwpx'));
    files['Contents/header.xml'] = strToU8(strFromU8(files['Contents/header.xml']).replace('</hh:borderFills>', '<hh:borderFill id="55"><hc:fillBrush><hc:winBrush faceColor="#FAFAC0"/></hc:fillBrush></hh:borderFill></hh:borderFills>'));
    files['Contents/section0.xml'] = strToU8(strFromU8(files['Contents/section0.xml']).replace(/(<hp:tbl\b[^>]*borderFillIDRef=")[^"]*/, '$155'));
    const bytes = zipSync(files), doc = openHwpx(bytes); load(doc.content);
    expect(editor!.view.dom.querySelector('table')?.style.backgroundColor).toBe('rgb(250, 250, 192)');
    expect(saveHwpx(doc, editor!.getJSON())).toEqual(bytes);
  });
  it.each([['HY신명조', 'HCRBatang', ''], ['휴먼명조', 'HCRBatang', ''], ['견고딕', 'HCRDotum', '700'], ['HY강B', 'HCRDotum', '700'], ['맑은 고딕', 'HCRDotum', '']])('source font %s uses the matching bundled face without changing the font name', (font, fallback, weight) => {
    load({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '원본 글꼴', marks: [{ type: 'textStyle', attrs: { fontFamily: font } }] }] }] });
    const span = editor!.view.dom.querySelector('span')!;
    expect(span.style.fontFamily).toContain(fallback);
    expect(span.style.fontWeight).toBe(weight);
    expect(editor!.getJSON().content![0].content![0].marks![0].attrs!.fontFamily).toBe(font);
    editor!.commands.setContent(editor!.getHTML());
    expect(editor!.getJSON().content![0].content![0].marks![0].attrs!.fontFamily).toBe(font);
  });
  it('embedded pictures render at source size, keep binary data out of editor JSON and preserve objects on edit', () => {
    const files = unzipSync(sample('01-korean.hwpx'));
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='), char => char.charCodeAt(0));
    files['BinData/button.png'] = png;
    files['Contents/content.hpf'] = strToU8('<opf:package xmlns:opf="http://www.idpf.org/2007/opf"><opf:manifest><opf:item id="button" href="BinData/button.png" media-type="image/png"/></opf:manifest></opf:package>');
    const pic = '<hp:pic id="77"><hp:sz width="9000" height="2250"/><hc:img binaryItemIDRef="button"/><hp:pos treatAsChar="1"/></hp:pic>';
    files['Contents/section0.xml'] = strToU8(strFromU8(files['Contents/section0.xml']).replace('</hp:run>', pic + '</hp:run>'));
    const bytes = zipSync(files), doc = openHwpx(bytes);
    load(doc.content, doc.images);
    const image = editor!.view.dom.querySelector('img');
    expect(image?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==');
    expect([image?.getAttribute('width'), image?.getAttribute('height')]).toEqual(['120', '30']);
    expect(JSON.stringify(editor!.getJSON())).not.toContain('base64');
    editor!.commands.setContent(editor!.getHTML(), { parseOptions: { preserveWhitespace: true } });
    expect(editor!.view.dom.querySelector('img')).not.toBeNull();
    expect(saveHwpx(doc, editor!.getJSON())).toEqual(bytes);
    editor!.commands.setTextSelection(2);
    editor!.commands.insertContent('그림 보존');
    const saved = unzipSync(saveHwpx(doc, editor!.getJSON()));
    expect(saved['BinData/button.png']).toEqual(png);
    expect(strFromU8(saved['Contents/section0.xml'])).toContain(pic);
  });
  it('source solid cell fills display white numbers and survive text edits with the original fill XML', () => {
    const files = unzipSync(sample('03-table.hwpx'));
    const header = strFromU8(files['Contents/header.xml']);
    files['Contents/header.xml'] = strToU8(header.replace(/(<hh:borderFill\b[^>]*>)/g, '$1<hc:fillBrush><hc:winBrush faceColor="#404040" hatchColor="#000000" hatchStyle="NONE" alpha="0"/></hc:fillBrush>'));
    const bytes = zipSync(files), doc = openHwpx(bytes);
    load(doc.content);
    const cells = Array.from(editor!.view.dom.querySelectorAll('td,th')) as HTMLElement[];
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.every(cell => cell.style.backgroundColor === 'rgb(64, 64, 64)')).toBe(true);
    expect(saveHwpx(doc, editor!.getJSON())).toEqual(bytes);
    editor!.commands.setTextSelection(4);
    editor!.commands.insertContent('색 유지');
    const saved = saveHwpx(doc, editor!.getJSON());
    expect(strFromU8(unzipSync(saved)['Contents/header.xml'])).toBe(strFromU8(files['Contents/header.xml']));
    const reopened = openHwpx(saved);
    expect(all(reopened.content).filter(node => node.type === 'tableCell' || node.type === 'tableHeader').every(node => node.attrs?.hwpxCellLayout?.backgroundColor === '#404040')).toBe(true);
  });
  it.each(['https://example.com/image.png', '../BinData/button.png', 'BinData/unknown.svg'])('unsupported picture source %s remains a preserved placeholder', href => {
    const files = unzipSync(sample('01-korean.hwpx'));
    files['BinData/unknown.svg'] = strToU8('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
    files['Contents/content.hpf'] = strToU8(`<opf:package xmlns:opf="http://www.idpf.org/2007/opf"><opf:manifest><opf:item id="button" href="${href}"/></opf:manifest></opf:package>`);
    const pic = '<hp:pic><hc:img binaryItemIDRef="button"/></hp:pic>';
    files['Contents/section0.xml'] = strToU8(strFromU8(files['Contents/section0.xml']).replace('</hp:run>', pic + '</hp:run>'));
    const bytes = zipSync(files), doc = openHwpx(bytes);
    load(doc.content, doc.images);
    expect(editor!.view.dom.querySelector('img')).toBeNull();
    expect(editor!.view.dom.querySelector('.opaque-object')?.textContent).toBe('그림');
    expect(saveHwpx(doc, editor!.getJSON())).toEqual(bytes);
  });
  it.each(files)('unchanged editor JSON saves the original bytes: %s', name => {
    const bytes = sample(name);
    const doc = openHwpx(bytes);
    expect(saveHwpx(doc, load(doc.content).getJSON())).toEqual(bytes);
  });

  it('bold applied with an editor command survives save and reopen', () => {
    const doc = openHwpx(sample('01-korean.hwpx'));
    load(doc.content);
    const from = posOf('HANCRAFT');
    editor!.chain().setTextSelection({ from, to: from + 'HANCRAFT'.length }).toggleBold().run();
    const reopened = openHwpx(saveHwpx(doc, editor!.getJSON()));
    expect(all(reopened.content).find(n => n.text === 'HANCRAFT')?.marks?.filter(m => m.type !== 'hwpxChar')).toEqual([{ type: 'bold' }]);
  });

  it('Enter splits a paragraph into two saved paragraphs, keeping the section definition once', () => {
    const doc = openHwpx(sample('01-korean.hwpx'));
    load(doc.content);
    editor!.chain().setTextSelection(posOf(' HANCRAFT')).splitBlock().run();
    const saved = saveHwpx(doc, editor!.getJSON());
    expect(openHwpx(saved).content.content?.map(p => all(p).map(n => n.text ?? '').join(''))).toEqual(['안녕하세요.', ' HANCRAFT 한글 문서 시험입니다.']);
  });

  it('an object chip keeps its reference through the HTML (clipboard / drag) path', () => {
    const bytes = sample('06-inline-controls.hwpx');
    const doc = openHwpx(bytes);
    load(doc.content);
    // ProseMirror parses its own copied slices with preserveWhitespace (tabs survive).
    editor!.commands.setContent(editor!.getHTML(), { parseOptions: { preserveWhitespace: true } });
    const chip = all(editor!.getJSON()).find(n => n.type === 'hwpxObject');
    expect(chip?.attrs).toMatchObject({ label: '책갈피', hwpxRef: all(doc.content).find(n => n.type === 'hwpxObject')?.attrs?.hwpxRef });
    expect(saveHwpx(doc, editor!.getJSON())).toEqual(bytes);
  });

  it('text typed after tightly spaced text inherits that original character shape', () => {
    const files = unzipSync(sample('01-korean.hwpx'));
    const header = strFromU8(files['Contents/header.xml']);
    const tight = header.match(/<hh:charPr id="0"[\s\S]*?<\/hh:charPr>/)![0].replace('id="0"', 'id="4"').replace(/<hh:spacing [^>]*\/>/, '<hh:spacing hangul="-5" latin="-5" hanja="-5" japanese="-5" other="-5" symbol="-5" user="-5"/>');
    files['Contents/header.xml'] = strToU8(header.replace('itemCnt="4">', 'itemCnt="5">').replace('</hh:charProperties>', tight + '</hh:charProperties>'));
    files['Contents/section0.xml'] = strToU8(strFromU8(files['Contents/section0.xml']).replace('<hp:t>안녕하세요. HANCRAFT 한글 문서 시험입니다.</hp:t></hp:run>', '<hp:t>보통 </hp:t></hp:run><hp:run charPrIDRef="4"><hp:t>좁은 자간</hp:t></hp:run>'));
    const doc = openHwpx(zipSync(files));
    load(doc.content);
    editor!.chain().setTextSelection(posOf('좁은 자간') + '좁은 자간'.length).insertContent(' 이어 씀').run();
    expect(strFromU8(unzipSync(saveHwpx(doc, editor!.getJSON()))['Contents/section0.xml'])).toContain('<hp:run charPrIDRef="4"><hp:t>좁은 자간 이어 씀</hp:t></hp:run>');
  });

  it('0.2: highlight, paragraph shape and page setup made with editor commands save, reopen and undo', () => {
    const bytes = sample('01-korean.hwpx');
    const doc = openHwpx(bytes);
    load(doc.content);
    const from = posOf('HANCRAFT');
    editor!.chain().setTextSelection({ from, to: from + 'HANCRAFT'.length }).setHighlight({ color: '#FFFF00' }).run();
    editor!.chain().updateAttributes('paragraph', { lineSpacing: 200, marginLeft: 20, textIndent: -10 }).run();
    editor!.chain().setPageSettings({ marginLeft: 30 }).run();
    const saved = saveHwpx(doc, editor!.getJSON());
    const section = strFromU8(unzipSync(saved)['Contents/section0.xml']);
    expect(section).toContain('<hp:markpenBegin color="#FFFF00"/>HANCRAFT<hp:markpenEnd/>');
    expect(section).toContain('left="8504"');
    const reopened = openHwpx(saved);
    expect(reopened.content.content![0].attrs).toMatchObject({ lineSpacing: 200, marginLeft: 20, textIndent: -10 });
    expect(reopened.content.attrs?.pageSettings).toMatchObject({ marginLeft: 30 });
    expect(all(reopened.content).find(n => n.text === 'HANCRAFT')?.marks?.find(m => m.type === 'highlight')?.attrs).toEqual({ color: '#FFFF00' });
    editor!.commands.undo(); editor!.commands.undo(); editor!.commands.undo();
    expect(saveHwpx(doc, editor!.getJSON())).toEqual(bytes);
  });

  it('0.2: paragraph shape and highlight survive the HTML (clipboard) path and show in the DOM', () => {
    const doc = openHwpx(sample('01-korean.hwpx'));
    load(doc.content);
    editor!.chain().selectAll().setHighlight({ color: '#00FF00' }).updateAttributes('paragraph', { lineSpacing: 180, spaceBefore: 6 }).run();
    const html = editor!.getHTML();
    expect(html).toContain('line-height: 1.8');
    expect(html).toContain('data-space-before="6"');
    editor!.commands.setContent(html, { parseOptions: { preserveWhitespace: true } });
    const paragraph = editor!.getJSON().content![0];
    expect(paragraph.attrs).toMatchObject({ lineSpacing: 180, spaceBefore: 6 });
    expect(paragraph.content![0].marks?.find(m => m.type === 'highlight')?.attrs).toEqual({ color: '#00FF00' });
  });

  it('0.2: paragraphs render like the word processor — a hanging indent keeps line 1 at the margin, later lines move in', () => {
    const style = (attrs: Record<string, number>) => {
      load({ type: 'doc', content: [{ type: 'paragraph', attrs, content: [{ type: 'text', text: '가' }] }] });
      return (editor!.view.dom.querySelector('p') as HTMLElement).style;
    };
    const hanging = style({ marginLeft: 20, textIndent: -10 }); // observed: first line 20pt, following lines 30pt
    expect([hanging.marginLeft, hanging.textIndent]).toEqual(['30pt', '-10pt']);
    editor!.destroy();
    const flat = style({ marginLeft: 20, textIndent: 0 }); // observed: 20 / 20
    expect([flat.marginLeft, flat.textIndent]).toEqual(['20pt', '0pt']);
    editor!.destroy();
    const indent = style({ marginLeft: 20, textIndent: 10 }); // observed: first line 30pt, following lines 20pt
    expect([indent.marginLeft, indent.textIndent]).toEqual(['20pt', '10pt']);
    expect(editor!.getHTML()).toContain('data-margin-left="20"');
  });

  it('0.2: a hanging indent survives the internal clipboard; pasted CSS without exact values keeps its visible position', () => {
    load({ type: 'doc', content: [{ type: 'paragraph', attrs: { marginLeft: 20, textIndent: -10 }, content: [{ type: 'text', text: '가' }] }] });
    editor!.commands.setContent(editor!.getHTML(), { parseOptions: { preserveWhitespace: true } });
    expect(editor!.getJSON().content![0].attrs).toMatchObject({ marginLeft: 20, textIndent: -10 });
    // Another program: CSS line 1 at 30-10 = 20pt, later lines at 30pt. Same picture here means marginLeft 20, indent -10.
    editor!.commands.setContent('<p style="margin-left: 30pt; text-indent: -10pt">나</p>');
    expect(editor!.getJSON().content![0].attrs).toMatchObject({ marginLeft: 20, textIndent: -10 });
    const p = editor!.view.dom.querySelector('p') as HTMLElement;
    expect([p.style.marginLeft, p.style.textIndent]).toEqual(['30pt', '-10pt']);
  });

  it('a table inserted with the editor command reopens as a table', () => {
    const doc = openHwpx(sample('01-korean.hwpx'));
    load(doc.content);
    editor!.chain().setTextSelection(posOf('입니다.') + 4).insertTable({ rows: 2, cols: 2, withHeaderRow: true }).insertContent('머리').run();
    const table = all(openHwpx(saveHwpx(doc, editor!.getJSON())).content).find(n => n.type === 'table');
    expect(table?.content?.map(r => r.content?.map(c => c.type))).toEqual([['tableHeader', 'tableHeader'], ['tableCell', 'tableCell']]);
    expect(all(table!).some(n => n.text === '머리')).toBe(true);
  });
});
