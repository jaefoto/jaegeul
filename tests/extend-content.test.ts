// @vitest-environment node
import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { openHwpx, saveHwpx } from '../src/core/hwpx';
import { elements, parseXml } from '../src/core/xml';

const section = 'Contents/section0.xml';

it('글 사이에 놓인 표의 셀만 고쳐도 앞글과 뒷글 사이의 표 위치를 유지한다', () => {
  const files = unzipSync(new Uint8Array(readFileSync('samples/03-table.hwpx')));
  files[section] = strToU8(strFromU8(files[section])
    .replace('<hp:t></hp:t><hp:tbl ', '<hp:t>표 앞</hp:t><hp:tbl ')
    .replace('</hp:tbl>', '</hp:tbl><hp:t>표 뒤</hp:t>'));
  const doc = openHwpx(zipSync(files, { level: 0 }));
  const content = structuredClone(doc.content);
  const apple = content.content!.find(n => n.type === 'table')!.content![1]
    .content![0].content![0].content![0];
  expect(apple.text).toBe('사과');
  apple.text = '풋사과';

  const xml = strFromU8(unzipSync(saveHwpx(doc, content))[section]);
  const paragraphs = elements(parseXml(xml), 'p');
  expect(paragraphs).toHaveLength(2);
  const host = xml.slice(paragraphs[1].start, paragraphs[1].end);
  expect(host).toMatch(/표 앞[\s\S]*<hp:tbl [\s\S]*풋사과[\s\S]*<\/hp:tbl>[\s\S]*표 뒤/);
});
