import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { Editor } from '@tiptap/core';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import App from '../src/App';
import { createDocument, openHwpx } from '../src/core/hwpx';

const openRevision = 'a'.repeat(64);
const savedRevision = 'b'.repeat(64);

afterEach(() => { cleanup(); delete window.hancraft; });

it('opening a different document replaces its root font, section and page attributes; new document resets them', async () => {
  const entries = unzipSync(new Uint8Array(readFileSync('samples/08-two-sections.hwpx')));
  entries['Contents/header.xml'] = strToU8(strFromU8(entries['Contents/header.xml']).replace(/height="\d+"/, 'height="1700"'));
  entries['Contents/section0.xml'] = strToU8(strFromU8(entries['Contents/section0.xml']).replace('landscape="WIDELY"', 'landscape="NARROWLY"'));
  let command: (id: string) => void = () => {};
  window.hancraft = { platform: 'darwin', openFile: async () => ({ name: '구역.hwpx', path: '/tmp/구역.hwpx', revision: openRevision, bytes: Array.from(zipSync(entries)) }),
    saveFile: async () => null, exportPdf: async () => null, editAction: async () => {}, onCommand: callback => { command = callback; return () => {}; } };
  render(createElement(App));
  const root = await screen.findByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
  await act(async () => { command('file.open'); });
  await waitFor(() => expect(root.editor.state.doc.attrs.hwpxSections).toHaveLength(2));
  expect(root.editor.state.doc.attrs.pageSettings).toMatchObject({ width: 297, height: 210 });
  expect(root.editor.state.doc.attrs.hwpxDefaultStyle.fontSize).toBe(17);
  expect((screen.getByLabelText('글자 크기', { exact: true }) as HTMLInputElement).value).toBe('17.0');
  fireEvent.click(screen.getAllByRole('button', { name: /^새 문서$/ })[0]);
  await waitFor(() => expect(root.editor.state.doc.attrs.hwpxSections).toHaveLength(1));
  expect(root.editor.state.doc.attrs.hwpxDefaultStyle.fontSize).toBe(10);
  expect(root.editor.state.doc.attrs.pageSettings.width).toBeCloseTo(210, 1);
  expect(root.editor.state.doc.attrs.pageSettings.height).toBeCloseTo(297, 1);
});

it('the source style list applies the real style through the shared command, saves it and undoes it once', async () => {
  const entries = unzipSync(createDocument().source);
  let header = strFromU8(entries['Contents/header.xml']);
  const character = header.match(/<hh:charPr id="0"[\s\S]*?<\/hh:charPr>/)![0]
    .replace('id="0"', 'id="42"').replace('height="1000"', 'height="1700"').replace('</hh:charPr>', '<hh:bold/></hh:charPr>');
  const paragraph = header.match(/<hh:paraPr id="0"[\s\S]*?<\/hh:paraPr>/)![0]
    .replace('id="0"', 'id="42"').replace('horizontal="JUSTIFY"', 'horizontal="RIGHT"');
  header = header.replace('</hh:charProperties>', character + '</hh:charProperties>')
    .replace('</hh:paraProperties>', paragraph + '</hh:paraProperties>')
    .replace('</hh:styles>', '<hh:style id="42" type="PARA" name="시험 제목" paraPrIDRef="42" charPrIDRef="42" nextStyleIDRef="0"/></hh:styles>');
  entries['Contents/header.xml'] = strToU8(header);
  entries['Contents/section0.xml'] = strToU8(strFromU8(entries['Contents/section0.xml']).replace('<hp:t/>', '<hp:t>선택한 문단</hp:t>'));
  let command: (id: string) => void = () => {};
  let saved: Uint8Array | undefined;
  let destination: Parameters<NonNullable<Window['hancraft']>['saveFile']>[2];
  window.hancraft = { platform: 'darwin', openFile: async () => ({ name: '스타일.hwpx', path: '/tmp/스타일.hwpx', revision: openRevision, bytes: Array.from(zipSync(entries)) }),
    saveFile: async (bytes, name, options) => {
      saved = new Uint8Array(bytes); destination = options;
      return { name, path: '/tmp/스타일.hwpx', revision: savedRevision };
    },
    exportPdf: async () => null, editAction: async () => {}, onCommand: callback => { command = callback; return () => {}; } };
  render(createElement(App));
  const root = await screen.findByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
  // This test verifies source attributes/history, not geometry. jsdom has no
  // Range.getClientRects; keep scrolling in the real browser/native tests.
  root.editor.view.setProps({ handleScrollToSelection: () => true });
  await act(async () => { command('file.open'); });
  await waitFor(() => expect(root.textContent).toBe('선택한 문단'));
  const before = root.editor.getJSON();
  fireEvent.click(screen.getByRole('combobox', { name: '스타일' }));
  fireEvent.click(screen.getByRole('option', { name: '시험 제목' }));
  await waitFor(() => expect(root.editor.getJSON().content![0].attrs?.hwpxStyleId).toBe('42'));
  expect(root.querySelector('p')?.style.textAlign).toBe('right');
  expect(root.querySelector('strong')).not.toBeNull();
  expect((screen.getByLabelText('글자 크기', { exact: true }) as HTMLInputElement).value).toBe('17.0');
  await act(async () => { command('file.save'); });
  expect(destination).toEqual({ mode: 'save', path: '/tmp/스타일.hwpx', revision: openRevision });
  expect(openHwpx(saved!).content.content![0].attrs?.hwpxStyleId).toBe('42');
  fireEvent.click(screen.getByRole('button', { name: /^되돌리기$/ }));
  expect(root.editor.getJSON()).toEqual(before);
});


it('loads a Finder document on startup and preserves its original bytes and native save path', async () => {
  const original = Array.from(readFileSync('samples/01-korean.hwpx'));
  let incoming: any = { name: 'Finder 문서.hwpx', path: '/tmp/Finder 문서.hwpx', revision: openRevision, bytes: original };
  let command: (id: string) => void = () => {};
  let written: any;
  window.hancraft = { platform: 'darwin', openFile: async () => null,
    takeOpenFile: async () => { const file = incoming; incoming = null; return file; },
    onOpenFileAvailable: () => () => {},
    saveFile: async (bytes, name, options) => { written = { bytes, name, options }; return { name, path: '/tmp/Finder 문서.hwpx', revision: openRevision }; },
    exportPdf: async () => null, editAction: async () => {}, onCommand: callback => { command = callback; return () => {}; } };
  render(createElement(App));
  const root = await screen.findByRole('textbox', { name: '문서 편집 영역' });
  await waitFor(() => expect(root.textContent).toContain('안녕하세요'));
  expect(screen.getByText('Finder 문서.hwpx')).toBeDefined();
  await act(async () => { command('file.save'); });
  await waitFor(() => expect(written).toBeDefined());
  expect(written.bytes).toEqual(original);
  expect(written.options).toEqual({ mode: 'save', path: '/tmp/Finder 문서.hwpx', revision: openRevision });
});

it('a running app keeps unsaved text when a Finder open is canceled, then accepts another document', async () => {
  let incoming: any = null;
  let available = () => {};
  window.hancraft = { platform: 'darwin', openFile: async () => null,
    takeOpenFile: async () => { const next = incoming; incoming = null; return next; },
    onOpenFileAvailable: callback => { available = callback; return () => {}; },
    saveFile: async () => null, exportPdf: async () => null, editAction: async () => {}, onCommand: () => () => {} };
  render(createElement(App));
  const root = await screen.findByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
  await act(async () => { root.editor.commands.insertContent('저장하지 않은 작업'); });
  const file = { name: '다른 문서.hwpx', path: '/tmp/다른 문서.hwpx', revision: openRevision, bytes: Array.from(readFileSync('samples/01-korean.hwpx')) };
  await act(async () => { incoming = file; available(); });
  await screen.findByRole('dialog', { name: '저장하지 않은 변경사항' });
  fireEvent.click(screen.getByRole('button', { name: /^계속 편집$/ }));
  expect(root.textContent).toContain('저장하지 않은 작업');
  await act(async () => { incoming = file; available(); });
  await screen.findByRole('dialog', { name: '저장하지 않은 변경사항' });
  fireEvent.click(screen.getByRole('button', { name: /^저장하지 않고 계속$/ }));
  await waitFor(() => expect(root.textContent).toContain('안녕하세요'));
  expect(root.textContent).not.toContain('저장하지 않은 작업');
});

it('resumes a queued Finder file after a separate Save, but not after a canceled Save', async () => {
  let available = () => {};
  let command: (id: string) => void = () => {};
  let saved = false;
  const file = (name: string) => ({ name, path: '/tmp/' + name, revision: openRevision,
    bytes: Array.from(readFileSync('samples/01-korean.hwpx')) });
  let incoming: ReturnType<typeof file> | null = null;
  window.hancraft = {
    platform: 'darwin', openFile: async () => file('메뉴.hwpx'),
    takeOpenFile: async () => { const next = incoming; incoming = null; return next; },
    onOpenFileAvailable: callback => { available = callback; return () => {}; },
    saveFile: async () => saved ? { name: '저장.hwpx', path: '/tmp/저장.hwpx', revision: savedRevision } : null,
    exportPdf: async () => null, editAction: async () => {},
    onCommand: callback => { command = callback; return () => {}; },
  };
  render(createElement(App));
  const root = await screen.findByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
  root.editor.view.setProps({ handleScrollToSelection: () => true });
  await act(async () => { root.editor.commands.insertContent('보존할 글'); });
  await act(async () => { command('file.open'); });
  await screen.findByRole('dialog', { name: '저장하지 않은 변경사항' });
  await act(async () => { incoming = file('대기.hwpx'); available(); });
  expect(incoming).not.toBeNull();
  await act(async () => { command('file.save'); });
  expect(root.textContent).toContain('보존할 글');
  expect(incoming).not.toBeNull();
  saved = true;
  await act(async () => { command('file.save'); });
  expect(incoming).toBeNull();
  expect(screen.getByText('대기.hwpx', { exact: true })).toBeDefined();
  expect(screen.queryByRole('dialog', { name: '저장하지 않은 변경사항' })).toBeNull();
});

it.each([false, true])('a later Finder request survives a save in an older prompt (queued before separate save=%s)', async queued => {
  let available = () => {};
  let command: (id: string) => void = () => {};
  let incoming: any = null;
  let finishSave!: (value: { name: string; path: string; revision: string }) => void;
  const file = (name: string) => ({ name, path: `/tmp/${name}`, revision: openRevision, bytes: Array.from(readFileSync('samples/01-korean.hwpx')) });
  window.hancraft = { platform: 'darwin', openFile: async () => file('이전 요청.hwpx'),
    takeOpenFile: async () => { const next = incoming; incoming = null; return next; },
    onOpenFileAvailable: callback => { available = callback; return () => {}; },
    saveFile: () => new Promise(resolve => { finishSave = resolve; }),
    exportPdf: async () => null, editAction: async () => {}, onCommand: callback => { command = callback; return () => {}; } };
  render(createElement(App));
  const root = await screen.findByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
  root.editor.view.setProps({ handleScrollToSelection: () => true });
  await act(async () => { root.editor.commands.insertContent('보존할 기존 작업'); });
  await act(async () => { command('file.open'); });
  await screen.findByRole('dialog', { name: '저장하지 않은 변경사항' });
  fireEvent.click(screen.getByRole('button', { name: /^저장 후 계속$/ }));
  await waitFor(() => expect(finishSave).toBeTypeOf('function'));
  await act(async () => { incoming = file('새 Finder 요청.hwpx'); available(); });
  await waitFor(() => expect(incoming).toBeNull());
  await act(async () => { finishSave({ name: '기존 작업.hwpx', path: '/tmp/기존 작업.hwpx', revision: savedRevision }); });
  expect(root.textContent).toContain('보존할 기존 작업');
  expect(screen.getByRole('dialog', { name: '저장하지 않은 변경사항' })).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: /^저장하지 않고 계속$/ }));
  await screen.findByText('새 Finder 요청.hwpx', { exact: true });
  await act(async () => { incoming = file('다음 요청.hwpx'); available(); });
  await screen.findByText('다음 요청.hwpx', { exact: true });
  await act(async () => { root.editor.commands.insertContent('다시 편집'); });
  await act(async () => { command('file.open'); });
  await screen.findByRole('dialog', { name: '저장하지 않은 변경사항' });
  if (queued) {
    await act(async () => { incoming = file('저장 후 새 요청.hwpx'); available(); });
    expect(incoming).not.toBeNull();
  }
  const previousSave = finishSave;
  await act(async () => { command('file.save'); });
  await waitFor(() => expect(finishSave).not.toBe(previousSave));
  await act(async () => { finishSave({ name: '다음 요청.hwpx', path: '/tmp/다음 요청.hwpx', revision: savedRevision }); });
  if (!queued) await act(async () => { incoming = file('저장 후 새 요청.hwpx'); available(); });
  await screen.findByText('저장 후 새 요청.hwpx', { exact: true });
  expect(screen.queryByRole('dialog', { name: '저장하지 않은 변경사항' })).toBeNull();
});
