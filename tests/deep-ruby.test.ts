// @vitest-environment node
import type { JSONContent } from '@tiptap/core';
import { strToU8, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { openHwpx } from '../src/core/hwpx';
import { importOffice } from '../src/core/office-import';

const text = (node: JSONContent): string => node.text ?? (node.content ?? []).map(text).join('');
const run = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const ruby = `<w:r><w:ruby>
  <w:rubyPr><w:rubyAlign w:val="center"/><w:hps w:val="10"/><w:hpsRaise w:val="22"/><w:hpsBaseText w:val="20"/><w:lid w:val="ko-KR"/></w:rubyPr>
  <w:rt>${run('서울')}</w:rt>
  <w:rubyBase>${run('首')}${run('爾')}</w:rubyBase>
</w:ruby></w:r>`;

it.each([
  ['plain', run('도착지 首爾역'), '도착지 首爾역'],
  ['inline', run('도착지 ') + ruby + run('역'), '도착지 首爾역'],
  ['only', ruby, '首爾'],
])('preserves the DOCX base text exactly once on HWPX reopen (%s)', async (kind, content, expected) => {
  const bytes = zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    'word/document.xml': strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${content}</w:p></w:body></w:document>`),
  });
  const result = await importOffice(bytes, '도착지.docx');
  expect(text(openHwpx(result.bytes).content)).toBe(expected);
  if (kind !== 'plain') expect(result.warnings.join(' ')).toMatch(/덧말|루비|발음/);
});
