import { readFileSync } from 'node:fs';
import { Editor, type JSONContent } from '@tiptap/core';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { openHwpx, saveHwpx } from '../src/core/hwpx';
import { createEditorExtensions } from '../src/editor/extensions';
import { applyCharacterStyle } from '../src/editor/format';

let editor: Editor | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; });
const fixture = (part: string, change: (xml: string) => string) => {
  const entries = unzipSync(new Uint8Array(readFileSync('samples/01-korean.hwpx')));
  entries[part] = strToU8(change(strFromU8(entries[part])));
  return zipSync(entries);
};
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const nodes = (node: JSONContent): JSONContent[] => [node, ...(node.content ?? []).flatMap(nodes)];
const textStyle = (node: JSONContent) => node.marks?.find(m => m.type === 'textStyle')?.attrs;
const sourceWithDefaultShade = () => fixture('Contents/header.xml', xml => xml.replace(/(<hh:charPr\b[^>]*\bid="0"[^>]*\bshadeColor=")[^"]*(")/, '$1#FFFF00$2'));

describe('0.2 independent core fidelity regressions', () => {
  it('opens NARROWLY with physical width and height matching observed Mac axes and keeps no-op bytes', () => {
    const source = fixture('Contents/section0.xml', xml => xml.replace('landscape="WIDELY"', 'landscape="NARROWLY"'));
    const document = openHwpx(source);
    expect(document.content.attrs?.pageSettings).toMatchObject({ width: 297, height: 210 });
    expect(saveHwpx(document, document.content)).toEqual(source);
  });

  it('writes physical dimensions back through NARROWLY axes without changing the original enum', () => {
    const source = fixture('Contents/section0.xml', xml => xml.replace('landscape="WIDELY"', 'landscape="NARROWLY"'));
    const document = openHwpx(source);
    const content = clone(document.content);
    content.attrs!.pageSettings = { ...content.attrs!.pageSettings, width: 320, height: 210 };
    const saved = saveHwpx(document, content);
    const entries = unzipSync(saved);
    const parsed = new DOMParser().parseFromString(strFromU8(entries['Contents/section0.xml']), 'application/xml');
    const page = parsed.getElementsByTagNameNS('http://www.hancom.co.kr/hwpml/2011/paragraph', 'pagePr')[0];
    expect(page.getAttribute('landscape')).toBe('NARROWLY');
    expect(Number(page.getAttribute('width'))).toBeCloseTo(210 * 7200 / 25.4, 0);
    expect(Number(page.getAttribute('height'))).toBeCloseTo(320 * 7200 / 25.4, 0);
    expect(openHwpx(saved).content.attrs?.pageSettings).toMatchObject({ width: 320, height: 210 });
    expect(entries['Contents/header.xml']).toEqual(unzipSync(source)['Contents/header.xml']);
  });

  it('exposes a nonempty shade on the default character shape so the actual editor displays it', () => {
    const document = openHwpx(sourceWithDefaultShade());
    const first = nodes(document.content).find(n => n.type === 'text')!;
    expect(textStyle(first)?.backgroundColor).toBe('#FFFF00');
  });

  it('clears default-shape shading through the real editor and persists no shade', () => {
    const document = openHwpx(sourceWithDefaultShade());
    editor = new Editor({ extensions: createEditorExtensions(), content: document.content });
    editor.commands.selectAll();
    applyCharacterStyle(editor, { backgroundColor: '' });
    // Force an ordinary text rewrite too: clearing must not silently fall back to the yellow default.
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.insertContent(' 수정');
    const saved = saveHwpx(document, editor.getJSON());
    const entries = unzipSync(saved);
    const parse = (path: string) => new DOMParser().parseFromString(strFromU8(entries[path]), 'application/xml');
    const section = parse('Contents/section0.xml');
    const header = parse('Contents/header.xml');
    const run = Array.from(section.getElementsByTagNameNS('http://www.hancom.co.kr/hwpml/2011/paragraph', 'run')).find(n => n.textContent?.includes('안녕하세요'))!;
    const shape = Array.from(header.getElementsByTagNameNS('http://www.hancom.co.kr/hwpml/2011/head', 'charPr')).find(n => n.getAttribute('id') === run.getAttribute('charPrIDRef'))!;
    expect(shape.getAttribute('shadeColor')?.toLowerCase()).toBe('none');
    expect(nodes(openHwpx(saved).content).filter(n => n.type === 'text').every(n => !textStyle(n)?.backgroundColor)).toBe(true);
  });
});
