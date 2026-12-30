import { readFileSync } from 'node:fs';
import { Editor } from '@tiptap/core';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { openHwpx, saveHwpx } from '../src/core/hwpx';
import { createEditorExtensions } from '../src/editor/extensions';
import { applyParagraphStyle } from '../src/editor/format';

let editor: Editor | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; });
function fixture(type: string, value: number, unit = 'HWPUNIT') {
  const entries = unzipSync(new Uint8Array(readFileSync('samples/01-korean.hwpx')));
  entries['Contents/header.xml'] = strToU8(strFromU8(entries['Contents/header.xml']).replace(/<hh:lineSpacing\b[^>]*\/>/g, `<hh:lineSpacing type="${type}" value="${value}" unit="${unit}" sourceFlag="preserve"/>`));
  entries['Custom/spacing.bin'] = new Uint8Array([0, 255, 20, 19]);
  return zipSync(entries);
}
const firstAttrs = (bytes: Uint8Array) => openHwpx(bytes).content.content![0].attrs;

describe('line-spacing HWPX semantics and preservation', () => {
  it.each([['PERCENT',0,0], ['PERCENT',500,500], ['FIXED',2011,20.11], ['AT_LEAST',1850,18.5], ['BETWEEN_LINES',275,2.75]] as const)('reads %s %s in the real editor and keeps untouched bytes', (type,value,expected) => {
    const source = fixture(type,value);
    const doc = openHwpx(source);
    expect(doc.content.content![0].attrs).toMatchObject({ lineSpacingType:type, lineSpacing:expected });
    editor = new Editor({ extensions:createEditorExtensions(), content:doc.content });
    expect(editor.getJSON().content![0].attrs).toMatchObject({ lineSpacingType:type, lineSpacing:expected });
    expect(saveHwpx(doc,editor.getJSON())).toEqual(source);
  });

  it.each(['FIXED','AT_LEAST','BETWEEN_LINES'] as const)('writes %s points as HWPUNIT and preserves old shapes, hidden attributes and other ZIP entries', type => {
    const source = fixture('PERCENT',160);
    const doc = openHwpx(source);
    const content = structuredClone(doc.content);
    Object.assign(content.content![0].attrs!, { lineSpacingType:type, lineSpacing:20.11 });
    const saved = saveHwpx(doc,content), original = unzipSync(source), entries = unzipSync(saved);
    expect(firstAttrs(saved)).toMatchObject({ lineSpacingType:type, lineSpacing:20.11 });
    const header = strFromU8(entries['Contents/header.xml']);
    expect(header).toContain(`type="${type}" value="2011" unit="HWPUNIT" sourceFlag="preserve"`);
    expect(header).toContain('<hh:lineSpacing type="PERCENT" value="160" unit="HWPUNIT" sourceFlag="preserve"/>');
    for (const [name,bytes] of Object.entries(original)) if (!['Contents/header.xml','Contents/section0.xml'].includes(name)) expect(entries[name],name).toEqual(bytes);
    expect(openHwpx(saved).content.content!.slice(1)).toEqual(doc.content.content!.slice(1));
  });

  it('changes only the spacing kind when the number is equal and detects the semantic edit', () => {
    const source = fixture('FIXED',2000), doc = openHwpx(source), content = structuredClone(doc.content);
    Object.assign(content.content![0].attrs!, { lineSpacingType:'AT_LEAST', lineSpacing:20 });
    expect(firstAttrs(saveHwpx(doc,content))).toMatchObject({ lineSpacingType:'AT_LEAST', lineSpacing:20 });
  });

  it('persists an explicit kind-only JSON edit with the documented 160 default when the original has no spacing value', () => {
    const files = unzipSync(fixture('PERCENT',160));
    files['Contents/header.xml'] = strToU8(strFromU8(files['Contents/header.xml']).replace(/<hh:lineSpacing\b[^>]*\/>/g,''));
    const doc = openHwpx(zipSync(files)), content = structuredClone(doc.content);
    content.content![0].attrs!.lineSpacingType = 'FIXED';
    expect(firstAttrs(saveHwpx(doc,content))).toMatchObject({lineSpacingType:'FIXED',lineSpacing:160});
  });

  it('fills only absent numbers when applying a kind to mixed selected paragraphs, preserving existing values and one undo', () => {
    editor = new Editor({extensions:createEditorExtensions(),content:{type:'doc',content:[
      {type:'paragraph',content:[{type:'text',text:'기본값'}]},
      {type:'paragraph',attrs:{lineSpacingType:'FIXED',lineSpacing:20.11},content:[{type:'text',text:'기존값'}]},
    ]}});
    editor.commands.selectAll(); const before=editor.getJSON();
    applyParagraphStyle(editor,{lineSpacingType:'AT_LEAST'});
    const after=editor.getJSON();
    expect(after.content![0].attrs).toMatchObject({lineSpacingType:'AT_LEAST',lineSpacing:160});
    expect(after.content![1].attrs).toMatchObject({lineSpacingType:'AT_LEAST',lineSpacing:20.11});
    expect(editor.commands.undo()).toBe(true); expect(editor.getJSON()).toEqual(before);
    expect(editor.commands.redo()).toBe(true); expect(editor.getJSON()).toEqual(after);
  });

  it.each(['bare','branched','no-margin'])('adds an explicitly requested spacing when a %s paragraph shape omits that optional element', shape => {
    const files = unzipSync(fixture('PERCENT',160));
    let header = strFromU8(files['Contents/header.xml']).replace(/<hh:lineSpacing\b[^>]*\/>/g,'');
    if (shape === 'branched') header = header.replace(/<hh:margin>[\s\S]*?<\/hh:margin>/g, margin => `<hp:switch xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar">${margin}</hp:case><hp:default>${margin}</hp:default></hp:switch>`);
    if (shape === 'no-margin') header = header.replace(/<hh:margin>[\s\S]*?<\/hh:margin>/g,'');
    files['Contents/header.xml'] = strToU8(header);
    const doc = openHwpx(zipSync(files)), content = structuredClone(doc.content);
    Object.assign(content.content![0].attrs!,{lineSpacingType:'FIXED',lineSpacing:20.11});
    expect(firstAttrs(saveHwpx(doc,content))).toMatchObject({lineSpacingType:'FIXED',lineSpacing:20.11});
  });

  it('writes both existing compatibility branches in the declared HWPUNIT scale while keeping unrelated branch content', () => {
    const files = unzipSync(fixture('FIXED',2000));
    files['Contents/header.xml'] = strToU8(strFromU8(files['Contents/header.xml']).replace(/<hh:lineSpacing\b[^>]*\/>/g,'<hp:switch xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar"><hh:lineSpacing type="FIXED" value="2000" unit="HWPUNIT" branch="current"/></hp:case><hp:default><hh:lineSpacing type="FIXED" value="2000" unit="HWPUNIT" branch="legacy"/></hp:default></hp:switch>'));
    const doc = openHwpx(zipSync(files)), content = structuredClone(doc.content);
    Object.assign(content.content![0].attrs!,{lineSpacingType:'BETWEEN_LINES',lineSpacing:2.75});
    const saved = saveHwpx(doc,content), header = strFromU8(unzipSync(saved)['Contents/header.xml']);
    expect(firstAttrs(saved)).toMatchObject({lineSpacingType:'BETWEEN_LINES',lineSpacing:2.75});
    expect(header).toContain('type="BETWEEN_LINES" value="275" unit="HWPUNIT" branch="current"');
    expect(header).toContain('type="BETWEEN_LINES" value="275" unit="HWPUNIT" branch="legacy"');
  });

  it.each([['PERCENT',501],['FIXED',1.001],['FUTURE',20]] as const)('rejects invalid direct JSON %s/%s at the file writer boundary', (type,value) => {
    const doc = openHwpx(fixture('PERCENT',160)), content = structuredClone(doc.content);
    Object.assign(content.content![0].attrs!,{lineSpacingType:type,lineSpacing:value});
    expect(() => saveHwpx(doc,content)).toThrow(/줄 간격/);
  });

  it.each([['PERCENT',0],['PERCENT',500],['FIXED',20.11],['AT_LEAST',0],['BETWEEN_LINES',2.75]] as const)('applies %s %s to one paragraph as one undo and redo', (type,value) => {
    editor = new Editor({ extensions:createEditorExtensions(), content:'<p>첫 문단</p><p>선택 밖</p>' });
    editor.commands.setTextSelection(2);
    const before = editor.getJSON();
    applyParagraphStyle(editor,{ lineSpacingType:type, lineSpacing:value });
    const after = editor.getJSON();
    expect(after.content![0].attrs).toMatchObject({ lineSpacingType:type, lineSpacing:value });
    expect(after.content![1]).toEqual(before.content![1]);
    expect(editor.commands.undo()).toBe(true); expect(editor.getJSON()).toEqual(before);
    expect(editor.commands.undo()).toBe(false);
    expect(editor.commands.redo()).toBe(true); expect(editor.getJSON()).toEqual(after);
  });

  it.each([['PERCENT',-1],['PERCENT',501],['PERCENT',1.5],['FIXED',-0.01],['FIXED',4096.01],['FIXED',1.001],['FIXED',NaN],['FIXED',Infinity]] as const)('rejects invalid %s %s before changing JSON/history', (type,value) => {
    editor = new Editor({ extensions:createEditorExtensions(), content:'<p>그대로</p>' });
    const before = editor.getJSON();
    expect(() => applyParagraphStyle(editor!,{ lineSpacingType:type, lineSpacing:value })).toThrow();
    expect(editor.getJSON()).toEqual(before); expect(editor.commands.undo()).toBe(false);
  });

  it.each([['FIXED','CHAR'],['FUTURE','HWPUNIT']])('keeps unsupported %s/%s untouched after an unrelated edit', (type,unit) => {
    const source = fixture(type,2000,unit), doc = openHwpx(source), content = structuredClone(doc.content);
    content.content![0].content!.find(n => n.type === 'text')!.text += ' 편집';
    expect(unzipSync(saveHwpx(doc,content))['Contents/header.xml']).toEqual(unzipSync(source)['Contents/header.xml']);
  });

  it.each([['PERCENT',0,'0'],['FIXED',20.11,'20.11pt'],['AT_LEAST',18.5,'max(1em, 18.5pt)'],['BETWEEN_LINES',2.75,'calc(1em + 2.75pt)']] as const)('retains %s kind/value through HTML clipboard and emits its CSS', (type,value,css) => {
    editor = new Editor({ extensions:createEditorExtensions(), content:{ type:'doc',content:[{ type:'paragraph',attrs:{ lineSpacingType:type,lineSpacing:value },content:[{ type:'text',text:'줄 간격' }] }] } });
    const html = editor.getHTML();
    expect(html).toContain(`data-line-spacing-type="${type}"`);
    // jsdom drops max() and normalizes calc(pt) to px. Actual CSS geometry is
    // exercised by the separate Chrome test, not inferred from this serializer.
    if (type === 'PERCENT' || type === 'FIXED') expect(html).toContain(`line-height: ${css}`);
    const copy = new Editor({ extensions:createEditorExtensions(), content:html });
    try { expect(copy.getJSON().content![0].attrs).toMatchObject({ lineSpacingType:type,lineSpacing:value }); }
    finally { copy.destroy(); }
  });
});
