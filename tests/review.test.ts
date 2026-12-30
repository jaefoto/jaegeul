import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import type { JSONContent } from '@tiptap/core';
import type { EditorView } from '@tiptap/pm/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import App from '../src/App';
import { HwpxError, openHwpx, saveHwpx } from '../src/core/hwpx';

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const allNodes = (n: JSONContent): JSONContent[] => [n, ...(n.content ?? []).flatMap(allNodes)];
const fixture = (name: string, transform: (xml: string) => string) => {
  const entries = unzipSync(new Uint8Array(readFileSync(`samples/${name}`)));
  entries['Contents/section0.xml'] = strToU8(transform(strFromU8(entries['Contents/section0.xml'])));
  return zipSync(entries);
};
const editText = (content: JSONContent, before: string, after: string) => {
  const node = allNodes(content).find(n => n.type === 'text' && n.text === before);
  expect(node).toBeDefined();
  node!.text = after;
};
const xmlDocument = (xml: string) => new DOMParser().parseFromString(xml, 'application/xml');
afterEach(() => { cleanup(); delete window.hancraft; });

describe('independent final review regressions: data preservation', () => {
  it('REVIEW-01 preserves namespaces inherited by an opaque object from its run', () => {
    const source = fixture('01-korean.hwpx', xml => xml
      .replace('<hp:run charPrIDRef="0">', '<hp:run xmlns:hancraftx="urn:hancraft:review" charPrIDRef="0">')
      .replace('</hp:t>', '</hp:t><hancraftx:payload token="KEEP_NAMESPACE"/>'));
    expect(xmlDocument(strFromU8(unzipSync(source)['Contents/section0.xml'])).querySelector('parsererror')).toBeNull();
    const document = openHwpx(source);
    const content = clone(document.content);
    editText(content, '안녕하세요. HANCRAFT 한글 문서 시험입니다.', '본문만 수정했습니다.');
    const saved = saveHwpx(document, content);
    const xml = strFromU8(unzipSync(saved)['Contents/section0.xml']);
    expect(xml).toContain('KEEP_NAMESPACE');
    const parsed = xmlDocument(xml);
    expect(parsed.querySelector('parsererror'), 'Saving must not turn an opaque object into undeclared-prefix XML').toBeNull();
    expect(parsed.getElementsByTagNameNS('urn:hancraft:review', 'payload').length).toBe(1);
  });

  it('REVIEW-02 preserves untouched table-row attributes when a different cell text changes', () => {
    const source = fixture('03-table.hwpx', xml => xml
      .replace('<hs:sec ', '<hs:sec xmlns:hancraftx="urn:hancraft:review" ')
      .replace('<hp:tr>', '<hp:tr hancraftx:rowKey="KEEP_ROW_ATTRIBUTE">'));
    const document = openHwpx(source);
    const content = clone(document.content);
    editText(content, '사과', '청사과');
    const saved = saveHwpx(document, content);
    const xml = strFromU8(unzipSync(saved)['Contents/section0.xml']);
    expect(xml).toContain('hancraftx:rowKey="KEEP_ROW_ATTRIBUTE"');
  });

  it('REVIEW-03 preserves unsupported cell child XML when only the cell text is edited', () => {
    const source = fixture('03-table.hwpx', xml => xml
      .replace('<hs:sec ', '<hs:sec xmlns:hancraftx="urn:hancraft:review" ')
      .replace('<hp:cellAddr colAddr="0" rowAddr="1"/>', '<hancraftx:cellData value="KEEP_CELL_CHILD"/><hp:cellAddr colAddr="0" rowAddr="1"/>'));
    const document = openHwpx(source);
    const content = clone(document.content);
    editText(content, '사과', '청사과');
    const saved = saveHwpx(document, content);
    expect(strFromU8(unzipSync(saved)['Contents/section0.xml'])).toContain('<hancraftx:cellData value="KEEP_CELL_CHILD"/>');
  });

  it('REVIEW-05 keeps existing tab stop properties when unrelated text in its paragraph changes', () => {
    const source = new Uint8Array(readFileSync('samples/06-inline-controls.hwpx'));
    const document = openHwpx(source);
    const content = clone(document.content);
    editText(content, '다음 줄', '다음 줄 수정');
    const saved = saveHwpx(document, content);
    const xml = strFromU8(unzipSync(saved)['Contents/section0.xml']);
    const tab = xmlDocument(xml).getElementsByTagNameNS('http://www.hancom.co.kr/hwpml/2011/paragraph', 'tab')[0];
    expect(tab?.getAttribute('width')).toBe('4000');
    expect(tab?.getAttribute('leader')).toBe('0');
    expect(tab?.getAttribute('type')).toBe('1');
  });

  it('REVIEW-06 keeps an original tab width on its original tab when a new tab is inserted before it', () => {
    const source = new Uint8Array(readFileSync('samples/06-inline-controls.hwpx'));
    const document = openHwpx(source);
    const content = clone(document.content);
    editText(content, '탭 앞\t탭 뒤', '\t탭 앞\t탭 뒤');
    const saved = saveHwpx(document, content);
    const tabs = xmlDocument(strFromU8(unzipSync(saved)['Contents/section0.xml']))
      .getElementsByTagNameNS('http://www.hancom.co.kr/hwpml/2011/paragraph', 'tab');
    expect(tabs.length).toBe(2);
    expect(tabs[1].getAttribute('width'), 'The retained original tab follows 탭 앞').toBe('4000');
  });

  it('REVIEW-07 keeps row-private attributes attached to their original row when a preceding row is added', () => {
    const source = fixture('03-table.hwpx', xml => xml
      .replace('<hs:sec ', '<hs:sec xmlns:hancraftx="urn:hancraft:review" ')
      .replace('<hp:tr>', '<hp:tr hancraftx:rowKey="ORIGINAL_HEADER_ROW">'));
    const document = openHwpx(source);
    const content = clone(document.content);
    const table = allNodes(content).find(n => n.type === 'table')!;
    table.content!.unshift({ type: 'tableRow', content: ['새 행', '새 값'].map(value => ({
      type: 'tableCell', attrs: { colspan: 1, rowspan: 1 },
      content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }],
    })) });
    const saved = saveHwpx(document, content);
    const parsed = xmlDocument(strFromU8(unzipSync(saved)['Contents/section0.xml']));
    const tagged = Array.from(parsed.getElementsByTagNameNS('http://www.hancom.co.kr/hwpml/2011/paragraph', 'tr')).find(row => row.getAttributeNS('urn:hancraft:review', 'rowKey') === 'ORIGINAL_HEADER_ROW');
    expect(tagged?.textContent).toBe('항목수량');
  });

  it('REVIEW-08 preserves the second tab properties when the preceding original tab is removed', () => {
    const source = fixture('06-inline-controls.hwpx', xml => xml.replace('탭 뒤<hp:lineBreak/>', '탭 뒤<hp:tab width="9000" leader="2" type="1"/>둘째 뒤<hp:lineBreak/>'));
    const document = openHwpx(source);
    const content = clone(document.content);
    editText(content, '탭 앞\t탭 뒤\t둘째 뒤', '탭 앞탭 뒤\t둘째 뒤');
    const saved = saveHwpx(document, content);
    const tabs = xmlDocument(strFromU8(unzipSync(saved)['Contents/section0.xml']))
      .getElementsByTagNameNS('http://www.hancom.co.kr/hwpml/2011/paragraph', 'tab');
    expect(tabs.length).toBe(1);
    expect(tabs[0].getAttribute('width')).toBe('9000');
    expect(tabs[0].getAttribute('leader')).toBe('2');
  });

  it('REVIEW-09 preserves an existing tab in a large rewrite or clearly refuses the unsafe save', () => {
    const left = '가'.repeat(2100), right = '나'.repeat(2100);
    const original = left + '\t' + right;
    const source = fixture('01-korean.hwpx', xml => xml.replace('안녕하세요. HANCRAFT 한글 문서 시험입니다.',
      left + '<hp:tab width="7000" leader="2" type="1"/>' + right));
    const document = openHwpx(source);
    const content = clone(document.content);
    editText(content, original, '새' + original + '끝');
    let saved: Uint8Array;
    try { saved = saveHwpx(document, content); }
    catch (error) {
      expect(error).toBeInstanceOf(HwpxError);
      expect((error as HwpxError).code).toBe('UNSUPPORTED_EDIT');
      expect((error as Error).message).toMatch(/[가-힣]/);
      return;
    }
    const tab = xmlDocument(strFromU8(unzipSync(saved)['Contents/section0.xml']))
      .getElementsByTagNameNS('http://www.hancom.co.kr/hwpml/2011/paragraph', 'tab')[0];
    expect(tab?.getAttribute('width')).toBe('7000');
    expect(tab?.getAttribute('leader')).toBe('2');
  });

  it('REVIEW-10 preserves the remaining second tab with ambiguous identical context or refuses safely', () => {
    const same = '가'.repeat(40);
    const source = fixture('01-korean.hwpx', xml => xml.replace('안녕하세요. HANCRAFT 한글 문서 시험입니다.',
      same + '<hp:tab width="4000" leader="0" type="1"/>' + same + '<hp:tab width="9000" leader="2" type="1"/>' + same));
    const document = openHwpx(source);
    const content = clone(document.content);
    editText(content, same + '\t' + same + '\t' + same, same + '\t' + same);
    let saved: Uint8Array;
    try { saved = saveHwpx(document, content); }
    catch (error) {
      expect(error).toBeInstanceOf(HwpxError);
      expect((error as HwpxError).code).toBe('UNSUPPORTED_EDIT');
      expect((error as Error).message).toMatch(/[가-힣]/);
      return;
    }
    const tabs = xmlDocument(strFromU8(unzipSync(saved)['Contents/section0.xml']))
      .getElementsByTagNameNS('http://www.hancom.co.kr/hwpml/2011/paragraph', 'tab');
    expect(tabs.length).toBe(1);
    expect(tabs[0].getAttribute('width')).toBe('9000');
    expect(tabs[0].getAttribute('leader')).toBe('2');
  });

  it('REVIEW-11 keeps an original tab on the second of two ambiguous adjacent tabs or refuses safely', () => {
    const same = '가'.repeat(40);
    const source = fixture('01-korean.hwpx', xml => xml.replace('안녕하세요. HANCRAFT 한글 문서 시험입니다.',
      same + '<hp:tab width="4000" leader="0" type="1"/>' + same));
    const document = openHwpx(source);
    const content = clone(document.content);
    editText(content, same + '\t' + same, same + '\t\t' + same);
    let saved: Uint8Array;
    try { saved = saveHwpx(document, content); }
    catch (error) {
      expect(error).toBeInstanceOf(HwpxError);
      expect((error as HwpxError).code).toBe('UNSUPPORTED_EDIT');
      expect((error as Error).message).toMatch(/[가-힣]/);
      return;
    }
    const tabs = xmlDocument(strFromU8(unzipSync(saved)['Contents/section0.xml']))
      .getElementsByTagNameNS('http://www.hancom.co.kr/hwpml/2011/paragraph', 'tab');
    expect(tabs.length).toBe(2);
    expect(tabs[1].getAttribute('width')).toBe('4000');
    expect(tabs[1].getAttribute('leader')).toBe('0');
  });

  it('REVIEW-04 keeps edits made while the native save dialog is open dirty', async () => {
    let finishSave: ((result: { path: string; name: string }) => void) | undefined;
    let written: Uint8Array | undefined;
    window.hancraft = {
      platform: 'darwin', openFile: async () => null,
      saveFile: vi.fn((bytes: number[]) => { written = new Uint8Array(bytes); return new Promise<{ path: string; name: string }>(resolve => { finishSave = resolve; }); }),
      exportPdf: async () => null, editAction: async () => {}, onCommand: () => () => {},
    };
    render(createElement(App));
    const canvas = await screen.findByRole('textbox', { name: '문서 편집 영역' });
    const view = (canvas as unknown as { editor: { view: EditorView } }).editor.view;
    act(() => { view.dispatch(view.state.tr.insertText('저장 전 내용. ', 1)); });
    fireEvent.click(screen.getAllByRole('button', { name: /^저장$/ })[0]);
    await waitFor(() => expect(finishSave).toBeDefined());
    act(() => { view.dispatch(view.state.tr.insertText('저장 중 추가한 내용. ', 1)); });
    expect(allNodes(openHwpx(written!).content).map(n => n.text ?? '').join('')).not.toContain('저장 중 추가한 내용.');
    await act(async () => { finishSave!({ path: '/tmp/review-save.hwpx', name: 'review-save.hwpx' }); });
    await waitFor(() => expect(screen.getByTestId('save-status').textContent).toContain('변경사항 있음'));
  });
});
