// @vitest-environment node
import { expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import type { JSONContent } from '@tiptap/core';
import { importOffice } from '../src/core/office-import';
import { openHwpx } from '../src/core/hwpx';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const TYPES = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
const docx = (body: string, extra: Record<string, Uint8Array> = {}) => zipSync({
  '[Content_Types].xml': strToU8(TYPES),
  'word/document.xml': strToU8(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`),
  ...extra,
});
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const allText = (node: JSONContent): string => node.type === 'text' ? node.text! : node.type === 'hardBreak' ? '\n' : (node.content ?? []).map(allText).join(node.type === 'doc' ? '\n' : '');
const imported = async (bytes: Uint8Array, name = '문서.docx') => openHwpx((await importOffice(bytes, name)).bytes).content;

// w:dir과 w:bdo는 읽는 방향이 지정된 글을 묶습니다.
it('keeps DOCX text inside direction and bidirectional override groups', async () => {
  const body = '<w:p><w:r><w:t xml:space="preserve">시작 </w:t></w:r><w:dir w:val="rtl"><w:r><w:t xml:space="preserve">שלום </w:t></w:r></w:dir>' +
    '<w:bdo w:val="ltr"><w:r><w:t xml:space="preserve">가운데 </w:t></w:r></w:bdo><w:r><w:t>끝</w:t></w:r></w:p>';
  expect(allText(await imported(docx(body)))).toBe('시작 שלום 가운데 끝');
});

const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const math = (text: string) => `<m:oMath><m:r><m:t>${text}</m:t></m:r></m:oMath>`;

// 엔진을 사용할 수 없으면 원래 위치와 관계없이 누락을 한 번 알립니다.
it.each([
  ['inline', `<w:p xmlns:m="${M}"><w:r><w:t xml:space="preserve">넓이는 </w:t></w:r>${math('πr²')}<w:r><w:t>입니다.</w:t></w:r></w:p>`],
  ['display', `<w:p xmlns:m="${M}"><m:oMathPara>${math('E=mc²')}</m:oMathPara></w:p>` + p('본문')],
  ['table cell', `<w:tbl><w:tr><w:tc><w:p xmlns:m="${M}">${math('x+1')}</w:p></w:tc></w:tr></w:tbl>` + p('본문')],
])('warns that DOCX equations were not imported (%s)', async (_label, body) => {
  const result = await importOffice(docx(body), '수식.docx');
  expect(result.warnings.filter(line => /수식/.test(line))).toHaveLength(1);
});

it('does not warn about equations in a DOCX without them', async () => {
  const result = await importOffice(docx(p('수식 없음')), '일반.docx');
  expect(result.warnings.filter(line => /수식/.test(line))).toHaveLength(0);
});

// A w:sym character is drawn from a symbol font and has no text of its own.
// 지원하지 않는 글꼴이 여럿 있어도 누락은 한 번만 알립니다.
it('warns that DOCX symbol-font characters were not imported', async () => {
  const body = '<w:p><w:r><w:t xml:space="preserve">전화 </w:t></w:r><w:r><w:sym w:font="Wingdings 2" w:char="F028"/></w:r><w:r><w:t xml:space="preserve"> 또는 </w:t></w:r><w:r><w:sym w:font="Webdings" w:char="F061"/></w:r></w:p>';
  const result = await importOffice(docx(body), '기호.docx');
  expect(result.warnings.filter(line => /기호/.test(line))).toHaveLength(1);
});

it('does not warn about symbol-font characters in a DOCX without them', async () => {
  const result = await importOffice(docx(p('기호 없음')), '일반.docx');
  expect(result.warnings.filter(line => /기호 글꼴/.test(line))).toHaveLength(0);
});

const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const documentXml = (body: string) => strToU8(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`);

// The package relationships, not a fixed name, say which part is the document.
it('opens a DOCX whose main document part has another name', async () => {
  const bytes = zipSync({
    '[Content_Types].xml': strToU8(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document2.xml" ContentType="${MAIN}"/><Override PartName="/word/styles2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`),
    '_rels/.rels': strToU8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="/word/document2.xml"/></Relationships>`),
    'word/_rels/document2.xml.rels': strToU8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${OFFICE}/styles" Target="styles2.xml"/></Relationships>`),
    'word/document2.xml': documentXml('<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>다른 이름의 본문</w:t></w:r></w:p>'),
    'word/styles2.xml': strToU8(`<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Title"><w:pPr><w:jc w:val="center"/></w:pPr></w:style></w:styles>`),
  });
  const content = await imported(bytes);
  expect(allText(content)).toBe('다른 이름의 본문');
  expect(content.content![0].attrs?.textAlign).toBe('center');
});

// A content type may come from the Default for the part's extension.
it('opens a DOCX whose document content type is given by extension', async () => {
  const bytes = zipSync({
    '[Content_Types].xml': strToU8(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="${MAIN}"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>`),
    '_rels/.rels': strToU8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>`),
    'word/document.xml': documentXml(p('확장자 기본값')),
  });
  expect(allText(await imported(bytes))).toBe('확장자 기본값');
});

it('still refuses a macro-enabled main document', async () => {
  const bytes = zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.ms-word.document.macroEnabled.main+xml"/></Types>'),
    'word/document.xml': documentXml(p('매크로')),
  });
  await expect(importOffice(bytes, '매크로.docx')).rejects.toThrow(/매크로/);
});

// 앞이나 뒤의 행이 짧아도 각 셀의 열 위치를 유지합니다.
it('opens a DOCX table whose rows have different numbers of cells', async () => {
  const cell = (text: string) => `<w:tc>${p(text)}</w:tc>`;
  const grid = '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>';
  const body = `<w:tbl>${grid}<w:tr>${cell('a')}</w:tr><w:tr>${cell('b1')}${cell('b2')}${cell('b3')}</w:tr></w:tbl>` + p('사이') +
    `<w:tbl>${grid}<w:tr>${cell('x1')}${cell('x2')}${cell('x3')}</w:tr><w:tr>${cell('y1')}${cell('y2')}</w:tr></w:tbl>` + p('끝');
  const content = await imported(docx(body));
  const tables = content.content!.filter(node => node.type === 'table');
  expect(tables.map(table => table.content!.map(row => row.content!.map(allText)))).toEqual([
    [['a', '', ''], ['b1', 'b2', 'b3']],
    [['x1', 'x2', 'x3'], ['y1', 'y2', '']],
  ]);
  expect(allText(content)).toContain('끝');
});

// A style without an id cannot be referenced, so it must not stand in for
// paragraphs and runs that name no style, nor for the end of a basedOn chain.
it('ignores a DOCX style that has no styleId', async () => {
  const styles = `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
    '<w:style w:type="paragraph"><w:name w:val="Orphan"/><w:basedOn w:val="Normal"/><w:rPr><w:b/></w:rPr></w:style></w:styles>';
  const content = await imported(docx(p('본문') + '<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>둘째</w:t></w:r></w:p>', { 'word/styles.xml': strToU8(styles) }));
  expect(allText(content)).toBe('본문\n둘째');
  expect(JSON.stringify(content)).not.toContain('"bold"');
});

// 로컬 헤더의 이름을 바꾸어도 중앙 목록이 가리키는 본문이
// 다른 파일의 내용으로 바뀌어서는 안 됩니다.
it('refuses a DOCX whose local file names differ from its central directory', async () => {
  const bytes = docx(p('Word가 보여 주는 글'), { 'word/documenX.xml': strToU8(`<w:document xmlns:w="${W}"><w:body>${p('숨은 글')}</w:body></w:document>`) });
  const view = new DataView(bytes.buffer);
  const decoder = new TextDecoder();
  const locals: number[] = [];
  for (let i = 0; i + 30 < bytes.length; i++) {
    if (view.getUint32(i, true) !== 0x04034b50) continue;
    const name = decoder.decode(bytes.subarray(i + 30, i + 30 + view.getUint16(i + 26, true)));
    if (name === 'word/document.xml' || name === 'word/documenX.xml') locals.push(i + 30);
  }
  expect(locals).toHaveLength(2);
  const [a, b] = locals.map(offset => bytes.slice(offset, offset + 17));
  bytes.set(b, locals[0]); bytes.set(a, locals[1]);
  const shown = importOffice(bytes, '이름 엇갈림.docx').then(result => allText(openHwpx(result.bytes).content));
  await expect(shown).rejects.toThrow(/ZIP/);
});

it('관계의 대상 경로가 대소문자만 달라도 본문과 스타일을 읽습니다', async () => {
  const rel = (type: string, target: string) => strToU8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${OFFICE}/${type}" Target="${target}"/></Relationships>`);
  const bytes = docx('<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>본문</w:t></w:r></w:p>', {
    '_rels/.rels': rel('officeDocument', 'Word/Document.xml'),
    'word/_rels/document.xml.rels': rel('styles', 'Styles2.xml'),
    'word/styles2.xml': strToU8(`<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Title"><w:pPr><w:jc w:val="center"/></w:pPr></w:style></w:styles>`),
  });
  const content = await imported(bytes);
  expect(allText(content)).toBe('본문');
  expect(content.content![0].attrs?.textAlign).toBe('center');
});

it('관계와 대소문자만 다른 본문 후보가 둘이면 임의로 고르지 않습니다', async () => {
  const bytes = docx(p('첫째'), {
    '_rels/.rels': strToU8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="Word/Document.xml"/></Relationships>`),
    'word/DOCUMENT.xml': documentXml(p('둘째')),
  });
  await expect(imported(bytes)).rejects.toThrow(/DOCX/);
});
