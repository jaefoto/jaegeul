// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { openHwpx, saveHwpx } from '../src/core/hwpx';
import { elements, localName, parseXml } from '../src/core/xml';

const section = 'Contents/section0.xml';
const sample = (name: string) => unzipSync(new Uint8Array(readFileSync('samples/' + name)));
const control = (name: string) => {
  const attrs = name === 'header' || name === 'footer' ? 'id="1" applyPageType="BOTH"' : 'number="1" suffixChar="41" instId="77"';
  return `<hp:ctrl><hp:${name} ${attrs}><hp:subList id=""><hp:p id="91" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>보존할 ${name}</hp:t></hp:run></hp:p></hp:subList></hp:${name}></hp:ctrl>`;
};

it('둘째 구역의 몸글만 바꿔도 머리말·꼬리말·각주·미주와 첫 구역을 보존한다', () => {
  const files = sample('08-two-sections.hwpx');
  const second = 'Contents/section1.xml';
  const notes = ['header', 'footer', 'footNote', 'endNote'].map(control);
  files[second] = strToU8(strFromU8(files[second]).replace('</hp:run>', notes.join('') + '</hp:run>'));
  const doc = openHwpx(zipSync(files));
  const edit = structuredClone(doc.content);
  edit.content!.at(-1)!.content![0].text += ' 수정';
  const saved = unzipSync(saveHwpx(doc, edit));
  expect(saved[section]).toEqual(files[section]);
  expect(strFromU8(saved[second])).toContain(' 수정');
  for (const note of notes) expect(strFromU8(saved[second]).split(note)).toHaveLength(2);
});

// Compare direct run children only. Text inside tables and notes is not body text.
function inspect(bytes: Uint8Array, para: number) {
  const xml = strFromU8(unzipSync(bytes)[section]);
  const paragraphs = elements(parseXml(xml), 'p');
  const parts = elements(paragraphs[para], 'run').flatMap(run => elements(run));
  const order = parts.filter(el => localName(el.name) !== 't' || el.children.length)
    .map(el => localName(el.name) === 'ctrl' ? localName(elements(el)[0].name) : localName(el.name));
  const controls = parts.filter(el => localName(el.name) === 'ctrl')
    .map(el => createHash('sha256').update(xml.slice(el.start, el.end)).digest('hex'));
  return { count: paragraphs.length, order, controls };
}

function checkMixed(bytes: Uint8Array, para: number) {
  const before = inspect(bytes, para);
  expect(before.order).toContain('tbl');
  expect(before.order.some(tag => ['header', 'footNote', 'endNote'].includes(tag))).toBe(true);
  const doc = openHwpx(bytes);
  const edit = structuredClone(doc.content);
  const host = edit.content!.find(p => p.attrs?.hwpxId?.endsWith(`:s0.p${para}`))!;
  const text = host.content!.find(item => item.type === 'text')!;
  text.text += ' <수정&확인>';
  const saved = saveHwpx(doc, edit);
  const reopened = openHwpx(saved);
  const revised = reopened.content.content!.find(p => p.attrs?.hwpxId?.endsWith(`:s0.p${para}`))!;
  expect(revised.content!.some(c => c.text === text.text)).toBe(true);
  expect(inspect(saved, para)).toEqual(before);
}

function mixedDocument() {
  const files = sample('03-table.hwpx');
  files[section] = strToU8(strFromU8(files[section]).replace('</hp:tbl>',
    '</hp:tbl><hp:t>표 설명</hp:t>' + control('endNote') + '<hp:t>뒷글</hp:t>'));
  return zipSync(files);
}

it('몸글을 고쳐도 그 앞의 표와 뒤의 미주가 같은 문단에서 순서를 유지한다', () => {
  checkMixed(mixedDocument(), 1);
});

it('몸글과 셀을 함께 고쳐도 두 편집을 모두 저장하고 미주를 유지한다', () => {
  const bytes = mixedDocument();
  const doc = openHwpx(bytes);
  const edit = structuredClone(doc.content);
  edit.content![1].content![0].text = '새 표 설명';
  const table = edit.content!.find(n => n.type === 'table')!;
  table.content![1].content![0].content![0].content![0].text = '풋사과';
  const saved = saveHwpx(doc, edit);
  const xml = strFromU8(unzipSync(saved)[section]);
  expect(xml).toContain('풋사과');
  expect(xml).toContain('새 표 설명');
  expect(inspect(saved, 1)).toEqual(inspect(bytes, 1));
});

it('몸글에 적용한 굵은 글씨를 단순 문자열 변경으로 처리하지 않는다', () => {
  const doc = openHwpx(mixedDocument());
  const edit = structuredClone(doc.content);
  const text = edit.content![1].content![0];
  text.text = '새 표 설명';
  text.marks = [...text.marks ?? [], { type: 'bold' }];
  const saved = saveHwpx(doc, edit);
  const reopened = openHwpx(saved);
  const revised = reopened.content.content![1].content!.find(c => c.text === text.text);
  expect(revised?.marks?.some(m => m.type === 'bold')).toBe(true);
  expect(strFromU8(unzipSync(saved)[section])).toContain(control('endNote'));
});

const { JAEGEUL_CORPUS_LIST: list, JAEGEUL_SAMPLES: samples } = process.env;
if (list && samples) {
  const rows = readFileSync(list, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
  it.each([['0026', 574], ['0217', 0], ['0218', 0], ['1017', 1030]] as const)(
    '%s 표가 있는 문단에서 몸글을 고쳐도 주석 및 머리말 순서를 보존한다', (id, para) => {
      const row = rows.find(r => r.id === id);
      const file = resolve(samples, row.path);
      expect(file.startsWith(resolve(samples) + sep)).toBe(true);
      const bytes = readFileSync(file);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(row.src);
      checkMixed(bytes, para);
    }, 60000,
  );
}
