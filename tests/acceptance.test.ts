import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { JSONContent } from '@tiptap/core';
import { createDocument, HwpxError, openHwpx, saveHwpx } from '../src/core/hwpx';

// Independent acceptance oracles: literals below come from the sample brief,
// not from calling the production parser to generate its own expected values.
const sample = (name: string) => new Uint8Array(readFileSync(resolve('samples', name)));
const nodes = (node: JSONContent): JSONContent[] => [node, ...(node.content ?? []).flatMap(nodes)];
const text = (node: JSONContent): string => nodes(node).map(n => n.type === 'text' ? n.text ?? '' : n.type === 'hardBreak' ? '\n' : '').join('');
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const plain = (value: string): JSONContent => ({ type: 'paragraph', content: value ? [{ type: 'text', text: value }] : [] });
const reopen = (content: JSONContent) => {
  const document = createDocument();
  return openHwpx(saveHwpx(document, content), '검증.hwpx');
};
const files = readdirSync(resolve('samples')).filter(name => name.endsWith('.hwpx')).sort();

const expectedText: Record<string, string> = {
  '01-korean.hwpx': '안녕하세요. HANCRAFT 한글 문서 시험입니다.',
  '02-mixed-format.hwpx': '기본 글씨 · 굵게 · 기울임 · 밑줄 · English 123 & <XML>',
  '03-table.hwpx': '과일 수량표항목수량사과3배2',
  '04-multiple-paragraphs.hwpx': 'HANCRAFT 문단 시험왼쪽 문단입니다.가운데 문단입니다.오른쪽 문단입니다.빈 줄 다음에도 한글과 English 123이 유지됩니다.',
  '05-opaque-preservation.hwpx': '이 문서는 미지원 데이터의 바이트 보존을 시험합니다.',
  '06-inline-controls.hwpx': '책갈피 앞탭 앞\t탭 뒤\n다음 줄',
  '07-merged-table.hwpx': '병합 셀 시험병합한 제목 셀사과3배2',
  '08-two-sections.hwpx': '첫 번째 구역입니다.두 번째 구역입니다. 구역별 내용이 유지됩니다.',
  '09-mixed-page-sizes.hwpx': [1, 2, 3].map(section =>
    `${section}구역 용지·여백 시험` +
    (`${section}구역의 서로 다른 용지와 여백을 확인합니다. ` +
      '한국어 문장은 실제 본문 폭에서 자연스럽게 줄바꿈되어야 합니다. ' +
      '구역을 오가도 내용과 표의 위치가 유지되는지 살펴봅니다. ').repeat(18) +
    `${section}구역 명시적 첫 줄\n명시적 둘째 줄: 한글과 English 123이 유지됩니다.` +
    `${section}구역 표항목수량사과3배2${section}구역 끝. 다음 구역의 용지 설정과 독립적입니다.`
  ).join(''),
};

describe('independent SPEC acceptance for real HWPX bytes', () => {
  it('AC-01 creates a document and roundtrips Korean, blank paragraphs and XML-sensitive text', () => {
    const document = createDocument();
    expect(document.content.type).toBe('doc');
    const content = { type: 'doc', content: [plain('대한민국 한글 입력 <검증> & English 😀'), plain(''), plain('마지막 문단')] };
    const actual = reopen(content).content;
    expect(actual.content?.filter(n => n.type === 'paragraph').map(text)).toEqual(['대한민국 한글 입력 <검증> & English 😀', '', '마지막 문단']);
  });

  it('AC-02 has the nine expected independent fixtures', () => {
    expect(files).toEqual(Object.keys(expectedText).sort());
  });

  it.each(Object.entries(expectedText))('AC-02 opens literal Korean, table and section content: %s', (name, expected) => {
    expect(text(openHwpx(sample(name), name).content)).toBe(expected);
  });

  it('AC-04 opens distinct original bold, italic and underline runs', () => {
    const doc = openHwpx(sample('02-mixed-format.hwpx'));
    for (const [value, mark] of [['굵게', 'bold'], ['기울임', 'italic'], ['밑줄', 'underline']]) {
      expect(nodes(doc.content).find(n => n.type === 'text' && n.text === value)?.marks?.map(m => m.type)).toContain(mark);
    }
    expect(nodes(doc.content).find(n => n.type === 'text' && n.text?.startsWith('기본 글씨'))?.marks?.map(m => m.type) ?? []).not.toContain('bold');
  });

  it('AC-04/05/06 serializes new combined marks, font, size, color and alignment', () => {
    const content: JSONContent = { type: 'doc', content: [{ type: 'paragraph', attrs: { textAlign: 'right' }, content: [{ type: 'text', text: '새 서식 조합', marks: [
      { type: 'bold' }, { type: 'italic' }, { type: 'underline' },
      { type: 'textStyle', attrs: { fontFamily: 'Times New Roman', fontSize: '17pt', color: '#804020' } },
    ] }] }] };
    const actual = reopen(content).content;
    const paragraph = actual.content?.find(n => n.type === 'paragraph');
    const run = nodes(actual).find(n => n.type === 'text' && n.text === '새 서식 조합');
    expect(paragraph?.attrs?.textAlign).toBe('right');
    expect(run?.marks?.map(m => m.type)).toEqual(expect.arrayContaining(['bold', 'italic', 'underline', 'textStyle']));
    expect(run?.marks?.find(m => m.type === 'textStyle')?.attrs).toMatchObject({ fontFamily: 'Times New Roman', fontSize: '17pt' });
    expect(run?.marks?.find(m => m.type === 'textStyle')?.attrs?.color?.toUpperCase()).toBe('#804020');
  });

  it.each(['left', 'center', 'right', 'justify'])('AC-06 roundtrips paragraph alignment %s', alignment => {
    const result = reopen({ type: 'doc', content: [{ ...plain('정렬 시험'), attrs: { textAlign: alignment } }] });
    expect(result.content.content?.[0].attrs?.textAlign).toBe(alignment);
  });

  it('AC-06 opens original paragraph alignments without normalizing them all to left', () => {
    const content = openHwpx(sample('04-multiple-paragraphs.hwpx')).content;
    expect(content.content?.filter(n => n.type === 'paragraph').map(n => n.attrs?.textAlign)).toEqual(['center', 'left', 'center', 'right', 'left']);
  });

  it('AC-08 opens a real three-row two-column table with literal cell contents', () => {
    const table = nodes(openHwpx(sample('03-table.hwpx')).content).find(n => n.type === 'table');
    expect(table?.content?.map(row => row.content?.map(text))).toEqual([['항목', '수량'], ['사과', '3'], ['배', '2']]);
  });

  it('AC-08/09 inserts a new table and preserves all cells after saving', () => {
    const content: JSONContent = { type: 'doc', content: [plain('새 표'), { type: 'table', content: [
      { type: 'tableRow', content: ['이름', '개수'].map(value => ({ type: 'tableHeader', attrs: { colspan: 1, rowspan: 1 }, content: [plain(value)] })) },
      { type: 'tableRow', content: ['귤', '12'].map(value => ({ type: 'tableCell', attrs: { colspan: 1, rowspan: 1 }, content: [plain(value)] })) },
    ] }, plain('표 다음')] };
    const result = reopen(content).content;
    const table = nodes(result).find(n => n.type === 'table');
    expect(table?.content?.map(row => row.content?.map(text))).toEqual([['이름', '개수'], ['귤', '12']]);
    expect(table?.content?.[0].content?.map(cell => cell.type)).toEqual(['tableHeader', 'tableHeader']);
    expect(text(result)).toBe('새 표이름개수귤12표 다음');
  });

  it('AC-08/09 edits an existing table cell without changing its neighbors', () => {
    const doc = openHwpx(sample('03-table.hwpx'));
    const content = copy(doc.content);
    const cellText = nodes(content).find(n => n.type === 'text' && n.text === '사과');
    expect(cellText).toBeDefined();
    cellText!.text = '청사과';
    const result = nodes(openHwpx(saveHwpx(doc, content)).content).find(n => n.type === 'table');
    expect(result?.content?.map(row => row.content?.map(text))).toEqual([['항목', '수량'], ['청사과', '3'], ['배', '2']]);
  });

  it.each(files)('AC-09/10 unchanged whole sample saves exact original bytes: %s', name => {
    const source = sample(name);
    const original = source.slice();
    const doc = openHwpx(source, name);
    const saved = saveHwpx(doc, copy(doc.content));
    expect(saved).toEqual(original);
    expect(source).toEqual(original);
    expect(text(openHwpx(saved).content)).toBe(expectedText[name]);
  });

  it.each(files)('AC-09/11 a real edit survives open/save/reopen for every sample: %s', name => {
    const source = sample(name);
    const original = source.slice();
    const document = openHwpx(source, name);
    const content = copy(document.content);
    const first = nodes(content).find(n => n.type === 'text' && n.text);
    expect(first).toBeDefined();
    const old = first!.text!;
    first!.text = old + ' 수정';
    const result = openHwpx(saveHwpx(document, content));
    expect(text(result.content)).toBe(expectedText[name].replace(old, old + ' 수정'));
    expect(source).toEqual(original);
  });

  it('AC-09/11 edits Korean but keeps every unrelated opaque ZIP entry and input bytes', () => {
    const source = sample('05-opaque-preservation.hwpx');
    const original = source.slice();
    const before = unzipSync(source);
    const document = openHwpx(source);
    const content = copy(document.content);
    const run = nodes(content).find(n => n.type === 'text');
    run!.text = '수정한 한국어 본문';
    const saved = saveHwpx(document, content);
    const after = unzipSync(saved);
    expect(text(openHwpx(saved).content)).toBe('수정한 한국어 본문');
    expect(after['BinData/opaque.bin']).toEqual(new Uint8Array(Array.from({ length: 256 }, (_, i) => i)));
    expect(strFromU8(after['Custom/opaque.xml'])).toContain('HANCRAFT_SYNTHETIC_SENTINEL');
    for (const path of Object.keys(before).filter(path => !['Contents/section0.xml', 'Contents/header.xml', 'Preview/PrvText.txt'].includes(path))) {
      expect(after[path], path).toEqual(before[path]);
    }
    expect(source).toEqual(original);
    expect(sample('05-opaque-preservation.hwpx')).toEqual(original);
  });

  it('AC-11 preserves an untouched second section and settings when first section is edited', () => {
    const source = sample('08-two-sections.hwpx');
    const before = unzipSync(source);
    const doc = openHwpx(source);
    const content = copy(doc.content);
    nodes(content).find(n => n.type === 'text' && n.text === '첫 번째 구역입니다.')!.text = '첫 구역 수정';
    const bytes = saveHwpx(doc, content);
    const after = unzipSync(bytes);
    expect(after['Contents/section1.xml']).toEqual(before['Contents/section1.xml']);
    expect(after['settings.xml']).toEqual(before['settings.xml']);
    expect(text(openHwpx(bytes).content)).toBe('첫 구역 수정두 번째 구역입니다. 구역별 내용이 유지됩니다.');
  });

  it('AC-11 preserves an inline bookmark at its original paragraph after adjacent text editing', () => {
    const source = sample('06-inline-controls.hwpx');
    const doc = openHwpx(source);
    const content = copy(doc.content);
    expect(nodes(content).some(n => n.type === 'hwpxObject')).toBe(true);
    nodes(content).find(n => n.type === 'text' && n.text === '책갈피 앞')!.text = '책갈피 앞 수정';
    const bytes = saveHwpx(doc, content);
    expect(strFromU8(unzipSync(bytes)['Contents/section0.xml'])).toContain('<hp:bookmark name="HANCRAFT_BOOKMARK_SENTINEL"/>');
    expect(text(openHwpx(bytes).content)).toBe('책갈피 앞 수정탭 앞\t탭 뒤\n다음 줄');
  });

  it('AC-02 returns a typed readable error for bytes that are not a ZIP', () => {
    expect(() => openHwpx(strToU8('not a ZIP'))).toThrow(HwpxError);
    try { openHwpx(strToU8('not a ZIP')); } catch (error) {
      expect((error as HwpxError).code).toBe('INVALID_ZIP');
      expect((error as Error).message).toMatch(/[가-힣]/);
    }
  });

  it('AC-02 rejects a valid ZIP with the wrong document mimetype', () => {
    expect(() => openHwpx(zipSync({ mimetype: strToU8('application/zip'), 'Contents/section0.xml': strToU8('<x/>') }))).toThrow(HwpxError);
  });

  it('AC-02 rejects malformed section XML rather than silently losing the text', () => {
    const entries = unzipSync(sample('01-korean.hwpx'));
    entries['Contents/section0.xml'] = strToU8('<hs:sec><hp:p></hs:sec>');
    expect(() => openHwpx(zipSync(entries))).toThrow(HwpxError);
  });
});
