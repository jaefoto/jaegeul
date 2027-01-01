// @vitest-environment node
import { expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import type { JSONContent } from '@tiptap/core';
import { importOffice } from '../src/core/office-import';
import { openHwpx } from '../src/core/hwpx';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const TYPES = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
const docx = (body: string) => zipSync({
  '[Content_Types].xml': strToU8(TYPES),
  'word/document.xml': strToU8(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`),
});
const allText = (node: JSONContent): string => node.type === 'text' ? node.text! : node.type === 'hardBreak' ? '\n' : (node.content ?? []).map(allText).join(node.type === 'doc' ? '\n' : '');
const texts = (node: JSONContent): JSONContent[] => node.type === 'text' ? [node] : (node.content ?? []).flatMap(texts);
const run = (font: string, code: string, rFonts = '') => `<w:r>${rFonts && `<w:rPr><w:rFonts w:ascii="${rFonts}" w:hAnsi="${rFonts}"/></w:rPr>`}<w:sym w:font="${font}" w:char="${code}"/></w:r>`;
const para = (inner: string) => `<w:p><w:r><w:t xml:space="preserve">값 </w:t></w:r>${inner}<w:r><w:t xml:space="preserve"> 끝</w:t></w:r></w:p>`;

// A w:sym character has no text of its own: its meaning comes from the symbol
// font's code. Symbol codes have Unicode characters; a Wingdings character
// stays the code that Word and 한글 keep for it, in the Wingdings font.
it('imports Symbol-font characters as their Unicode characters', async () => {
  const result = await importOffice(docx(para(run('Symbol', 'F061') + run('Symbol', 'F0B4', 'Symbol') + run('Symbol', 'B3') + run('Symbol', '0044'))), '기호.docx');
  const doc = openHwpx(result.bytes).content;
  expect(allText(doc)).toBe('값 α×≥Δ 끝');
  expect(texts(doc).filter(t => /[α×≥Δ]/.test(t.text!)).every(t => !JSON.stringify(t.marks ?? []).includes('Symbol'))).toBe(true);
  expect(result.warnings.filter(line => /기호 글꼴/.test(line))).toHaveLength(0);
});

it('imports Wingdings characters in the Wingdings font', async () => {
  const result = await importOffice(docx(para(run('Wingdings', 'F0FC'))), '기호.docx');
  const doc = openHwpx(result.bytes).content;
  expect(allText(doc)).toBe('값 \uf0fc 끝');
  const mark = texts(doc).find(t => t.text === '\uf0fc')!.marks!.find(m => m.type === 'textStyle');
  expect(mark?.attrs?.fontFamily).toBe('Wingdings');
  expect(result.warnings.filter(line => /기호 글꼴/.test(line))).toHaveLength(0);
});

it('still warns about symbol-font characters that it cannot convert', async () => {
  // Wingdings 2 has no published Unicode table here, and a bracket piece has no Unicode character.
  const result = await importOffice(docx(para(run('Wingdings 2', 'F0A3') + run('Symbol', 'F0E6'))), '기호.docx');
  expect(allText(openHwpx(result.bytes).content)).toBe('값  끝');
  expect(result.warnings.filter(line => /기호 글꼴/.test(line))).toHaveLength(1);
});

it('기호만 있는 DOCX도 열고 지원하지 않는 글꼴만 한 번 알립니다', async () => {
  const source = run('Symbol', 'F061') + run('Wingdings', 'FC') + run('Webdings', 'F061') + run('Symbol', '94');
  const result = await importOffice(docx('<w:p>' + source + '</w:p>'), '기호.docx');
  expect(allText(openHwpx(result.bytes).content)).toBe('α\uf0fc');
  expect(result.warnings.filter(line => /기호 글꼴/.test(line))).toHaveLength(1);
});
