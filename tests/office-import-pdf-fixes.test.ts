// @vitest-environment node
import { expect, it } from 'vitest';
import { strToU8 } from 'fflate';
import type { JSONContent } from '@tiptap/core';
import { importOffice } from '../src/core/office-import';
import { openHwpx } from '../src/core/hwpx';

const paragraphs = (node: JSONContent) => (node.content ?? []).map(p => (p.content ?? []).map(run => run.text ?? '').join(''));
const helvetica = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

// Tiny synthetic PDF: given fonts (/F1, /F2, ...), one content stream per page, extra objects last, a real xref.
function pdf(pages: string[], fonts: string[] = [helvetica], extra: string[] = [], contents?: string) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', ''];
  const fontRefs = fonts.map((font, i) => { objects.push(font); return `/F${i + 1} ${objects.length} 0 R`; }).join(' ');
  const kids: string[] = [];
  for (const stream of pages) {
    kids.push(`${objects.length + 1} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << ${fontRefs} >> >> /Contents ${contents ?? `${objects.length + 2} 0 R`} >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`;
  objects.push(...extra);
  let out = '%PDF-1.7\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => { offsets.push(out.length); out += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return strToU8(out);
}
const importText = async (bytes: Uint8Array) => {
  const result = await importOffice(bytes, '시험.pdf');
  return { paragraphs: paragraphs(openHwpx(result.bytes).content), warnings: result.warnings };
};

it('keeps text drawn with a font whose dictionary has a minor defect instead of silently dropping it', async () => {
  // /Encoding must be a name or a dictionary. Here it points at a content stream (object 6, then object 5);
  // viewers ignore such a stray value and use the font's standard encoding.
  const mixed = await importText(pdf(['BT /F1 12 Tf 20 800 Td (Title) Tj 0 -20 Td /F2 12 Tf (Body text) Tj ET'], [helvetica, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding 6 0 R >>']));
  expect(mixed.paragraphs).toEqual(['Title', 'Body text']);
  // With that font alone the page must not be reported as a scan without text.
  const only = await importText(pdf(['BT /F1 12 Tf 20 800 Td (Only line) Tj ET'], ['<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding 5 0 R >>']));
  expect(only.paragraphs).toEqual(['Only line']);
});

it('keeps raised and lowered runs (footnote marks, superscripts, subscripts) on their line', async () => {
  const { paragraphs } = await importText(pdf(['BT /F1 12 Tf 20 800 Td (Released 2011) Tj /F1 7 Tf 4 Ts ([1]) Tj /F1 12 Tf 0 Ts ( and area R) Tj /F1 7 Tf 5 Ts (2) Tj /F1 12 Tf 0 Ts ( key k) Tj /F1 7 Tf -3 Ts (A) Tj /F1 12 Tf 0 Ts ( end) Tj 0 -16 Td (Next line) Tj ET']));
  expect(paragraphs).toEqual(['Released 2011[1] and area R2 key kA end', 'Next line']);
});

it('keeps the space before a word placed to the left of the previous one on the same line', async () => {
  // Codes A-D show Hebrew letters; each word is drawn in visual order at its own position, right to left.
  const cmap = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Hebrew def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange 4 beginbfchar <41> <05E9> <42> <05DC> <43> <05D5> <44> <05DD> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end';
  const hebrew = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 7 0 R >>';
  // Labels drawn out of reading order (the right one first) on one baseline.
  const labels = 'BT /F2 12 Tf 200 760 Td (Trace 2) Tj ET BT /F2 12 Tf 100 760 Td (Trace 1) Tj ET';
  const { paragraphs } = await importText(pdf([`BT /F1 12 Tf 300 800 Td (DCBA) Tj ET BT /F1 12 Tf 250 800 Td (BA) Tj ET ${labels}`], [hebrew, helvetica], [`<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`]));
  expect(paragraphs).toEqual(['שלום של', 'Trace 2 Trace 1']);
});

it('breaks lines and spaces words of rotated text along its own baseline', async () => {
  // Text turned 90 degrees: words of one line move up the page, the next line sits to its right.
  const { paragraphs } = await importText(pdf(['BT /F1 12 Tf 0 1 -1 0 300 100 Tm (First line) Tj 0 1 -1 0 300 180 Tm (continues) Tj 0 1 -1 0 316 100 Tm (Second line) Tj ET BT /F1 12 Tf 20 800 Td (Upright) Tj ET']));
  expect(paragraphs).toEqual(['First line continues', 'Second line', 'Upright']);
});

it('imports a run drawn again on top of itself (fake bold, shadow, fill then stroke) once', async () => {
  const { paragraphs } = await importText(pdf([
    'BT /F1 12 Tf 20 800 Td (Bold title) Tj ET BT /F1 12 Tf 20.4 800 Td (Bold title) Tj ET BT /F1 12 Tf 20.2 800.4 Td (Bold title) Tj ET'
    + ' BT /F1 12 Tf 20 780 Td (Shadow) Tj ET BT /F1 12 Tf 20.6 780.6 Td (Shadow) Tj ET'
    + ' BT /F1 12 Tf 20 760 Td (No) Tj 40 0 Td (No) Tj ET',
  ]));
  expect(paragraphs).toEqual(['Bold title', 'Shadow', 'No No']);
});

it.each([
  ['같은 글꼴', '20 800 Td', '21 800 Td', 'F1'],
  ['다른 글꼴', '20 800 Td', '21 800 Td', 'F2'],
  ['회전한 글줄', '0 1 -1 0 300 20 Tm', '0 1 -1 0 300 21 Tm', 'F1'],
])('겹치지 않는 좁은 숫자를 덧그린 글로 지우지 않습니다 (%s)', async (_, first, second, font) => {
  // 가로 배율 12%에서 숫자 폭은 0.81pt 미만입니다. 1pt 간격이고 구간 표시로 두 글자가 분리됩니다.
  const stream = `BT /F1 12 Tf 12 Tz ${first} (1) Tj ET /P BMC BT /${font} 12 Tf 12 Tz ${second} (1) Tj ET EMC`;
  const result = await importText(pdf([stream], [helvetica, '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>']));
  expect(result.paragraphs).toEqual(['11']);
});

it('reports a structurally invalid PDF in Korean instead of passing through the engine message', async () => {
  const error = await importOffice(strToU8('%PDF-1.7\nbroken'), '손상.pdf').then(() => undefined, (problem: Error) => problem);
  expect(error?.message).toMatch(/PDF/);
  expect(error?.message).toMatch(/[가-힣]/);
  expect(error?.message).not.toMatch(/Invalid PDF structure/);
});

const interrupted = 'BT /F1 12 Tf 20 800 Td (Kept) Tj 0 -20 Td 123 TJ (Lost) Tj ET';
const missingFont = 'BT (Lost) Tj ET BT /F1 12 Tf 20 800 Td (Other) Tj ET';
const complete = 'BT /F1 12 Tf 20 800 Td (Complete) Tj ET';

it.each([
  [[interrupted], ['Kept']],
  [[missingFont], ['Other']],
  [[interrupted, missingFont], ['Kept', 'Other']],
])('PDF 일부만 복구되면 남은 글을 보존하고 한 번만 경고합니다 (%#)', async (pages, expected) => {
  const result = await importText(pdf(pages));
  expect(result.paragraphs).toEqual(expected);
  expect(result.warnings.filter(line => /PDF.*일부/.test(line))).toHaveLength(1);
});

it('다른 PDF의 복구 경고가 정상 문서로 넘어가지 않습니다', async () => {
  const warn = console.warn;
  const [normal, partial] = await Promise.all([importText(pdf([complete])), importText(pdf([interrupted]))]);
  expect(normal.warnings.join(' ')).not.toMatch(/PDF.*일부/);
  expect(partial.warnings.join(' ')).toMatch(/PDF.*일부/);
  expect(console.warn).toBe(warn);
});

it('같은 쪽의 압축이 손상된 두 번째 스트림이 빠졌을 때도 경고합니다', async () => {
  const bad = '<< /Length 6 /Filter /FlateDecode >>\nstream\nbroken\nendstream';
  const result = await importText(pdf([complete], [helvetica], [bad], '[5 0 R 6 0 R]'));
  expect(result.paragraphs).toEqual(['Complete']);
  expect(result.warnings.filter(line => /PDF.*일부/.test(line))).toHaveLength(1);
});

it('복구 불가능한 글꼴로 쓴 글이 빠지면 경고합니다', async () => {
  const font = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Differences [65 (bad)] >> >>';
  const result = await importText(pdf([complete + ' BT /F2 12 Tf 20 770 Td (Lost) Tj ET'], [helvetica, font]));
  expect(result.paragraphs).toEqual(['Complete']);
  expect(result.warnings.filter(line => /PDF.*일부/.test(line))).toHaveLength(1);
});

it('손상된 문자표를 무시하고 다른 글자를 가져오면 한 번 경고합니다', async () => {
  const font = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 7 0 R >>';
  const withMap = (parent: string) => {
    const map = `begincmap ${parent} 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <41> <03A9> endbfchar endcmap`;
    return importText(pdf([complete + ' BT /F2 12 Tf 20 700 Td (A) Tj ET'], [helvetica, font], [`<< /Length ${map.length} >>\nstream\n${map}\nendstream`]));
  };
  const normal = await withMap('');
  expect(normal.paragraphs).toEqual(['Complete', 'Ω']);
  expect(normal.warnings.join(' ')).not.toMatch(/PDF.*일부/);
  const recovered = await withMap('/BadMap usecmap');
  expect(recovered.paragraphs[0]).toBe('Complete');
  expect(recovered.warnings.filter(line => /PDF.*일부/.test(line))).toHaveLength(1);
});

it.each(['(Lost) " ET', '(Lost Tj ET'])('손상된 텍스트 명령이 생략되면 한 번 경고합니다 (%s)', async broken => {
  const result = await importText(pdf([complete + ' BT /F1 12 Tf 20 700 Td ' + broken]));
  expect(result.paragraphs).toEqual(['Complete']);
  expect(result.warnings.filter(line => /PDF.*일부/.test(line))).toHaveLength(1);
});
