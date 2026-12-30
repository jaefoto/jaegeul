import { readFileSync } from 'node:fs';
import { Editor } from '@tiptap/core';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { openHwpx, saveHwpx } from '../src/core/hwpx';
import { findTextMatches } from '../src/editor/document';
import { createEditorExtensions } from '../src/editor/extensions';
import { replaceMatches } from '../src/editor/replace';

function inlineTable() {
  const section = 'Contents/section0.xml';
  const files = unzipSync(new Uint8Array(readFileSync('samples/03-table.hwpx')));
  files[section] = strToU8(strFromU8(files[section])
    .replace('<hp:t></hp:t><hp:tbl ', '<hp:t>문서 사</hp:t><hp:tbl ')
    .replace('</hp:tbl>', '</hp:tbl><hp:t>과 끝</hp:t>'));
  const source = openHwpx(zipSync(files, { level: 0 }));
  return { source, section, editor: new Editor({ extensions: createEditorExtensions(), content: source.content }) };
}

it('전체 바꾸기는 글자처럼 놓인 표 양쪽을 잇지 않고 셀 안에서만 일치한 낱말을 바꾼다', () => {
  const { source, section, editor } = inlineTable();
  try {
    expect(saveHwpx(source, editor.getJSON())).toBe(source.source);
    expect(findTextMatches(editor.state.doc, '문서 사')).toHaveLength(1);
    expect(findTextMatches(editor.state.doc, '과 끝')).toHaveLength(1);
    expect(replaceMatches(editor, '사과', '포도', true)).toBe(1);
    const saved = strFromU8(unzipSync(saveHwpx(source, editor.getJSON()))[section]);
    expect(saved).toMatch(/문서 사[\s\S]*<hp:tbl [\s\S]*포도[\s\S]*<\/hp:tbl>[\s\S]*과 끝/);
    expect(saved).not.toContain('사과');
  } finally {
    editor.destroy();
  }
});

it('전체 바꾸기 후 다시 열어도 누름틀 양끝과 책갈피가 각 문단의 제자리에 남는다', () => {
  const section = 'Contents/section0.xml';
  const files = unzipSync(new Uint8Array(readFileSync('samples/06-inline-controls.hwpx')));
  const begin = '<hp:ctrl><hp:fieldBegin id="71" type="CLICK_HERE" name="이름"/></hp:ctrl>';
  const end = '<hp:ctrl><hp:fieldEnd beginIDRef="71"/></hp:ctrl>';
  const bookmark = '<hp:ctrl><hp:bookmark name="HANCRAFT_BOOKMARK_SENTINEL"/></hp:ctrl>';
  files[section] = strToU8(strFromU8(files[section])
    .replace('<hp:t>책갈피 앞</hp:t>', '<hp:t>사과</hp:t>' + begin + '<hp:t>사과</hp:t>' + end + '<hp:t>사과</hp:t>')
    .replace(bookmark, bookmark + '<hp:t>사과</hp:t>')
    .replace('탭 앞', '사과'));
  const source = openHwpx(zipSync(files, { level: 0 }));
  const editor = new Editor({ extensions: createEditorExtensions(), content: source.content });
  try {
    expect(replaceMatches(editor, '과사', '', true)).toBe(0);
    expect(replaceMatches(editor, '사과', '귤', true)).toBe(5);
    const saved = saveHwpx(source, editor.getJSON());
    const xml = strFromU8(unzipSync(saved)[section]);
    for (const control of [begin, end, bookmark]) expect(xml.split(control)).toHaveLength(2);
    const paragraphs = openHwpx(saved).content.content!;
    expect(paragraphs[0].content!.map(n => n.text ?? n.attrs?.label))
      .toEqual(['귤', '누름틀', '귤', '필드 끝', '귤', '책갈피', '귤']);
    expect(paragraphs[1].content![0].text).toBe('귤\t탭 뒤');
  } finally {
    editor.destroy();
  }
});

it.each([
  ['다른 문단', '과 끝', '과일 수량표', '과일 수량표과'],
  ['표 앞', '과 끝', '문서', '문서과 사'],
  ['표 뒤', '문서 사', '과 끝', '과 끝문'],
])('%s에 붙인 글자를 앞뒤 본문과 함께 찾고 바꾼다', (_, copied, destination, query) => {
  const { editor, source } = inlineTable();
  try {
    const doc = editor.state.doc;
    const { from } = findTextMatches(doc, copied)[0];
    const { to } = findTextMatches(doc, destination)[0];
    editor.commands.setTextSelection({ from, to: from + 1 });
    const { dom } = editor.view.serializeForClipboard(editor.state.selection.content());
    editor.commands.setTextSelection(to);
    expect(editor.view.pasteHTML(dom.innerHTML, new Event('paste') as ClipboardEvent)).toBe(true);
    expect(editor.state.doc.textContent).toContain(query);
    expect(findTextMatches(editor.state.doc, '사과')).toHaveLength(1); // Only the cell, never across the table.
    expect.soft(findTextMatches(editor.state.doc, query)).toHaveLength(1);
    expect(replaceMatches(editor, query, '수정', true)).toBe(1);
    expect(openHwpx(saveHwpx(source, editor.getJSON())).content.content!.some(
      node => node.type === 'paragraph' && node.content?.some(text => text.text?.includes('수정')),
    )).toBe(true);
  } finally { editor.destroy(); }
});

it('다른 문단으로 옮긴 원본 조각의 표 위치 정보는 찾기를 끊지 않는다', () => {
  const { editor } = inlineTable();
  try {
    const doc = editor.state.doc;
    const { from } = findTextMatches(doc, '과 끝')[0];
    const { to } = findTextMatches(doc, '과일 수량표')[0];
    editor.view.dispatch(editor.state.tr.replace(to, to, doc.slice(from, from + 1)));
    expect(editor.state.doc.child(0).textContent).toBe('과일 수량표과');
    expect(findTextMatches(editor.state.doc, '과일 수량표과')).toHaveLength(1);
    expect(replaceMatches(editor, '수량표과', '개수', false)).toBe(1);
    expect(editor.state.doc.child(0).textContent).toBe('과일 개수');
  } finally { editor.destroy(); }
});

it.each(['여러 문단을', '문단과 표를'])('%s 표 앞에 붙이면 보이는 낱말만 찾는다', kind => {
  const { editor: source } = inlineTable();
  const { editor } = inlineTable();
  try {
    const { from } = findTextMatches(source.state.doc, '과 끝')[0];
    if (kind === '여러 문단을') {
      source.commands.setTextSelection(from + 1);
      source.commands.enter();
    }
    const to = kind === '여러 문단을' ? from + 5 : source.state.doc.content.size;
    source.commands.setTextSelection({ from, to });
    const slice = source.state.selection.content();
    expect(slice.content.childCount).toBe(2);
    const { dom } = source.view.serializeForClipboard(slice);
    editor.commands.setTextSelection(findTextMatches(editor.state.doc, '문서')[0].to);
    expect(editor.view.pasteHTML(dom.innerHTML, new Event('paste') as ClipboardEvent)).toBe(true);
    expect(editor.state.doc.child(1).textContent).toContain('문서과');
    expect.soft(findTextMatches(editor.state.doc, '문서과')).toHaveLength(1);
    if (kind === '여러 문단을') {
      expect(findTextMatches(editor.state.doc, '사과')).toHaveLength(1);
      expect(findTextMatches(editor.state.doc, '끝 사')).toHaveLength(1);
    }
  } finally { source.destroy(); editor.destroy(); }
});

it('표를 가로지른 선택을 바꿀 때 양끝은 각각 붙는 자리를 따르고 가운데 문단은 유지한다', () => {
  const { editor } = inlineTable();
  try {
    const doc = editor.state.doc;
    editor.commands.setTextSelection({
      from: findTextMatches(doc, '문서')[0].to,
      to: findTextMatches(doc, '과 끝')[0].to - 1,
    });
    const html = ['가', '나', '다'].map((text, i) =>
      `<p><span data-hwpx-char="본래" data-hwpx-table-segment="${i + 2}">${text}</span></p>`,
    ).join('');
    expect(editor.view.pasteHTML(html, new Event('paste') as ClipboardEvent)).toBe(true);
    const segments: unknown[] = [];
    editor.state.doc.descendants(node => {
      const mark = node.marks.find(m => m.type.name === 'hwpxChar' && m.attrs.ref === '본래');
      if (mark) segments.push(mark.attrs.tableSegment);
    });
    expect(segments).toEqual([null, 3, 1]);
  } finally { editor.destroy(); }
});
