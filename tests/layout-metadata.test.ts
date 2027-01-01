import { readFileSync, readdirSync } from 'node:fs';
import { Editor, type JSONContent } from '@tiptap/core';
import { afterEach, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { openHwpx, saveHwpx } from '../src/core/hwpx';
import { createEditorExtensions } from '../src/editor/extensions';

const bytes = (name: string) => new Uint8Array(readFileSync(`samples/${name}`));
const nodes = (n: JSONContent): JSONContent[] => [n, ...(n.content ?? []).flatMap(nodes)];
let editor: Editor | undefined;
afterEach(() => editor?.destroy());

it('exposes the source default font, size and colour independently of relative text marks', () => {
  const files = unzipSync(bytes('01-korean.hwpx'));
  files['Contents/header.xml'] = strToU8(strFromU8(files['Contents/header.xml']).replace(/height="\d+"/, 'height="1700"').replace(/textColor="[^"]+"/, 'textColor="#123456"'));
  const document = openHwpx(zipSync(files));
  expect(document.content.attrs?.hwpxDefaultStyle).toEqual({ fontFamily: 'Arial', fontSize: 17, color: '#123456', fontSpace: false });
  expect(document.fonts).toContain('Arial');
  expect(document.styles).toContainEqual({ id: '0', name: '기본' });
  editor = new Editor({ extensions: createEditorExtensions(), content: document.content });
  expect(editor.getJSON().attrs?.hwpxDefaultStyle).toEqual(document.content.attrs?.hwpxDefaultStyle);
  expect(saveHwpx(document, editor.getJSON())).toEqual(document.source);
});

it.each([['1', true], ['true', true], ['0', false], ['false', false]] as const)('distinguishes the source space policy %s from the font-native space policy', (raw, expected) => {
  const files = unzipSync(bytes('01-korean.hwpx'));
  files['Contents/header.xml'] = strToU8(strFromU8(files['Contents/header.xml']).replace('useFontSpace="0"', `useFontSpace="${raw}"`));
  const document = openHwpx(zipSync(files));
  expect(document.content.attrs?.hwpxDefaultStyle.fontSpace).toBe(expected);
  expect(nodes(document.content).find(n => n.type === 'text')?.marks?.find(m => m.type === 'hwpxChar')?.attrs?.fontSpace).toBe(expected);
  editor = new Editor({ extensions: createEditorExtensions(), content: document.content });
  editor.commands.setContent(editor.getHTML());
  expect(nodes(editor.getJSON()).find(n => n.type === 'text')?.marks?.find(m => m.type === 'hwpxChar')?.attrs?.fontSpace).toBe(expected);
  expect(saveHwpx(document, editor.getJSON())).toEqual(document.source);
});

it('exposes every physical section and its true default tab interval', () => {
  const files = unzipSync(bytes('08-two-sections.hwpx'));
  files['Contents/section1.xml'] = strToU8(strFromU8(files['Contents/section1.xml']).replace('tabStopVal="4000"', 'tabStopVal="2000"').replace('landscape="WIDELY"', 'landscape="NARROWLY"'));
  const document = openHwpx(zipSync(files));
  expect(document.content.attrs?.hwpxSections).toMatchObject([
    { id: 's0', defaultTabStop: 40, pageSettings: { width: 210, height: 297 } },
    { id: 's1', defaultTabStop: 20, pageSettings: { width: 297, height: 210 } },
  ]);
  expect(document.content.content?.filter(n => n.type === 'paragraph').map(n => n.attrs?.hwpxTabStop)).toEqual([40, 20]);
});

it('carries source table/cell geometry and inherited margins through the editor and HTML clipboard', () => {
  const document = openHwpx(bytes('03-table.hwpx'));
  const table = nodes(document.content).find(n => n.type === 'table')!;
  expect(table.attrs?.hwpxTableLayout.width).toBeGreaterThan(0);
  const cell = table.content![0].content![0];
  expect(cell.attrs?.hwpxCellLayout).toMatchObject({ width: 24095 / 75, height: 2400 / 75, verticalAlign: 'middle', paddingTop: 4, paddingBottom: 4 });
  editor = new Editor({ extensions: createEditorExtensions(), content: document.content });
  expect(nodes(editor.getJSON()).find(n => n.type === 'table')?.attrs?.hwpxTableLayout).toEqual(table.attrs?.hwpxTableLayout);
  const html = editor.getHTML();
  editor.commands.setContent(html);
  expect(nodes(editor.getJSON()).find(n => n.type === 'tableCell')?.attrs?.hwpxCellLayout).toEqual(cell.attrs?.hwpxCellLayout);
});

it('keeps all source table outer margins in display metadata and through the HTML clipboard', () => {
  const files = unzipSync(bytes('03-table.hwpx'));
  files['Contents/section0.xml'] = strToU8(strFromU8(files['Contents/section0.xml']).replace(/<hp:outMargin[^>]*\/>/, '<hp:outMargin left="300" right="450" top="150" bottom="600"/>'));
  const document = openHwpx(zipSync(files));
  const table = nodes(document.content).find(n => n.type === 'table')!;
  expect(table.attrs?.hwpxTableLayout).toMatchObject({ marginLeft: 4, marginRight: 6, marginTop: 2, marginBottom: 8 });
  editor = new Editor({ extensions: createEditorExtensions(), content: document.content });
  expect(saveHwpx(document, editor.getJSON())).toEqual(document.source);
  editor.commands.setContent(editor.getHTML());
  expect(nodes(editor.getJSON()).find(n => n.type === 'table')?.attrs?.hwpxTableLayout).toEqual(table.attrs?.hwpxTableLayout);
});

it('exposes actual cell border width, colour and line type without changing source bytes', () => {
  const files = unzipSync(bytes('03-table.hwpx'));
  files['Contents/header.xml'] = strToU8(strFromU8(files['Contents/header.xml']).replace('leftBorder type="SOLID"', 'leftBorder type="NONE"'));
  const document = openHwpx(zipSync(files));
  const cell = nodes(document.content).find(n => n.type === 'tableCell')!;
  expect(cell.attrs?.hwpxCellLayout).toMatchObject({ borderLeftWidth: 0, borderTopStyle: 'solid', borderTopColor: '#B8C5D1' });
  expect(cell.attrs?.hwpxCellLayout.borderTopWidth).toBeCloseTo(0.12 * 96 / 25.4);
  editor = new Editor({ extensions: createEditorExtensions(), content: document.content });
  expect(saveHwpx(document, editor.getJSON())).toEqual(document.source);
});

it.each([
  ['DASH', 'dotted'], ['DOT', 'dashed'], ['CIRCLE', 'dotted'],
  ['DASH_DOT', 'dashed'], ['DASH_DOT_DOT', 'dashed'], ['LONG_DASH', 'dashed'],
  ['DOUBLE', 'double'], ['DOUBLE_SLIM', 'double'], ['SLIM_THICK', 'double'],
  ['THICK_SLIM', 'double'], ['SLIM_THICK_SLIM', 'double'], ['DOUBLE_WAVE', 'double'],
  ['THICK3D', 'ridge'], ['THICKREV3D', 'groove'], ['3D', 'outset'], ['REV3D', 'inset'],
  ['SOLID', 'solid'], ['UNKNOWN', 'solid'],
] as const)('%s 표 테두리의 편집 화면 표시와 원본 바이트를 확인합니다', (type, style) => {
  const files = unzipSync(bytes('03-table.hwpx'));
  files['Contents/header.xml'] = strToU8(strFromU8(files['Contents/header.xml']).replaceAll('topBorder type="SOLID"', `topBorder type="${type}"`));
  const document = openHwpx(zipSync(files));
  const cell = nodes(document.content).find(n => n.type === 'tableCell')!;
  expect(cell.attrs?.hwpxCellLayout).toMatchObject({ borderTopStyle: style });
  editor = new Editor({ extensions: createEditorExtensions(), content: document.content });
  const css = editor.view.dom.querySelector('td')!.style.getPropertyValue('--hwpx-border-top');
  expect(css.split(' ')).toContain(style);
  expect(saveHwpx(document, editor.getJSON())).toEqual(document.source);
});

it.each(readdirSync('samples').filter(name => name.endsWith('.hwpx')))('display metadata keeps no-op editor bytes identical: %s', name => {
  const document = openHwpx(bytes(name));
  editor = new Editor({ extensions: createEditorExtensions(), content: document.content });
  // Layout/search/selection transactions must never manufacture an extra paragraph.
  editor.view.dispatch(editor.state.tr.setMeta('read-only-layout', true));
  expect(saveHwpx(document, editor.getJSON())).toEqual(document.source);
});
