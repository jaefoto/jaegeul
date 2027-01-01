import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, openHwpx, saveHwpx } from '../src/core/hwpx';
import type { OfficeImportResult } from '../src/core/office-import';

const state = vi.hoisted(() => ({
  rhwp: false, dirty: false, notifyFailed: false, missingDirty: false, bytes: new Uint8Array() as Uint8Array, epoch: 0,
  loadGate: undefined as Promise<void> | undefined,
  convert: vi.fn<(bytes: Uint8Array, name: string, signal: AbortSignal) => Promise<OfficeImportResult>>(),
}));
vi.mock('../src/editor/import-office', () => ({ importOfficeInWorker: state.convert }));
// jsdom cannot host the native studio iframe. Keep HWPX parsing real at this boundary.
vi.mock('../src/rhwp/studio', async importOriginal => ({
  ...await importOriginal<typeof import('../src/rhwp/studio')>(),
  get rhwpMode() { return state.rhwp; },
  createDocumentStudio: async () => ({
    async loadFile(bytes: Uint8Array) {
      const gate = state.loadGate; state.loadGate = undefined;
      await gate;
      openHwpx(bytes); state.bytes = bytes.slice(); state.dirty = false; state.epoch++;
      return { pageCount: 1 };
    },
    exportHwpx: async () => state.bytes.slice(),
    getDocumentState: async () => ({ documentEpoch: state.epoch }),
    _request: async (method: string) => {
      if (method === 'notifySaved' && state.notifyFailed) throw new Error('연결 종료');
      state.dirty = false; return { clean: true }; },
    commands: { execute: async () => ({ ok: true }), context: async () => state.missingDirty ? {} : ({ isDirty: state.dirty, composing: false }) },
    hwpctrl: { call: async () => '' }, getSelectionContext: async () => ({ page: 1 }), destroy() {},
  }),
}));

type Native = NonNullable<Window['hancraft']>;
function textDocument(text: string) {
  const blank = createDocument();
  return saveHwpx(blank, { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
}
const openRevision = 'a'.repeat(64);
const savedRevision = 'b'.repeat(64);
const copyRevision = 'c'.repeat(64);
const originalOffice: Uint8Array = new Uint8Array([80, 75, 3, 4, 9]);
const warnings = ['원본은 변경하지 않고 HWPX로 별도 저장합니다.', '그림과 원래 쪽 배치는 보존하지 않습니다.'];
const converted = (name = '보고서 (DOCX 가져오기).hwpx'): OfficeImportResult => ({ bytes: textDocument('가져온 본문'), name, warnings });

afterEach(() => { cleanup(); delete window.hancraft; });

async function setup(finder: Pick<Native, 'takeOpenFile' | 'onOpenFileAvailable'> = {}) {
  let command: (id: string) => void = () => {};
  let file: Awaited<ReturnType<Native['openFile']>> = null;
  const writes: { bytes: Uint8Array; name: string; options: Parameters<Native['saveFile']>[2] }[] = [];
  window.hancraft = {
    ...finder,
    platform: 'darwin', openFile: async () => file,
    saveFile: async (bytes, name, options) => {
      writes.push({ bytes: new Uint8Array(bytes), name, options });
      return { name, path: `/saved/${name}`, revision: savedRevision };
    },
    exportPdf: async () => null, editAction: async () => {},
    onCommand: callback => { command = callback; return () => {}; },
  };
  render(createElement(App));
  const root = await screen.findByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
  root.editor.view.setProps({ handleScrollToSelection: () => true });
  await act(async () => {});
  const run = async (id: string) => { await act(async () => { command(id); }); };
  return {
    root, writes, run,
    async open(name: string, bytes: Uint8Array = originalOffice) {
      file = { name, path: `/documents/${name}`, bytes: Array.from(bytes),
        ...(/\.hwpx$/i.test(name) && { revision: openRevision }) };
      await run('file.open');
    },
    async edit(text: string) {
      await act(async () => {
        if (state.rhwp) { state.bytes = textDocument(text); state.dirty = true; }
        else root.editor.commands.insertContent(text);
      });
    },
  };
}

describe.each([false, true])('office import in rhwp=%s', rhwp => {
  beforeEach(() => {
    state.rhwp = rhwp; state.dirty = false; state.notifyFailed = false; state.missingDirty = false; state.bytes = createDocument().source; state.epoch = 0; state.loadGate = undefined;
    state.convert.mockReset().mockResolvedValue(converted());
  });

  it('keeps the saved edit when reopening the same native path after Save and Continue', async () => {
    const app = await setup();
    const save = window.hancraft!.saveFile;
    window.hancraft!.saveFile = async (bytes, name, options) => {
      await save(bytes, name, options);
      return { name, path: options!.path!, revision: savedRevision };
    };
    const original = textDocument('이전 본문');
    await app.open('문서.hwpx', original);
    await app.edit('보존할 입력');
    await app.open('문서.hwpx'.normalize('NFD'), original);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '저장 후 계속' })); });
    expect(app.writes).toHaveLength(1);
    expect(screen.queryByRole('dialog', { name: '저장하지 않은 변경사항' })).toBeNull();
    await app.run('file.save');
    expect(app.writes).toHaveLength(2);
    expect(JSON.stringify(openHwpx(app.writes[0].bytes).content)).toContain('보존할 입력');
    expect(app.writes[1].options?.path?.normalize('NFC')).toBe('/documents/문서.hwpx');
    expect(app.writes[1].options?.revision).toBe(savedRevision);
    expect(JSON.stringify(openHwpx(app.writes[1].bytes).content)).toContain('보존할 입력');
  });

  it('still opens a different directory with the same name after Save and Continue', async () => {
    const app = await setup();
    await app.open('문서.hwpx', textDocument('첫 파일'));
    await app.edit('첫 파일 편집');
    await app.open('문서.hwpx', textDocument('다른 파일'));
    // The dialog saved to /saved/, the request is for /documents/.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '저장 후 계속' })); });
    await app.run('file.save');
    expect(JSON.stringify(openHwpx(app.writes[1].bytes).content)).toContain('다른 파일');
  });

  it.each(['menu', 'Finder'])('keeps the latest save when an older %s read finishes after the write', async source => {
    let available!: () => void;
    let pending: ReturnType<Native['openFile']> | null = null;
    const app = await setup({
      onOpenFileAvailable(callback) { available = callback; return () => {}; },
      async takeOpenFile() { const file = pending; pending = null; return file; },
    });
    const original = textDocument('이전 본문');
    await app.open('문서.hwpx', original);
    await app.edit('먼저 저장한 입력');
    const save = window.hancraft!.saveFile;
    window.hancraft!.saveFile = async (bytes, name, options) => {
      await save(bytes, name, options);
      return { name, path: options!.path!, revision: savedRevision };
    };
    let finish!: (file: Awaited<ReturnType<Native['openFile']>>) => void;
    const read = new Promise<Awaited<ReturnType<Native['openFile']>>>(resolve => { finish = resolve; });
    if (source === 'menu') {
      window.hancraft!.openFile = () => read;
      await app.run('file.open');
    } else {
      pending = read;
      await act(async () => { available(); });
      expect(pending).toBeNull();
    }
    await app.run('file.save');
    expect(JSON.stringify(openHwpx(app.writes[0].bytes).content)).toContain('먼저 저장한 입력');
    const name = '문서.hwpx'.normalize('NFD');
    await act(async () => { finish({ name, path: `/documents/${name}`, revision: openRevision, bytes: [...original] }); });
    await app.run('file.save');
    expect(app.writes[1].options?.revision).toBe(savedRevision);
    expect(JSON.stringify(openHwpx(app.writes[1].bytes).content)).toContain('먼저 저장한 입력');
  });

  it('rejects an obsolete original read after saving the original and then Save As', async () => {
    const app = await setup();
    const original = textDocument('이전 본문');
    await app.open('원본.hwpx', original);
    await app.edit('보존할 수정');
    const save = window.hancraft!.saveFile;
    window.hancraft!.saveFile = async (bytes, name, options) => {
      await save(bytes, name, options);
      return options?.mode === 'saveAs' ? { name: '별도.hwpx', path: '/documents/별도.hwpx', revision: copyRevision }
        : { name, path: options!.path!, revision: savedRevision };
    };
    let finish!: (file: Awaited<ReturnType<Native['openFile']>>) => void;
    window.hancraft!.openFile = () => new Promise(resolve => { finish = resolve; });
    await app.run('file.open');
    await app.run('file.save');
    await app.run('file.saveAs');
    expect(app.writes).toHaveLength(2);
    expect(app.writes[0].options).toEqual({ mode: 'save', path: '/documents/원본.hwpx', revision: openRevision });
    expect(app.writes[1].options).toEqual({ mode: 'saveAs' });
    for (const write of app.writes) expect(JSON.stringify(openHwpx(write.bytes).content)).toContain('보존할 수정');
    expect(window.document.title).toBe('별도.hwpx');
    await act(async () => { finish({ name: '원본.hwpx', path: '/documents/원본.hwpx', revision: openRevision, bytes: [...original] }); });
    await app.run('file.save');
    expect(app.writes).toHaveLength(3);
    expect.soft(JSON.stringify(openHwpx(app.writes[2].bytes).content)).toContain('보존할 수정');
    expect(app.writes[2].options).toEqual({ mode: 'save', path: '/documents/별도.hwpx', revision: copyRevision });
  });

  it('does not append a second extension to uppercase HWPX on Save As', async () => {
    const app = await setup();
    await app.open('한글.HWPX', textDocument('본문'));
    await app.run('file.saveAs');
    expect(app.writes[0].name).toBe('한글.HWPX');
  });

  it('ignores a slow native read superseded by a newer open', async () => {
    const app = await setup();
    let finish!: (file: Awaited<ReturnType<Native['openFile']>>) => void;
    const open = window.hancraft!.openFile;
    window.hancraft!.openFile = () => new Promise(resolve => { finish = resolve; });
    await app.run('file.open');
    window.hancraft!.openFile = open;
    await app.open('최신.hwpx', textDocument('새로 선택한 문서'));
    await act(async () => { finish({ name: '지연.hwpx', path: '/documents/지연.hwpx', revision: 'd'.repeat(64), bytes: [...textDocument('늦은 응답')] }); });
    expect(window.document.title).toBe('최신.hwpx');
    await app.run('file.save');
    expect(app.writes[0].options).toEqual({ mode: 'save', path: '/documents/최신.hwpx', revision: openRevision });
  });

  if (rhwp) it('keeps the warning when notifying the studio fails after writing', async () => {
    const app = await setup();
    await app.open('내용.hwpx', textDocument('본문'));
    await app.edit('남길 내용');
    const quit = window.hancraft!.quitAfterSave = vi.fn(async () => {});
    state.notifyFailed = true;
    await app.run('file.saveAndQuit');
    expect(app.writes).toHaveLength(1);
    expect(quit).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')?.textContent).toContain('편집 화면의 저장 상태를 갱신하지 못했습니다');
    expect(screen.getByTestId('save-status').textContent).toContain('변경사항 있음');
  });

  it.each([
    ['보고서.DOCX', '보고서 (DOCX 가져오기).hwpx'],
    ['강의.pdf', '강의 (PDF 가져오기).hwpx'],
  ])('opens %s as editable HWPX and saves without the original path', async (inputName, outputName) => {
    state.convert.mockResolvedValue(converted(outputName));
    const app = await setup();
    await app.open(inputName);
    await waitFor(() => expect(window.document.title).toBe(outputName));
    expect(state.convert).toHaveBeenCalledExactlyOnceWith(originalOffice, inputName, expect.any(AbortSignal));
    expect(screen.getByText(/그림과 원래 쪽 배치는 보존하지 않습니다/)).toBeDefined();
    if (!rhwp) expect(app.root.textContent).toContain('가져온 본문');
    await app.run('file.save');
    await waitFor(() => expect(app.writes).toHaveLength(1));
    expect(screen.queryByText(/원본은 변경하지 않고 HWPX로 별도 저장합니다/)).toBeNull();
    expect(app.writes[0].name).toBe(outputName);
    expect(app.writes[0].options).toEqual({ mode: 'save', path: undefined });
    expect(JSON.stringify(openHwpx(app.writes[0].bytes).content)).toContain('가져온 본문');
    expect(originalOffice).toEqual(new Uint8Array([80, 75, 3, 4, 9]));
  });

  it('keeps the current document and its save destination when conversion fails', async () => {
    const app = await setup();
    await app.open('현재.hwpx', textDocument('보존할 본문'));
    await waitFor(() => expect(window.document.title).toBe('현재.hwpx'));
    state.convert.mockRejectedValueOnce(new Error('변환 실패: 원본은 변경하지 않았습니다.'));
    await app.open('손상.pdf');
    expect((await screen.findByRole('alert')).textContent).toContain('변환 실패');
    expect(window.document.title).toBe('현재.hwpx');
    await app.run('file.save');
    await waitFor(() => expect(app.writes).toHaveLength(1));
    expect(app.writes[0].options).toEqual({ mode: 'save', path: '/documents/현재.hwpx', revision: openRevision });
    expect(JSON.stringify(openHwpx(app.writes[0].bytes).content)).toContain('보존할 본문');
  });

  it('keeps unsaved edits when the user cancels replacing them with an imported document', async () => {
    const app = await setup();
    await app.edit('저장하지 않은 본문');
    await app.open('보고서.docx');
    await screen.findByRole('dialog', { name: '저장하지 않은 변경사항' });
    fireEvent.click(screen.getByRole('button', { name: /^계속 편집$/ }));
    expect(window.document.title).toBe('새 문서.hwpx');
    await app.run('file.save');
    await waitFor(() => expect(app.writes).toHaveLength(1));
    expect(JSON.stringify(openHwpx(app.writes[0].bytes).content)).toContain('저장하지 않은 본문');
    expect(JSON.stringify(openHwpx(app.writes[0].bytes).content)).not.toContain('가져온 본문');
  });

  it('checks edits made during conversion before replacing the document', async () => {
    let finish!: (result: OfficeImportResult) => void;
    state.convert.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const app = await setup();
    await app.open('보고서.docx');
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    await app.edit('변환 중에 쓴 본문');
    await act(async () => { finish(converted()); });
    await screen.findByRole('dialog', { name: '저장하지 않은 변경사항' });
    fireEvent.click(screen.getByRole('button', { name: /^계속 편집$/ }));
    await app.run('file.save');
    await waitFor(() => expect(app.writes).toHaveLength(1));
    expect(JSON.stringify(openHwpx(app.writes[0].bytes).content)).toContain('변환 중에 쓴 본문');
  });

  it('discards a late conversion after the user starts another new document', async () => {
    let finish!: (result: OfficeImportResult) => void;
    state.convert.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const app = await setup();
    await app.open('보고서.docx');
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    await app.run('file.new');
    await waitFor(() => expect(state.convert.mock.calls[0][2].aborted).toBe(true));
    await act(async () => { finish(converted()); });
    expect(window.document.title).toBe('새 문서.hwpx');
    expect(screen.queryByText(/그림과 원래 쪽 배치는 보존하지 않습니다/)).toBeNull();
    await app.run('file.save');
    await waitFor(() => expect(app.writes).toHaveLength(1));
    expect(JSON.stringify(openHwpx(app.writes[0].bytes).content)).not.toContain('가져온 본문');
  });

  it('finishes the loading notice when another file supersedes a pending conversion', async () => {
    let finish!: (result: OfficeImportResult) => void;
    state.convert.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const app = await setup();
    await app.open('보고서.docx');
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    await app.open('다른.hwpx', textDocument('나중에 연 본문'));
    await waitFor(() => expect(state.convert.mock.calls[0][2].aborted).toBe(true));
    await waitFor(() => expect(window.document.title).toBe('다른.hwpx'));
    expect(screen.queryByText(/문서를 가져오는 중/)).toBeNull();
    await act(async () => { finish(converted()); });
    expect(window.document.title).toBe('다른.hwpx');
    await app.run('file.save');
    await waitFor(() => expect(app.writes).toHaveLength(1));
    expect(app.writes[0].options).toEqual({ mode: 'save', path: '/documents/다른.hwpx', revision: openRevision });
    expect(JSON.stringify(openHwpx(app.writes[0].bytes).content)).toContain('나중에 연 본문');
  });

  if (rhwp) it('clears a superseded conversion notice after cancelling the second open', async () => {
    let finish!: (result: OfficeImportResult) => void;
    state.convert.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const app = await setup();
    await app.open('첫 문서.docx');
    await screen.findByText(/문서를 가져오는 중/);
    await app.edit('남길 내용');
    await app.open('두 번째.hwpx', textDocument('다른 문서'));
    fireEvent.click(await screen.findByRole('button', { name: /^계속 편집$/ }));
    await act(async () => { finish(converted()); });
    expect(screen.queryByText(/문서를 가져오는 중/)).toBeNull();
    await app.run('file.save');
    expect(JSON.stringify(openHwpx(app.writes[0].bytes).content)).toContain('남길 내용');
  });

  if (rhwp) it('guards replacement if the studio returns an incomplete dirty snapshot', async () => {
    const app = await setup();
    await app.edit('확인 전 내용');
    state.missingDirty = true;
    await app.open('다른.hwpx', textDocument('새 내용'));
    expect(state.epoch).toBe(0);
    fireEvent.click(await screen.findByRole('button', { name: /^계속 편집$/ }));
    state.missingDirty = false;
    await app.run('file.save');
    expect(JSON.stringify(openHwpx(app.writes[0].bytes).content)).toContain('확인 전 내용');
  });

  if (rhwp) it.each(['new', 'open'])('serializes an in-flight studio load before a later %s command', async next => {
    let finish!: () => void;
    const app = await setup();
    state.loadGate = new Promise(resolve => { finish = resolve; });
    await app.open('보고서.docx');
    await waitFor(() => expect(state.loadGate).toBeUndefined());
    if (next === 'new') await app.run('file.new');
    else await app.open('다른.hwpx', textDocument('나중에 연 본문'));
    await act(async () => { finish(); });
    const expectedName = next === 'new' ? '새 문서.hwpx' : '다른.hwpx';
    await waitFor(() => expect(window.document.title).toBe(expectedName));
    await app.run('file.save');
    await waitFor(() => expect(app.writes).toHaveLength(1));
    expect(app.writes[0].name).toBe(expectedName);
    expect(app.writes[0].options).toEqual(next === 'new'
      ? { mode: 'save', path: undefined } : { mode: 'save', path: '/documents/다른.hwpx', revision: openRevision });
    expect(JSON.stringify(openHwpx(app.writes[0].bytes).content)).not.toContain('가져온 본문');
    if (next === 'open') expect(JSON.stringify(openHwpx(app.writes[0].bytes).content)).toContain('나중에 연 본문');
  });

  if (rhwp) it.each(['office', 'new'])('keeps the actual %s load identity when a later conversion fails', async first => {
    let finish!: () => void;
    const app = await setup();
    await app.open('기존.hwpx', textDocument('이전 문서의 본문'));
    await waitFor(() => expect(window.document.title).toBe('기존.hwpx'));
    state.loadGate = new Promise(resolve => { finish = resolve; });
    if (first === 'office') await app.open('보고서.docx');
    else await app.run('file.new');
    await waitFor(() => expect(state.loadGate).toBeUndefined());
    state.convert.mockRejectedValueOnce(new Error('나중 변환 실패'));
    await app.open('손상.pdf');
    expect((await screen.findByRole('alert')).textContent).toContain('나중 변환 실패');
    await act(async () => { finish(); });
    const expectedName = first === 'office' ? '보고서 (DOCX 가져오기).hwpx' : '새 문서.hwpx';
    await waitFor(() => expect(window.document.title).toBe(expectedName));
    await app.run('file.save');
    await waitFor(() => expect(app.writes).toHaveLength(1));
    expect(app.writes[0].name).toBe(expectedName);
    expect(app.writes[0].options).toEqual({ mode: 'save', path: undefined });
    expect(JSON.stringify(openHwpx(app.writes[0].bytes).content)).not.toContain('이전 문서의 본문');
  });
});

it('offers DOCX and PDF in the browser document chooser', async () => {
  state.rhwp = false;
  await setup();
  const input = screen.getByLabelText('문서 파일 선택') as HTMLInputElement;
  expect(input.accept.split(',')).toEqual(['.hwpx', '.hwp', '.docx', '.pdf']);
});
