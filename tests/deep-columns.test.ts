// @vitest-environment node
import type { JSONContent } from '@tiptap/core';
import { strToU8, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { importOffice } from '../src/core/office-import';
import { openHwpx } from '../src/core/hwpx';

const cell = (value: string, properties = '') =>
  `<w:tc><w:tcPr>${properties}</w:tcPr><w:p><w:r><w:t>${value}</w:t></w:r></w:p></w:tc>`;
const row = (cells: string, properties = '') => `<w:tr><w:trPr>${properties}</w:trPr>${cells}</w:tr>`;
const text = (node: JSONContent): string => node.text ?? (node.content ?? []).map(text).join('');

async function readTable(rows: string) {
  const bytes = zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    'word/document.xml': strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body><w:tbl><w:tblGrid><w:gridCol/><w:gridCol/><w:gridCol/></w:tblGrid>${rows}</w:tbl></w:body>
    </w:document>`),
  });
  const converted = await importOffice(bytes, '입출금.docx');
  const table = openHwpx(converted.bytes).content.content!.find(n => n.type === 'table')!;
  return table.content!.map(tr => tr.content!);
}

it('keeps amounts in their own column when adjacent DOCX rows omit opposite edges', async () => {
  const rows = await readTable(
    row(cell('입금') + cell('잔액'), '<w:gridBefore w:val="1"/>') +
    row(cell('급여') + cell('500'), '<w:gridAfter w:val="1"/>'),
  );
  expect(rows.map(cells => cells.map(text))).toEqual([['', '입금', '잔액'], ['급여', '500', '']]);
});

it('uses the original DOCX grid position for a vertical merge after an omitted column', async () => {
  const rows = await readTable(
    row(cell('1일') + cell('송금', '<w:vMerge w:val="restart"/>') + cell('50')) +
    row(cell('', '<w:vMerge/>') + cell('70'), '<w:gridBefore w:val="1"/>'),
  );
  expect(rows.map(cells => cells.map(text))).toEqual([['1일', '송금', '50'], ['', '70']]);
  expect(rows[0][1].attrs?.rowspan).toBe(2);
});
