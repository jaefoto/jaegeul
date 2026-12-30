// @vitest-environment node
import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import * as CFB from 'cfb';
import { zipSync, unzipSync, strToU8, strFromU8, deflateSync } from 'fflate';
import { restoreHwpSourceFormats } from '../src/core/hwp-source-format';

const record = (tag: number, level: number, data: Uint8Array) => {
  const bytes = new Uint8Array(data.length + 4); new DataView(bytes.buffer).setUint32(0, data.length << 20 | level << 10 | tag, true); bytes.set(data, 4); return bytes;
};
const source = (records: Uint8Array[]) => {
  const cfb = CFB.read(readFileSync('tests/fixtures/hwp/10-import.hwp'), { type: 'buffer' });
  CFB.find(cfb, '/FileHeader')!.content[36] |= 1;
  const stream = new Uint8Array(records.reduce((n, b) => n + b.length, 0)); let at = 0;
  for (const rec of records) { stream.set(rec, at); at += rec.length; }
  CFB.utils.cfb_add(cfb, '/BodyText/Section0', deflateSync(stream));
  CFB.utils.cfb_add(cfb, '/DocInfo', deflateSync(new Uint8Array(4)));
  return new Uint8Array(CFB.write(cfb, { type: 'buffer' }));
};

it('HWP object dimensions replace converter pixel sizes while retaining image bytes and source', () => {
  const header = new Uint8Array(44), h = new DataView(header.buffer);
  h.setUint32(0, 0x67736f20, true); h.setUint32(4, 1, true); h.setUint32(16, 4203, true); h.setUint32(20, 1320, true);
  const picture = new Uint8Array(73); new DataView(picture.buffer).setUint16(71, 1, true);
  const bytes = source([record(71, 1, header), record(85, 2, picture)]), before = bytes.slice();
  const files = unzipSync(readFileSync('samples/01-korean.hwpx'));
  files['BinData/image1.bmp'] = new Uint8Array([66, 77, 1, 2, 3]);
  files['Contents/section0.xml'] = strToU8(strFromU8(files['Contents/section0.xml']).replace('</hp:run>', '<hp:pic><hp:curSz width="13575" height="4275"/><hc:img binaryItemIDRef="image1"/><hp:sz width="13575" height="4275"/><hp:pos treatAsChar="1"/></hp:pic></hp:run>'));
  const restored = unzipSync(restoreHwpSourceFormats(bytes, zipSync(files), []));
  const section = strFromU8(restored['Contents/section0.xml']);
  expect(section).toContain('<hp:sz width="4203" height="1320"/>');
  expect(section).toContain('<hp:curSz width="4203" height="1320"/>');
  expect(restored['BinData/image1.bmp']).toEqual(files['BinData/image1.bmp']); expect(bytes).toEqual(before);
});

it('HWP overall table borderFill maps to the converted definition only when table structure matches', () => {
  const table = new Uint8Array(28), t = new DataView(table.buffer);
  t.setUint16(4, 3, true); t.setUint16(6, 2, true); t.setUint16(24, 54, true);
  const bytes = source([record(77, 2, table)]), files = unzipSync(readFileSync('samples/03-table.hwpx'));
  const converted = zipSync(files), warnings: string[] = [];
  const section = strFromU8(unzipSync(restoreHwpSourceFormats(bytes, converted, warnings))['Contents/section0.xml']);
  expect(section).toMatch(/<hp:tbl\b[^>]*borderFillIDRef="56"/); expect(warnings).toEqual([]);
  t.setUint16(4, 4, true);
  const mismatchedWarnings: string[] = [];
  expect(restoreHwpSourceFormats(source([record(77, 2, table)]), converted, mismatchedWarnings)).toEqual(converted);
  expect(mismatchedWarnings.join(' ')).toContain('표');
});
