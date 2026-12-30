// @vitest-environment node
import { expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { importOffice } from '../src/core/office-import';
import { openHwpx, saveHwpx } from '../src/core/hwpx';
import type { JSONContent } from '@tiptap/core';
import { readFileSync } from 'node:fs';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
function docx(body: string, extra: Record<string, Uint8Array> = {}) {
  return zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    'word/document.xml': strToU8(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`),
    ...extra,
  });
}
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const allText = (node: JSONContent): string => node.type === 'text' ? node.text! : node.type === 'hardBreak' ? '\n' : (node.content ?? []).map(allText).join(node.type === 'doc' ? '\n' : '');

// Tiny, synthetic PDFs with a real xref and ToUnicode map; no user documents.
function pdf(pages: string[], korean = false) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica${korean ? ' /ToUnicode 4 0 R' : ''} >>`,
  ];
  const cmap = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Synthetic def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange 3 beginbfchar <41> <D55C> <42> <AE00> <43> <D83DDE00> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end';
  objects.push(`<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`);
  for (let i = 0; i < pages.length; i++) {
    const stream = pages[i];
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${6 + i * 2} 0 R >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  let out = '%PDF-1.7\n';
  const offsets = [0];
  objects.forEach((object, index) => { offsets.push(out.length); out += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return strToU8(out);
}

it('imports DOCX Korean, Unicode, tabs, breaks, blank paragraphs and marks into editable HWPX without mutating the original', async () => {
  const bytes = docx('<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/><w:i/><w:sz w:val="28"/><w:color w:val="CC0000"/></w:rPr><w:t xml:space="preserve"> 한글 😀 </w:t><w:tab/><w:t>둘</w:t><w:br/><w:t>셋</w:t></w:r></w:p><w:p/>' + p('끝'));
  const before = bytes.slice();
  const result = await importOffice(bytes, '원본.DOCX');
  const opened = openHwpx(result.bytes, result.name);
  expect(result.name).toBe('원본 (DOCX 가져오기).hwpx');
  expect(allText(opened.content)).toBe(' 한글 😀 \t둘\n셋\n\n끝');
  expect(opened.content.content![0].attrs?.textAlign).toBe('center');
  expect(opened.content.content![0].content![0].marks).toEqual(expect.arrayContaining([{ type: 'bold' }, { type: 'italic' }, { type: 'textStyle', attrs: expect.objectContaining({ fontSize: '14pt', color: '#CC0000' }) }]));
  opened.content.content![2].content = [{ type: 'text', text: '편집 후 저장' }];
  expect(allText(openHwpx(saveHwpx(opened, opened.content)).content)).toContain('편집 후 저장');
  expect(bytes).toEqual(before);
  expect(result.warnings.join(' ')).toMatch(/원본.*변경하지/);
});

it('imports DOCX inherited paragraph/run styles and respects explicit off values', async () => {
  const styles = `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="나눔고딕"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:b/></w:rPr><w:pPr><w:jc w:val="right"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/><w:rPr><w:i/></w:rPr></w:style></w:styles>`;
  const result = await importOffice(docx('<w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr><w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t>서식</w:t></w:r></w:p>', { 'word/styles.xml': strToU8(styles) }), '서식.docx');
  const para = openHwpx(result.bytes).content.content![0];
  expect(para.attrs?.textAlign).toBe('right');
  expect(para.content![0].marks).toEqual(expect.arrayContaining([{ type: 'italic' }, { type: 'textStyle', attrs: expect.objectContaining({ fontFamily: '나눔고딕', fontSize: '12pt' }) }]));
  expect(para.content![0].marks?.some(mark => mark.type === 'bold')).toBe(false);
});

it('preserves DOCX table cells and horizontal and vertical merges in HWPX', async () => {
  const body = '<w:tbl><w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr>' + p('세로') + '</w:tc><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>' + p('가로') + '</w:tc></w:tr><w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc>' + p('둘') + '</w:tc><w:tc>' + p('셋') + '</w:tc></w:tr></w:tbl>';
  const result = await importOffice(docx(body), '표.docx');
  const table = openHwpx(result.bytes).content.content!.find(n => n.type === 'table')!;
  expect(table.content![0].content![0].attrs?.rowspan).toBe(2);
  expect(table.content![0].content![1].attrs?.colspan).toBe(2);
  expect(allText(table)).toBe('세로가로둘셋');
});

it.each([
  ['DTD', '<!DOCTYPE w:document [<!ENTITY bad "secret">]><w:document xmlns:w="' + W + '"><w:body>' + p('&bad;') + '</w:body></w:document>'],
  ['unclosed XML', `<w:document xmlns:w="${W}"><w:body><w:p></w:body></w:document>`],
  ['duplicate attributes', `<w:document xmlns:w="${W}"><w:body><w:p w:a="x" w:a="y"/></w:body></w:document>`],
])('rejects DOCX %s instead of silently opening incomplete text', async (_label, xml) => {
  await expect(importOffice(docx('', { 'word/document.xml': strToU8(xml) }), '손상.docx')).rejects.toThrow(/XML|문서/);
});

it('rejects DOCX unsafe archive paths and decompression bombs before parsing', async () => {
  await expect(importOffice(docx(p('본문'), { '../escape.xml': strToU8('bad') }), '경로.docx')).rejects.toThrow(/경로/);
  await expect(importOffice(docx('', { 'word/document.xml': new Uint8Array(8 * 1024 * 1024 + 1) }), '폭탄.docx')).rejects.toThrow(/한도|커/);
});

it('rejects duplicate DOCX part names and malformed or image-only input', async () => {
  const duplicate = docx(p('본문'), { 'word/duplicat.xml': strToU8('다른 본문') });
  const from = strToU8('word/duplicat.xml'), to = strToU8('word/document.xml');
  for (let i = 0; i <= duplicate.length - from.length; i++) if (from.every((value, index) => duplicate[i + index] === value)) duplicate.set(to, i);
  await expect(importOffice(duplicate, '중복.docx')).rejects.toThrow(/중복/);
  await expect(importOffice(strToU8('not ZIP'), '잘못.docx')).rejects.toThrow(/DOCX|ZIP/);
  await expect(importOffice(docx('<w:p><w:r><w:drawing/></w:r></w:p>'), '그림.docx')).rejects.toThrow(/텍스트/);
  await expect(importOffice(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]), '암호.docx')).rejects.toThrow(/암호|보호/);
});

it('bounds actual DOCX expansion even when ZIP headers lie about the uncompressed size', async () => {
  const bytes = docx('', { 'word/document.xml': new Uint8Array(9 * 1024 * 1024) });
  const view = new DataView(bytes.buffer);
  for (let i = 0; i + 46 < bytes.length; i++) {
    const signature = view.getUint32(i, true);
    if (signature === 0x04034b50 && new TextDecoder().decode(bytes.subarray(i + 30, i + 30 + view.getUint16(i + 26, true))) === 'word/document.xml') view.setUint32(i + 22, 10, true);
    if (signature === 0x02014b50 && new TextDecoder().decode(bytes.subarray(i + 46, i + 46 + view.getUint16(i + 28, true))) === 'word/document.xml') view.setUint32(i + 24, 10, true);
  }
  await expect(importOffice(bytes, '크기 위조.docx')).rejects.toThrow(/한도/);
});

it('imports PDF Unicode text, separate lines and page boundaries into editable HWPX', async () => {
  const bytes = pdf(['BT /F1 12 Tf 20 800 Td (AB) Tj 0 -20 Td (C) Tj ET', 'BT /F1 12 Tf 20 800 Td (BA) Tj ET'], true);
  const before = bytes.slice();
  const result = await importOffice(bytes, '문서.pdf');
  const opened = openHwpx(result.bytes);
  expect(result.name).toBe('문서 (PDF 가져오기).hwpx');
  expect(allText(opened.content)).toBe('한글\n😀\n글한');
  expect(opened.content.content![2].attrs?.pageBreakBefore).toBe(true);
  opened.content.content![0].content = [{ type: 'text', text: 'PDF 편집' }];
  expect(allText(openHwpx(saveHwpx(opened, opened.content)).content)).toContain('PDF 편집');
  expect(bytes).toEqual(before);
  expect(result.warnings.join(' ')).toMatch(/텍스트/);
});

it('rejects PDF with no extractable text, invalid PDF and excessive page count', async () => {
  await expect(importOffice(pdf(['0 0 100 100 re f']), '스캔.pdf')).rejects.toThrow(/텍스트|OCR/);
  await expect(importOffice(strToU8('%PDF-1.7\nbroken'), '손상.pdf')).rejects.toThrow(/PDF/);
  await expect(importOffice(pdf(Array.from({ length: 301 }, () => 'BT /F1 12 Tf (text) Tj ET')), '초과.pdf')).rejects.toThrow(/300|쪽/);
});

it.each(['encrypted.pdf', 'owner-protected.pdf'])('rejects %s without asking for a password or returning a blank document', async file => {
  const bytes = new Uint8Array(readFileSync(`tests/fixtures/office/${file}`));
  await expect(importOffice(bytes, file)).rejects.toThrow(/암호|보호/);
});

it('keeps a textless PDF page boundary and warns instead of claiming all pages were imported', async () => {
  const result = await importOffice(pdf(['BT /F1 12 Tf (First) Tj ET', '0 0 100 100 re f', 'BT /F1 12 Tf (Third) Tj ET']), '혼합.pdf');
  const content = openHwpx(result.bytes).content;
  expect(allText(content)).toBe('First\n\nThird');
  expect(content.content![1].attrs?.pageBreakBefore).toBe(true);
  expect(content.content![2].attrs?.pageBreakBefore).toBe(true);
  expect(result.warnings.join(' ')).toMatch(/텍스트를 찾지 못한 1쪽/);
});

it('enforces the input byte limit and rejects unsupported filename types', async () => {
  await expect(importOffice(new Uint8Array(), '빈.pdf')).rejects.toThrow(/0바이트|비어/);
  await expect(importOffice(new Uint8Array(32 * 1024 * 1024 + 1), '초과.pdf')).rejects.toThrow(/32MB/);
  await expect(importOffice(docx(p('한글')), '원본.doc')).rejects.toThrow(/DOCX|PDF/);
});

it.each([
  ['del', '<w:del><w:tc>' + p('삭제') + '</w:tc></w:del>'],
  ['moveFrom', '<w:moveFrom><w:tc>' + p('이동') + '</w:tc></w:moveFrom>'],
  ['empty control', '<w:sdt><w:sdtContent/></w:sdt>'],
])('omits DOCX rows without visible cells (%s)', async (_, contents) => {
  const row = '<w:tr>' + contents + '</w:tr>';
  const kept = (label: string) => '<w:tr><w:tc>' + p(label) + '</w:tc></w:tr>';
  const body = p('목록') + '<w:tbl>' + kept('첫째') + row + kept('둘째') + '</w:tbl><w:tbl>' + row + '</w:tbl>';
  const result = await importOffice(docx(body), '목록.docx');
  const tables = openHwpx(result.bytes).content.content!.filter(node => node.type === 'table');
  expect(tables).toHaveLength(1);
  expect(tables[0].content!.map(allText)).toEqual(['첫째', '둘째']);
});

it('keeps a DOCX merge-only row across a removed row', async () => {
  const body = '<w:tbl><w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr>' + p('병합') + '</w:tc></w:tr>' +
    '<w:tr><w:sdt><w:sdtContent/></w:sdt></w:tr><w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc></w:tr></w:tbl>';
  const result = await importOffice(docx(body), '병합.docx');
  const rows = openHwpx(result.bytes).content.content!.find(node => node.type === 'table')!.content!;
  expect(rows).toHaveLength(2);
  expect(rows[0].content![0].attrs?.rowspan).toBe(2);
});

it('promotes remaining DOCX vMerge continuations when the restart row was deleted', async () => {
  const body = '<w:tbl>' +
    '<w:tr><w:del w:id="1" w:author="a">' +
      '<w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/></w:tcPr>' + p('삭제된 머리') + '</w:tc>' +
      '<w:tc>' + p('삭제된 우측') + '</w:tc>' +
    '</w:del></w:tr>' +
    '<w:tr>' +
      '<w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge/></w:tcPr><w:p/></w:tc>' +
      '<w:tc>' + p('남은 첫 줄') + '</w:tc>' +
    '</w:tr>' +
    '<w:tr>' +
      '<w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge/></w:tcPr><w:p/></w:tc>' +
      '<w:tc>' + p('남은 둘째 줄') + '</w:tc>' +
    '</w:tr>' +
    '</w:tbl>';
  const result = await importOffice(docx(body), '머리삭제병합.docx');
  const rows = openHwpx(result.bytes).content.content!.find(node => node.type === 'table')!.content!;
  expect(rows).toHaveLength(2);
  expect(rows[0].content!.map(cell => ({ text: allText(cell), colspan: cell.attrs?.colspan, rowspan: cell.attrs?.rowspan }))).toEqual([
    { text: '', colspan: 2, rowspan: 2 },
    { text: '남은 첫 줄', colspan: 1, rowspan: 1 },
  ]);
  expect(rows[1].content!.map(cell => ({ text: allText(cell), colspan: cell.attrs?.colspan, rowspan: cell.attrs?.rowspan }))).toEqual([
    { text: '남은 둘째 줄', colspan: 1, rowspan: 1 },
  ]);
  // Mismatched colspan under an active vertical merge still fails safely.
  const broken = '<w:tbl>' +
    '<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/></w:tcPr>' + p('병합') + '</w:tc></w:tr>' +
    '<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc>' + p('어긋남') + '</w:tc></w:tr>' +
    '</w:tbl>';
  await expect(importOffice(docx(broken), '어긋남.docx')).rejects.toThrow(/세로 병합/);
});
