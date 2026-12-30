// @vitest-environment node
import { expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import type { JSONContent } from '@tiptap/core';
import { importOffice } from '../src/core/office-import';
import { openHwpx } from '../src/core/hwpx';

const text = (node: JSONContent): string => node.text ?? (node.content ?? []).map(text).join('');

it.each(['plain', 'row', 'cell'])('keeps DOCX table values in order through HWPX conversion (%s)', async kind => {
  const paragraph = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
  const cell = (value: string) => `<w:tc>${paragraph(value)}</w:tc>`;
  const control = (level: string, body: string) => kind === level
    ? `<w:sdt><w:sdtPr><w:alias w:val="금액"/></w:sdtPr><w:sdtContent>${body}</w:sdtContent></w:sdt>`
    : body;
  const header = `<w:tr>${cell('품명')}${cell('단가')}</w:tr>`;
  const row = control('row', `<w:tr>${cell('연필')}${control('cell', cell('500'))}</w:tr>`);
  const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>${header}${row}</w:tbl>`;
  const bytes = zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    'word/document.xml': strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph('견적서')}${table}</w:body></w:document>`),
  });
  const result = await importOffice(bytes, '견적서.docx');
  const opened = openHwpx(result.bytes).content;
  const rows = opened.content!.find(node => node.type === 'table')!.content!;
  expect(rows.map(row => row.content!.map(text))).toEqual([['품명', '단가'], ['연필', '500']]);
});
