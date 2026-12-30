// @vitest-environment node
// Preservation-detail tests for the HWPX data module. Broad SPEC acceptance lives in tests/acceptance.test.ts.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import type { JSONContent } from '@tiptap/core';
import { createDocument, HwpxError, openHwpx, saveHwpx } from './hwpx';
import { parseXml, unboundPrefix } from './xml';

const sample = (name: string) => new Uint8Array(readFileSync(resolve('samples', name)));
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const all = (node: JSONContent): JSONContent[] => [node, ...(node.content ?? []).flatMap(all)];
const textOf = (node: JSONContent): string => all(node).map(n => n.type === 'text' ? n.text : n.type === 'hardBreak' ? '\n' : '').join('');
const findText = (doc: JSONContent, value: string) => all(doc).find(n => n.type === 'text' && n.text === value)!;
const entry = (bytes: Uint8Array, path: string) => strFromU8(unzipSync(bytes)[path]);
const plain = (value: string, hwpxId?: string): JSONContent => ({ type: 'paragraph', ...(hwpxId ? { attrs: { hwpxId } } : {}), content: value ? [{ type: 'text', text: value }] : [] });
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;
const paragraphsOf = (section: string) => section.match(/<hp:p [\s\S]*?<\/hp:p>/g) ?? [];

/** Build a package from sample 01 with a replaced section body (keeps its real secPr/colPr). */
function withSection(body: (sec: string) => string, header?: (xml: string) => string) {
  const files = unzipSync(sample('01-korean.hwpx'));
  if (header) files['Contents/header.xml'] = strToU8(header(strFromU8(files['Contents/header.xml'])));
  const section = strFromU8(files['Contents/section0.xml']);
  const open = section.match(/^[\s\S]*?<hs:sec[^>]*>/)![0];
  const sec = section.match(/<hp:secPr[\s\S]*?<\/hp:secPr><hp:ctrl>[\s\S]*?<\/hp:ctrl>/)![0];
  files['Contents/section0.xml'] = strToU8(open + body(sec) + '</hs:sec>');
  const zippable: Zippable = {};
  for (const [path, data] of Object.entries(files)) zippable[path] = [data, { level: path === 'mimetype' ? 0 : 6 }];
  return zipSync(zippable);
}
const P = (id: number, inner: string) => `<hp:p id="${id}" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${inner}</hp:p>`;
const LINESEG = '<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>';
/** Adds charPr 4: same visible look as charPr 0 but tighter letter spacing (an attribute the editor does not show). */
const TIGHT = (xml: string) => xml.replace('<hh:charProperties itemCnt="4">', '<hh:charProperties itemCnt="5">')
  .replace('</hh:charProperties>', xml.match(/<hh:charPr id="0"[\s\S]*?<\/hh:charPr>/)![0].replace('id="0"', 'id="4"').replace(/<hh:spacing [^>]*\/>/, '<hh:spacing hangul="-5" latin="-5" hanja="-5" japanese="-5" other="-5" symbol="-5" user="-5"/>') + '</hh:charProperties>');
const visible = (marks: JSONContent['marks']) => (marks ?? []).filter(m => m.type !== 'hwpxChar');
const saveError = (fn: () => unknown) => { try { fn(); } catch (error) { expect(error).toBeInstanceOf(HwpxError); return error as HwpxError; } throw new Error('expected HwpxError'); };
const PIC = '<hp:pic id="77" zOrder="1"><hp:sz width="100" height="100"/><hc:img binaryItemIDRef="image1"/></hp:pic>';

/** Mimic editor.getJSON(): every node carries schema-default attrs, marks carry null attrs. */
function editorNoise(node: JSONContent): JSONContent {
  const out: JSONContent = { ...node };
  if (node.type === 'paragraph') out.attrs = { textAlign: null, hwpxId: null, ...node.attrs };
  if (node.type === 'table') out.attrs = { hwpxId: null, ...node.attrs };
  if (node.type === 'tableCell' || node.type === 'tableHeader') out.attrs = { colspan: 1, rowspan: 1, colwidth: null, ...node.attrs };
  if (node.marks) out.marks = node.marks.map(m => m.type === 'textStyle' ? { ...m, attrs: { fontFamily: null, fontSize: null, color: null, backgroundColor: null, lineHeight: null, ...m.attrs } } : m);
  if (node.content) out.content = node.content.map(editorNoise);
  return out;
}

describe('openHwpx model', () => {
  it('gives every paragraph and table a unique path hwpxId, including cell paragraphs', () => {
    const doc = openHwpx(sample('03-table.hwpx'), '03-table.hwpx');
    expect(doc.name).toBe('03-table.hwpx');
    const ids = all(doc.content).map(n => n.attrs?.hwpxId).filter(Boolean);
    expect(new Set(ids).size).toBe(ids.length);
    expect(doc.content.content?.map(n => n.type)).toEqual(['paragraph', 'table']);
    expect(doc.content.content?.[0].attrs?.hwpxId).toMatch(/:s0\.p0$/);
  });

  it('keeps sections apart in ids even when <hp:p id> repeats across sections', () => {
    const ids = openHwpx(sample('08-two-sections.hwpx')).content.content?.map(n => n.attrs?.hwpxId);
    expect(ids?.[0]).toMatch(/:s0\./);
    expect(ids?.at(-1)).toMatch(/:s1\./);
  });

  it('maps tab and lineBreak inside hp:t, and other inline controls to labelled hwpxObject chips', () => {
    const doc = openHwpx(sample('06-inline-controls.hwpx'));
    const [first, second, third] = doc.content.content!;
    expect(first.content?.map(n => n.type)).toEqual(['text', 'hwpxObject']);
    expect(first.content?.[1].attrs).toMatchObject({ label: '책갈피' });
    expect(second.content?.map(n => n.type)).toEqual(['text', 'hardBreak', 'text']);
    expect(second.content?.[0].text).toBe('탭 앞\t탭 뒤');
    expect(third.content ?? []).toEqual([]);
  });

  it('warns in Korean about objects that are preserved but not editable', () => {
    const bytes = withSection(sec => P(1, `<hp:run charPrIDRef="0">${sec}<hp:t>앞</hp:t>${PIC}<hp:t>뒤</hp:t></hp:run>`));
    const doc = openHwpx(bytes);
    expect(doc.content.content?.[0].content?.map(n => n.type === 'hwpxObject' ? n.attrs?.label : n.text)).toEqual(['앞', '그림', '뒤']);
    expect(doc.warnings.join(' ')).toMatch(/그림/);
  });

  it('only emits textStyle attributes that differ from the document default character shape', () => {
    const doc = openHwpx(sample('02-mixed-format.hwpx'));
    expect(all(doc.content).filter(n => n.type === 'text').flatMap(n => n.marks ?? []).some(m => m.type === 'textStyle')).toBe(false);
  });
});

describe('saveHwpx preservation', () => {
  it.each(['01-korean.hwpx', '03-table.hwpx', '06-inline-controls.hwpx', '07-merged-table.hwpx', '08-two-sections.hwpx'])(
    'returns the original bytes for editor-shaped JSON with default attrs (%s)', name => {
      const bytes = sample(name);
      const doc = openHwpx(bytes);
      expect(saveHwpx(doc, editorNoise(copy(doc.content)))).toEqual(bytes);
    });

  it('rewrites only the edited paragraph; untouched paragraphs keep their exact XML', () => {
    const doc = openHwpx(sample('04-multiple-paragraphs.hwpx'));
    const before = paragraphsOf(entry(doc.source, 'Contents/section0.xml'));
    const content = copy(doc.content);
    findText(content, '가운데 문단입니다.').text = '가운데 문단을 고쳤습니다.';
    const after = entry(saveHwpx(doc, content), 'Contents/section0.xml');
    for (const [i, xml] of before.entries()) expect(after.includes(xml), `paragraph ${i}`).toBe(i !== 2);
    expect(after).toContain('가운데 문단을 고쳤습니다.');
  });

  it('drops the stale line-layout cache only from edited paragraphs', () => {
    const bytes = withSection(sec => P(1, `<hp:run charPrIDRef="0">${sec}<hp:t>하나</hp:t></hp:run>${LINESEG}`) + P(2, `<hp:run charPrIDRef="0"><hp:t>둘</hp:t></hp:run>${LINESEG}`));
    const doc = openHwpx(bytes);
    const content = copy(doc.content);
    findText(content, '둘').text = '둘 수정';
    const section = entry(saveHwpx(doc, content), 'Contents/section0.xml');
    expect(count(section, '<hp:linesegarray>')).toBe(1);
    expect(section).toContain(`<hp:t>하나</hp:t></hp:run>${LINESEG}`);
  });

  it('keeps exactly one section definition when the first paragraph is edited or deleted', () => {
    const doc = openHwpx(sample('04-multiple-paragraphs.hwpx'));
    const edited = copy(doc.content);
    findText(edited, 'HANCRAFT 문단 시험').text = '제목 수정';
    const deleted = copy(doc.content);
    deleted.content!.shift();
    for (const content of [edited, deleted]) {
      const section = entry(saveHwpx(doc, content), 'Contents/section0.xml');
      expect(count(section, '<hp:secPr ')).toBe(1);
      expect(count(section, '<hp:colPr ')).toBe(1);
      expect(section.indexOf('<hp:secPr ')).toBeLessThan(section.indexOf('<hp:t>'));
    }
  });

  it('keeps a column change in a later paragraph as an object, not as a movable section definition', () => {
    const COLS = '<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="2" sameSz="1" sameGap="1134"/></hp:ctrl>';
    const bytes = withSection(sec => P(1, `<hp:run charPrIDRef="0">${sec}<hp:t>한 단</hp:t></hp:run>`) + P(2, `<hp:run charPrIDRef="0">${COLS}<hp:t>두 단</hp:t></hp:run>`));
    const doc = openHwpx(bytes);
    expect(doc.content.content?.[1].content?.map(n => n.text ?? n.attrs?.label)).toEqual(['단 설정', '두 단']);
    const content = copy(doc.content);
    findText(content, '두 단').text = '두 단 수정';
    const section = entry(saveHwpx(doc, content), 'Contents/section0.xml');
    expect(paragraphsOf(section)[1]).toContain(COLS);
    expect(count(section, '<hp:secPr ')).toBe(1);
  });

  it('a tab that moves into the second half of a paragraph split by Enter keeps its original properties', () => {
    const doc = openHwpx(sample('06-inline-controls.hwpx'));
    const content = copy(doc.content);
    const second = content.content![1];
    const [head, ...rest] = second.content!;
    const split = { type: 'paragraph', content: [{ ...head, text: '앞\t탭 뒤' }, ...rest] }; // Enter after "탭 ": new paragraph, no id
    content.content!.splice(1, 1, { ...second, content: [{ ...head, text: '탭 ' }] }, split);
    const section = entry(saveHwpx(doc, content), 'Contents/section0.xml');
    expect(section).toContain('앞<hp:tab width="4000" leader="0" type="1"/>탭 뒤');
  });

  it('refuses to guess when tabs with different properties cannot be told apart', () => {
    const tab = (width: number) => `<hp:tab width="${width}" leader="0" type="1"/>`;
    const doc = openHwpx(withSection(sec => P(1, `<hp:run charPrIDRef="0">${sec}<hp:t>가${tab(1000)}가${tab(2000)}가</hp:t></hp:run>`)));
    const removeOne = copy(doc.content);
    findText(removeOne, '가\t가\t가').text = '가\t가가'; // which tab was deleted is ambiguous
    expect(saveError(() => saveHwpx(doc, removeOne)).code).toBe('UNSUPPORTED_EDIT');
    const editElsewhere = copy(doc.content);
    findText(editElsewhere, '가\t가\t가').text = '나가\t가\t가다';
    const section = entry(saveHwpx(doc, editElsewhere), 'Contents/section0.xml');
    expect(section).toContain(`나가${tab(1000)}가${tab(2000)}가다`);
  });

  it('keeps tab matching cheap: identical tabs need no pairing, too many distinct ones are refused', () => {
    const many = (widths: (i: number) => number) => openHwpx(withSection(sec => P(1, `<hp:run charPrIDRef="0">${sec}<hp:t>${
      Array.from({ length: 1100 }, (_, i) => `칸${i}<hp:tab width="${widths(i)}" leader="0" type="1"/>`).join('')}끝</hp:t></hp:run>`)));
    const same = many(() => 4000);
    const edited = copy(same.content);
    edited.content![0].content![0].text = '앞 ' + edited.content![0].content![0].text;
    const started = performance.now();
    expect(count(entry(saveHwpx(same, edited), 'Contents/section0.xml'), 'width="4000"')).toBe(1100);
    expect(performance.now() - started).toBeLessThan(2000);
    const mixed = many(i => 4000 + (i % 2) * 1000);
    const touched = copy(mixed.content);
    touched.content![0].content![0].text = '앞 ' + touched.content![0].content![0].text;
    expect(saveError(() => saveHwpx(mixed, touched)).code).toBe('UNSUPPORTED_EDIT');
  });

  it('saves a paragraph split by Enter and a pasted duplicate id as separate paragraphs', () => {
    const doc = openHwpx(sample('01-korean.hwpx'));
    const id = doc.content.content![0].attrs!.hwpxId;
    const content = { type: 'doc', content: [plain('안녕하세요.', id), plain(' HANCRAFT 한글 문서 시험입니다.'), plain('복사본', id)] };
    const reopened = openHwpx(saveHwpx(doc, content));
    expect(reopened.content.content?.map(textOf)).toEqual(['안녕하세요.', ' HANCRAFT 한글 문서 시험입니다.', '복사본']);
    expect(count(entry(saveHwpx(doc, content), 'Contents/section0.xml'), '<hp:secPr ')).toBe(1);
  });

  it('keeps an unsupported inline object byte-exact next to edited text, and removes it when the chip is deleted', () => {
    const bytes = withSection(sec => P(1, `<hp:run charPrIDRef="0">${sec}<hp:t>앞</hp:t>${PIC}<hp:t>뒤</hp:t></hp:run>`));
    const doc = openHwpx(bytes);
    const edited = copy(doc.content);
    findText(edited, '앞').text = '앞쪽';
    const kept = saveHwpx(doc, edited);
    expect(entry(kept, 'Contents/section0.xml')).toContain(PIC);
    expect(openHwpx(kept).content.content?.[0].content?.map(n => n.text ?? n.attrs?.label)).toEqual(['앞쪽', '그림', '뒤']);

    const removed = copy(doc.content);
    removed.content![0].content = removed.content![0].content!.filter(n => n.type !== 'hwpxObject');
    expect(entry(saveHwpx(doc, removed), 'Contents/section0.xml')).not.toContain('<hp:pic ');
  });

  it('refuses to save a duplicated object chip instead of silently dropping one copy', () => {
    const bytes = withSection(sec => P(1, `<hp:run charPrIDRef="0">${sec}<hp:t>앞</hp:t>${PIC}</hp:run>`));
    const doc = openHwpx(bytes);
    const content = copy(doc.content);
    const chip = content.content![0].content!.find(n => n.type === 'hwpxObject')!;
    content.content!.push({ type: 'paragraph', content: [{ type: 'text', text: '붙여넣기' }, copy(chip)] });
    const error = saveError(() => saveHwpx(doc, content));
    expect(error.code).toBe('UNSUPPORTED_EDIT');
    expect(error.message).toMatch(/그림/);
  });

  it('treats ids pasted from another document as new content and refuses its object chips', () => {
    const other = openHwpx(sample('06-inline-controls.hwpx')); // bookmark chip at its first paragraph
    const doc = openHwpx(withSection(sec => P(1, `<hp:run charPrIDRef="0">${sec}<hp:t>앞</hp:t>${PIC}<hp:t>뒤</hp:t></hp:run>`)));
    const content = { type: 'doc', content: [copy(other.content.content![0]), ...copy(doc.content.content!)] };
    expect(saveError(() => saveHwpx(doc, content)).message).toMatch(/책갈피/);
    content.content[0].content = content.content[0].content!.filter(n => n.type !== 'hwpxObject');
    const paragraphs = paragraphsOf(entry(saveHwpx(doc, content), 'Contents/section0.xml'));
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0]).toContain('책갈피 앞');
    expect(paragraphs[0]).not.toContain('<hp:pic ');
    expect(paragraphs[0]).not.toContain('HANCRAFT_BOOKMARK_SENTINEL');
    expect(paragraphs[1]).toContain(PIC);
    expect(count(paragraphs.join(''), '<hp:secPr ')).toBe(1);
  });

  it('reuses an existing character shape and appends new ones with a correct itemCnt', () => {
    const doc = openHwpx(sample('02-mixed-format.hwpx'));
    const content = copy(doc.content);
    findText(content, '기울임').marks = [{ type: 'bold' }];
    const reused = saveHwpx(doc, content);
    expect(entry(reused, 'Contents/header.xml')).toBe(entry(doc.source, 'Contents/header.xml'));

    findText(content, '밑줄').marks = [{ type: 'strike' }, { type: 'textStyle', attrs: { fontSize: '20pt', color: '#C00000' } }];
    const header = entry(saveHwpx(doc, content), 'Contents/header.xml');
    const charCount = count(header, '<hh:charPr ');
    expect(header).toMatch(new RegExp(`<hh:charProperties itemCnt="${charCount}"`));
    expect(header).toContain('height="2000"');
    const reopened = openHwpx(saveHwpx(doc, content));
    expect(findText(reopened.content, '밑줄').marks).toEqual(expect.arrayContaining([{ type: 'strike' }, { type: 'textStyle', attrs: { fontSize: '20pt', color: '#C00000' } }]));
  });

  it('keeps hidden character attributes (letter spacing) of text in an edited paragraph', () => {
    const bytes = withSection(sec => P(1, `<hp:run charPrIDRef="0">${sec}<hp:t>보통 </hp:t></hp:run><hp:run charPrIDRef="4"><hp:t>좁은 자간</hp:t></hp:run>`), TIGHT);
    const doc = openHwpx(bytes);
    const content = copy(doc.content);
    findText(content, '보통 ').text = '보통 글 ';
    findText(content, '좁은 자간').text = '좁은 자간 이어 씀'; // typing continues the text's own marks
    const section = entry(saveHwpx(doc, content), 'Contents/section0.xml');
    expect(section).toContain('<hp:t>보통 글 </hp:t></hp:run><hp:run charPrIDRef="4"><hp:t>좁은 자간 이어 씀</hp:t></hp:run>');
    expect(section).toMatch(/<hp:run charPrIDRef="0">(?:(?!<\/hp:run>)[\s\S])*<hp:t>보통 글 <\/hp:t>/);
  });

  it('changing a visible format clones the text\'s own character shape, keeping its hidden attributes', () => {
    const doc = openHwpx(withSection(sec => P(1, `<hp:run charPrIDRef="0">${sec}<hp:t>보통 </hp:t></hp:run><hp:run charPrIDRef="4"><hp:t>좁은 자간</hp:t></hp:run>`), TIGHT));
    const content = copy(doc.content);
    const tight = findText(content, '좁은 자간');
    tight.marks = [{ type: 'bold' }, ...(tight.marks ?? [])];
    const saved = saveHwpx(doc, content);
    const id = /<hp:run charPrIDRef="(\d+)"><hp:t>좁은 자간/.exec(entry(saved, 'Contents/section0.xml'))![1];
    const shape = new RegExp(`<hh:charPr id="${id}"[\\s\\S]*?</hh:charPr>`).exec(entry(saved, 'Contents/header.xml'))![0];
    expect(shape).toContain('hangul="-5"');
    expect(shape).toContain('<hh:bold/>');
  });

  it('ignores character-shape references pasted from another document', () => {
    const doc = openHwpx(withSection(sec => P(1, `<hp:run charPrIDRef="0">${sec}<hp:t>보통</hp:t></hp:run>`), TIGHT));
    const content = copy(doc.content);
    findText(content, '보통').marks = [{ type: 'hwpxChar', attrs: { ref: 'deadbeef:4' } }];
    expect(entry(saveHwpx(doc, content), 'Contents/section0.xml')).not.toContain('charPrIDRef="4"');
  });

  it('ignores invalid font sizes instead of writing broken XML', () => {
    const doc = openHwpx(sample('01-korean.hwpx'));
    const content = copy(doc.content);
    content.content![0].content![0].marks = [{ type: 'textStyle', attrs: { fontSize: 'huge' } }];
    content.content![0].content![0].text = '크기 오류';
    const reopened = openHwpx(saveHwpx(doc, content));
    expect(visible(findText(reopened.content, '크기 오류').marks)).toEqual([]);
  });

  it('adds a table row with consistent cell addresses and counts', () => {
    const doc = openHwpx(sample('03-table.hwpx'));
    const content = copy(doc.content);
    const table = content.content!.find(n => n.type === 'table')!;
    table.content!.push({ type: 'tableRow', content: ['포도', '7'].map(v => ({ type: 'tableCell', content: [plain(v)] })) });
    const saved = saveHwpx(doc, content);
    const section = entry(saved, 'Contents/section0.xml');
    expect(section).toContain('rowCnt="4"');
    expect(section).toContain('<hp:cellAddr colAddr="1" rowAddr="3"/>');
    const reopened = all(openHwpx(saved).content).find(n => n.type === 'table')!;
    expect(reopened.content?.map(r => r.content?.map(textOf))).toEqual([['항목', '수량'], ['사과', '3'], ['배', '2'], ['포도', '7']]);
  });

  it('keeps side-by-side tables in one paragraph when a cell is edited', () => {
    const tbl = entry(sample('03-table.hwpx'), 'Contents/section0.xml').match(/<hp:tbl [\s\S]*<\/hp:tbl>/)![0];
    const bytes = withSection(sec => P(1, `<hp:run charPrIDRef="0">${sec}<hp:t>위</hp:t></hp:run>`) + P(2, `<hp:run charPrIDRef="0">${tbl}${tbl}<hp:t/></hp:run>`));
    const doc = openHwpx(bytes);
    expect(doc.content.content?.map(n => n.type)).toEqual(['paragraph', 'table', 'table']);
    const content = copy(doc.content);
    findText(content.content![1], '사과').text = '풋사과';
    const section = entry(saveHwpx(doc, content), 'Contents/section0.xml');
    const host = paragraphsOf(section.replace(/<hp:subList[\s\S]*?<\/hp:subList>/g, '')).find(p => p.includes('<hp:tbl '))!;
    expect(count(host, '<hp:tbl ')).toBe(2);
    expect(host).toContain('id="2"');
    expect(section).toContain('풋사과');
  });

  it('edits text inside a merged cell and keeps its span', () => {
    const doc = openHwpx(sample('07-merged-table.hwpx'));
    const content = copy(doc.content);
    findText(content, '병합한 제목 셀').text = '병합 제목 수정';
    const saved = saveHwpx(doc, content);
    expect(entry(saved, 'Contents/section0.xml')).toContain('<hp:cellSpan colSpan="2" rowSpan="1"/>');
    const table = all(openHwpx(saved).content).find(n => n.type === 'table')!;
    expect(table.content?.[0].content?.[0].attrs?.colspan).toBe(2);
    expect(textOf(table)).toBe('병합 제목 수정사과3배2');
  });

  it('adds new paragraphs to the section they follow', () => {
    const doc = openHwpx(sample('08-two-sections.hwpx'));
    const content = copy(doc.content);
    content.content!.push(plain('둘째 구역 끝에 추가'));
    const saved = saveHwpx(doc, content);
    expect(entry(saved, 'Contents/section1.xml')).toContain('둘째 구역 끝에 추가');
    expect(entry(saved, 'Contents/section0.xml')).toBe(entry(doc.source, 'Contents/section0.xml'));
  });

  it('refreshes the preview text and keeps mimetype first and stored', () => {
    const doc = openHwpx(sample('01-korean.hwpx'));
    const saved = saveHwpx(doc, { type: 'doc', content: [plain('미리보기 갱신')] });
    expect(entry(saved, 'Preview/PrvText.txt')).toContain('미리보기 갱신');
    expect(strFromU8(saved.subarray(30, 38))).toBe('mimetype');
    expect(saved[8] | (saved[9] << 8)).toBe(0); // local header compression method: stored
  });

  it('flattens block types HWPX cannot express into paragraphs instead of dropping their text', () => {
    const doc = createDocument();
    const saved = saveHwpx(doc, { type: 'doc', content: [
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '제목' }] },
      { type: 'bulletList', content: [{ type: 'listItem', content: [plain('항목')] }] },
    ] });
    expect(openHwpx(saved).content.content?.map(textOf)).toEqual(['제목', '항목']);
  });
});

describe('namespace self-check used before writing', () => {
  it('finds prefixes that are not declared in scope', () => {
    expect(unboundPrefix(parseXml('<a:r xmlns:a="u"><a:x b:y="1" xmlns:b="v"/><xml:z/></a:r>'))).toBeUndefined();
    expect(unboundPrefix(parseXml('<a:r xmlns:a="u"><c:x/></a:r>'))).toBe('c');
    expect(unboundPrefix(parseXml('<a:r xmlns:a="u"><a:x c:y="1"/></a:r>'))).toBe('c');
    expect(unboundPrefix(parseXml('<a:r xmlns:a="u"><a:x xmlns:c="w"/><c:y/></a:r>'))).toBe('c');
  });
});

/** Adds paraPr 4 written the way the real word processor does: margins in hp:switch (case 1pt=100, default 1pt=200). */
const SWITCHED = (xml: string) => xml.replace('<hh:paraProperties itemCnt="4">', '<hh:paraProperties itemCnt="5">')
  .replace('</hh:paraProperties>', xml.match(/<hh:paraPr id="0"[\s\S]*?<\/hh:paraPr>/)![0].replace('id="0"', 'id="4"')
    .replace(/<hh:margin>[\s\S]*?<hh:lineSpacing [^>]*\/>/, '<hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar">'
      + '<hh:margin><hc:intent value="-500" unit="HWPUNIT"/><hc:left value="1000" unit="HWPUNIT"/><hc:right value="200" unit="HWPUNIT"/><hc:prev value="300" unit="HWPUNIT"/><hc:next value="0" unit="HWPUNIT"/></hh:margin>'
      + '<hh:lineSpacing type="PERCENT" value="200" unit="HWPUNIT"/></hp:case><hp:default>'
      + '<hh:margin><hc:intent value="-1000" unit="HWPUNIT"/><hc:left value="2000" unit="HWPUNIT"/><hc:right value="400" unit="HWPUNIT"/><hc:prev value="600" unit="HWPUNIT"/><hc:next value="0" unit="HWPUNIT"/></hh:margin>'
      + '<hh:lineSpacing type="PERCENT" value="200" unit="HWPUNIT"/></hp:default></hp:switch>') + '</hh:paraProperties>');
const paraPr = (header: string, id: string) => new RegExp(`<hh:paraPr id="${id}"[\\s\\S]*?</hh:paraPr>`).exec(header)![0];

describe('0.2 paragraph shape, highlight, shade and page settings', () => {
  it('opens line spacing, margins, indent and spacing in points (switch case preferred)', () => {
    const doc = openHwpx(withSection(sec => P(1, `<hp:run charPrIDRef="0">${sec}<hp:t>모양</hp:t></hp:run>`).replace('paraPrIDRef="0"', 'paraPrIDRef="4"'), SWITCHED));
    expect(doc.content.content![0].attrs).toMatchObject({ lineSpacing: 200, marginLeft: 10, marginRight: 2, textIndent: -5, spaceBefore: 3, spaceAfter: 0 });
    expect(openHwpx(sample('04-multiple-paragraphs.hwpx')).content.content![0].attrs).toMatchObject({ lineSpacing: 160, marginLeft: 0, textIndent: 0 });
  });

  it('saves changed paragraph shape into both switch branches with their own scale, keeping everything else', () => {
    const doc = openHwpx(withSection(sec => P(1, `<hp:run charPrIDRef="0">${sec}<hp:t>모양</hp:t></hp:run>`).replace('paraPrIDRef="0"', 'paraPrIDRef="4"'), SWITCHED));
    const content = copy(doc.content);
    Object.assign(content.content![0].attrs!, { lineSpacing: 180, marginLeft: 20 });
    const saved = saveHwpx(doc, content);
    const header = entry(saved, 'Contents/header.xml');
    const id = /paraPrIDRef="(\d+)"/.exec(entry(saved, 'Contents/section0.xml'))![1];
    expect(id).not.toBe('4');
    const shape = paraPr(header, id);
    expect(shape).toContain('<hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar"><hh:margin><hc:intent value="-500" unit="HWPUNIT"/><hc:left value="2000" unit="HWPUNIT"/>');
    expect(shape).toContain('<hp:default><hh:margin><hc:intent value="-1000" unit="HWPUNIT"/><hc:left value="4000" unit="HWPUNIT"/>');
    expect(shape.match(/<hh:lineSpacing type="PERCENT" value="180" unit="HWPUNIT"\/>/g)).toHaveLength(2);
    expect(paraPr(header, '4')).toBe(paraPr(entry(doc.source, 'Contents/header.xml'), '4'));
    expect(openHwpx(saved).content.content![0].attrs).toMatchObject({ lineSpacing: 180, marginLeft: 20, textIndent: -5, spaceBefore: 3 });
  });

  it('writes a switch-less paragraph shape the way the word processor does once it is changed', () => {
    const doc = openHwpx(sample('04-multiple-paragraphs.hwpx'));
    const content = copy(doc.content);
    Object.assign(content.content![1].attrs!, { textIndent: 10, spaceAfter: 4 });
    const saved = saveHwpx(doc, content);
    const id = [...entry(saved, 'Contents/section0.xml').matchAll(/paraPrIDRef="(\d+)"/g)][1][1];
    const shape = paraPr(entry(saved, 'Contents/header.xml'), id);
    expect(shape).toContain('<hc:intent value="1000" unit="HWPUNIT"/>');
    expect(shape).toContain('<hc:intent value="2000" unit="HWPUNIT"/>');
    expect(shape).toContain('<hc:next value="400" unit="HWPUNIT"/>');
    expect(shape).toContain('<hh:align horizontal="LEFT"');
    expect(openHwpx(saved).content.content![1].attrs).toMatchObject({ textIndent: 10, spaceAfter: 4, textAlign: 'left' });
  });

  it('reads markpen highlights as a highlight mark and writes them back around edited text', () => {
    const bytes = withSection(sec => P(1, `<hp:run charPrIDRef="0">${sec}<hp:t>앞<hp:markpenBegin color="#FFFF00"/>형광</hp:t></hp:run><hp:run charPrIDRef="1"><hp:t>펜<hp:markpenEnd/>뒤</hp:t></hp:run>`));
    const doc = openHwpx(bytes);
    expect(doc.warnings).toEqual([]);
    const pen = (n: JSONContent) => n.marks?.find(m => m.type === 'highlight')?.attrs?.color;
    expect(doc.content.content![0].content!.map(n => [n.text, pen(n) ?? null])).toEqual([['앞', null], ['형광', '#FFFF00'], ['펜', '#FFFF00'], ['뒤', null]]);
    const content = copy(doc.content);
    findText(content, '앞').text = '앞쪽';
    findText(content, '뒤').marks = [...(findText(content, '뒤').marks ?? []), { type: 'highlight', attrs: { color: '#00FF00' } }];
    const section = entry(saveHwpx(doc, content), 'Contents/section0.xml');
    expect(section).toContain('앞쪽<hp:markpenBegin color="#FFFF00"/>형광<hp:markpenEnd/></hp:t>');
    expect(section).toContain('<hp:t><hp:markpenBegin color="#FFFF00"/>펜<hp:markpenEnd/><hp:markpenBegin color="#00FF00"/>뒤<hp:markpenEnd/></hp:t>');
  });

  it('maps background colour to the character shade colour', () => {
    const doc = openHwpx(sample('01-korean.hwpx'));
    const content = copy(doc.content);
    const text = content.content![0].content![0];
    text.marks = [...(text.marks ?? []), { type: 'textStyle', attrs: { backgroundColor: '#ffff00' } }];
    const saved = saveHwpx(doc, content);
    const id = /<hp:run charPrIDRef="(\d+)">(?:(?!<\/hp:run>)[\s\S])*<hp:t>안녕하세요/.exec(entry(saved, 'Contents/section0.xml'))![1];
    expect(new RegExp(`<hh:charPr id="${id}"[^>]*shadeColor="#FFFF00"`).test(entry(saved, 'Contents/header.xml'))).toBe(true);
    expect(visible(openHwpx(saved).content.content![0].content![0].marks)).toEqual([{ type: 'textStyle', attrs: { backgroundColor: '#FFFF00' } }]);
  });

  it('opens section 0 page settings in mm and saves only the changed page attributes', () => {
    const doc = openHwpx(sample('08-two-sections.hwpx'));
    expect(doc.content.attrs?.pageSettings).toEqual({ width: 210, height: 297, marginTop: 20, marginBottom: 20, marginLeft: 20, marginRight: 20, header: 10, footer: 10, gutter: 0 });
    const content = copy(doc.content);
    content.attrs!.pageSettings = { ...content.attrs!.pageSettings, marginLeft: 30, header: 15 };
    const saved = saveHwpx(doc, content);
    const section = entry(saved, 'Contents/section0.xml');
    expect(section).toContain('<hp:margin header="4252" footer="2835" gutter="0" left="8504" right="5669" top="5669" bottom="5669"/>');
    expect(section.replace(/<hp:margin header[^>]*\/>/, '')).toBe(entry(doc.source, 'Contents/section0.xml').replace(/<hp:margin header[^>]*\/>/, ''));
    expect(entry(saved, 'Contents/section1.xml')).toBe(entry(doc.source, 'Contents/section1.xml'));
    expect(openHwpx(saved).content.attrs?.pageSettings).toMatchObject({ marginLeft: 30, header: 15 });
  });

  it('page settings use the displayed size: NARROWLY pages are swapped on open and swapped back on save', () => {
    const files = unzipSync(sample('01-korean.hwpx'));
    files['Contents/section0.xml'] = strToU8(strFromU8(files['Contents/section0.xml']).replace('landscape="WIDELY"', 'landscape="NARROWLY"'));
    const doc = openHwpx(zipSync(files));
    expect(doc.content.attrs?.pageSettings).toMatchObject({ width: 297, height: 210 });
    const content = copy(doc.content);
    content.attrs!.pageSettings = { ...content.attrs!.pageSettings, width: 300 };
    const section = entry(saveHwpx(doc, content), 'Contents/section0.xml');
    expect(section).toContain('<hp:pagePr landscape="NARROWLY" width="59528" height="85039"');

    const portrait = openHwpx(sample('01-korean.hwpx')); // WIDELY: turning the page is a plain swap of the stored size
    const turned = copy(portrait.content);
    turned.attrs!.pageSettings = { ...turned.attrs!.pageSettings, width: 297, height: 210 };
    expect(entry(saveHwpx(portrait, turned), 'Contents/section0.xml')).toContain('<hp:pagePr landscape="WIDELY" width="84189" height="59528"');
  });

  it('refuses impossible page settings', () => {
    const doc = openHwpx(sample('01-korean.hwpx'));
    for (const bad of [{ marginLeft: -1 }, { width: Number.NaN }, { marginLeft: 120, marginRight: 100 }]) {
      const content = copy(doc.content);
      content.attrs!.pageSettings = { ...content.attrs!.pageSettings, ...bad };
      expect(saveError(() => saveHwpx(doc, content)).code).toBe('UNSUPPORTED_EDIT');
    }
  });
});

describe('createDocument', () => {
  it('starts with Hamchorom Batang 10pt and 160 percent spacing and keeps them after typing and reopening', () => {
    const doc = createDocument();
    expect(doc.fonts).toEqual(expect.arrayContaining(['함초롬바탕', '함초롬돋움']));
    expect(doc.content.attrs?.hwpxDefaultStyle).toMatchObject({ fontFamily: '함초롬바탕', fontSize: 10 });
    expect(doc.content.content?.[0].attrs).toMatchObject({ lineSpacingType: 'PERCENT', lineSpacing: 160 });
    const edited = copy(doc.content);
    edited.content![0].content = [{ type: 'text', text: '함초롬바탕으로 시작하는 한글 문서' }];
    const reopened = openHwpx(saveHwpx(doc, edited));
    expect(reopened.content.attrs?.hwpxDefaultStyle).toMatchObject({ fontFamily: '함초롬바탕', fontSize: 10 });
    expect(reopened.content.content?.[0].attrs).toMatchObject({ lineSpacingType: 'PERCENT', lineSpacing: 160 });
    expect(textOf(reopened.content)).toBe('함초롬바탕으로 시작하는 한글 문서');
    expect(saveHwpx(doc, doc.content)).toEqual(doc.source);
  });
  it('is an empty valid HWPX document that roundtrips unchanged', () => {
    const doc = createDocument();
    expect(doc.name).toBe('새 문서.hwpx');
    expect(doc.content.content?.map(textOf)).toEqual(['']);
    expect(saveHwpx(doc, copy(doc.content))).toEqual(doc.source);
    for (const path of ['mimetype', 'version.xml', 'META-INF/container.xml', 'Contents/content.hpf', 'Contents/header.xml', 'Contents/section0.xml']) {
      expect(unzipSync(doc.source)[path], path).toBeDefined();
    }
  });
});

describe('open safety', () => {
  const base = () => unzipSync(sample('01-korean.hwpx'));
  const code = (bytes: Uint8Array) => { try { openHwpx(bytes); } catch (error) { expect(error).toBeInstanceOf(HwpxError); expect((error as Error).message).toMatch(/[가-힣]/); return (error as HwpxError).code; } return 'OK'; };

  it('rejects path traversal entries', () => {
    expect(code(zipSync({ ...base(), '../evil.xml': strToU8('<x/>') }))).toBe('UNSAFE_PATH');
    expect(code(zipSync({ ...base(), '/abs.xml': strToU8('<x/>') }))).toBe('UNSAFE_PATH');
  });
  it('rejects DOCTYPE / entity declarations in document XML', () => {
    const files = base();
    files['Contents/section0.xml'] = strToU8('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><hs:sec>&e;</hs:sec>');
    expect(code(zipSync(files))).toBe('INVALID_XML');
  });
  it('rejects oversized entries before inflating them', () => {
    // One entry exceeds 64 MiB. The whole document stays well below the 256 MiB total limit.
    const files = base();
    const entry = new Uint8Array(65 * 1024 * 1024);
    const total = Object.values(files).reduce((sum, file) => sum + file.byteLength, entry.byteLength);
    expect(total).toBeLessThan(256 * 1024 * 1024);
    const bytes = zipSync({ ...files, 'BinData/huge.bin': [entry, { level: 0 }] });
    expect(code(bytes)).toBe('TOO_LARGE');
  });
  it('rejects encrypted packages', () => {
    const files = base();
    files['META-INF/manifest.xml'] = strToU8('<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><odf:file-entry odf:full-path="Contents/section0.xml"><odf:encryption-data/></odf:file-entry></odf:manifest>');
    expect(code(zipSync(files))).toBe('ENCRYPTED');
  });
  it('rejects a package without sections', () => {
    const files = base();
    delete files['Contents/section0.xml'];
    expect(code(zipSync(files))).toBe('NOT_HWPX');
  });
});

// Local-only interop: a document written by the real word processor, read in place and never copied into the repo.
const TEMPLATE = '/Applications/Hancom Office HWP.app/Contents/Resources/Hnc/Shared/HwpTemplate/Doc/ko-KR/Normal.hwtx';
describe.skipIf(!existsSync(TEMPLATE))('local interop with an installed real-app document', () => {
  it('opens, saves unchanged byte-exact, and saves an edit that reopens', () => {
    const bytes = new Uint8Array(readFileSync(TEMPLATE));
    const doc = openHwpx(bytes);
    expect(saveHwpx(doc, copy(doc.content))).toEqual(bytes);
    const content = copy(doc.content);
    content.content!.unshift(plain('상호운용 시험'));
    const saved = saveHwpx(doc, content);
    expect(textOf(openHwpx(saved).content)).toContain('상호운용 시험');
    expect(count(entry(saved, 'Contents/section0.xml'), '<hp:secPr ')).toBe(1);
  });
});
