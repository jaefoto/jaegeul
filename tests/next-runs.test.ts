import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { Editor } from '@tiptap/core';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { openHwpx, saveHwpx } from '../src/core/hwpx';
import { elements, isElement, localName, parseXml } from '../src/core/xml';
import { findTextMatches } from '../src/editor/document';
import { createEditorExtensions } from '../src/editor/extensions';

const section = 'Contents/section0.xml';
const note = '<hp:ctrl><hp:endNote number="1" suffixChar="41" instId="77"><hp:subList id=""><hp:p id="77" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>미주 본문</hp:t></hp:run></hp:p></hp:subList></hp:endNote></hp:ctrl>';
function fixture() {
  const files = unzipSync(new Uint8Array(readFileSync('samples/03-table.hwpx')));
  files[section] = strToU8(strFromU8(files[section])
    .replace('<hp:t></hp:t><hp:tbl', '<hp:t>도입</hp:t><hp:t>앞 설명</hp:t><hp:tbl')
    .replace('</hp:tbl>', '</hp:tbl></hp:run><hp:run charPrIDRef="0"><hp:t>뒤 설명</hp:t>' + note + '<hp:t>끝</hp:t>'));
  return zipSync(files);
}

// Only direct text belongs to this paragraph. A table or a note can have its own paragraphs.
function inspect(bytes: Uint8Array, index: number) {
  const xml = strFromU8(unzipSync(bytes)[section]);
  const paragraphs = elements(parseXml(xml), 'p');
  const parts = elements(paragraphs[index], 'run').flatMap(run => elements(run)).map(el => {
    const name = localName(el.name);
    if (name === 't') return el.children.map(c => isElement(c) ? c.name : c.text).join('');
    if (name === 'tbl') return '[표]';
    return createHash('sha256').update(xml.slice(el.start, el.end)).digest('hex');
  });
  return { count: paragraphs.length, parts };
}

it.each(['도입', '앞 설명', '뒤 설명'])('편집기에서 합쳐진 본문 중 %s만 바꿔도 표와 미주 위치를 지킨다', word => {
  const bytes = fixture();
  const document = openHwpx(bytes);
  const editor = new Editor({ extensions: createEditorExtensions(), content: document.content });
  try {
    expect(saveHwpx(document, editor.getJSON())).toEqual(bytes);
    const matches = findTextMatches(editor.state.doc, word);
    expect(matches).toHaveLength(1);
    editor.view.dispatch(editor.state.tr.insertText('수정<&>', matches[0].from + 1));
    const saved = saveHwpx(document, editor.getJSON());
    const result = inspect(bytes, 1);
    expect(result.parts).toContain('[표]');
    const replacement = word.slice(0, 1) + '수정<&>' + word.slice(1);
    result.parts[result.parts.indexOf(word)] = replacement;
    const body = openHwpx(saved).content.content![1].content!.map(node => node.text).join('');
    expect(body).toBe('도입앞 설명뒤 설명끝'.replace(word, replacement));
    expect(inspect(saved, 1)).toEqual(result);
    expect(strFromU8(unzipSync(saved)[section])).toContain(note);
  } finally { editor.destroy(); }
});

const { JAEGEUL_CORPUS_LIST: list, JAEGEUL_SAMPLES: samples } = process.env;
if (list && samples) {
  const rows = readFileSync(list, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
  it.each([['0014', 258], ['0975', 1]] as const)(
    '%s 표 뒤 본문의 끝에 글자를 추가한 위치를 보존한다', (id, index) => {
      const row = rows.find(r => r.id === id);
      const file = resolve(samples, row.path);
      expect(file.startsWith(resolve(samples) + sep)).toBe(true);
      const bytes = new Uint8Array(readFileSync(file));
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(row.src);
      const document = openHwpx(bytes);
      const edit = structuredClone(document.content);
      const host = edit.content!.find(p => p.attrs?.hwpxId?.endsWith(':s0.p' + index))!;
      const text = host.content!.at(-1)!;
      const result = inspect(bytes, index);
      const at = result.parts.lastIndexOf('[표]');
      expect(at).toBeGreaterThan(0);
      const body = host.content!.map(node => node.text).join('');
      expect(body.endsWith(result.parts[at - 1] + result.parts[at + 1])).toBe(true);
      text.text += '검사';
      result.parts[at + 1] += '검사';
      expect(inspect(saveHwpx(document, edit), index)).toEqual(result);
    }, 60000,
  );
}
