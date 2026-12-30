import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, openHwpx, saveHwpx } from '../src/core/hwpx';

type Native = NonNullable<Window['hancraft']>;
const studio = vi.hoisted(() => ({ enabled: false, create: vi.fn() }));
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  get rhwpMode() { return studio.enabled; },
  createDocumentStudio: studio.create,
}));

const original = { name: '원본.hwpx', path: '/docs/원본.hwpx', revision: 'a'.repeat(64) };
const copy = { name: '사본.hwpx', path: '/docs/사본.hwpx', revision: 'b'.repeat(64) };
const conflict = () => new Error("Error invoking remote method 'hancraft:save': Error: 원본 파일이 이동했거나 변경되었습니다. 다른 이름으로 저장해 주세요.");
const edited = '충돌 뒤에도 남을 편집';

async function setup(rhwp: boolean, source: 'open' | 'finder' = 'open', revision: string | null = original.revision) {
  studio.enabled = rhwp;
  let bytes = createDocument().source;
  let dirty = false;
  studio.create.mockResolvedValue({
    loadFile: async (input: Uint8Array) => { bytes = input; dirty = false; return { pageCount: 1 }; },
    exportHwpx: async () => bytes.slice(),
    getDocumentState: async () => ({ documentEpoch: 1 }),
    _request: async () => { dirty = false; return { clean: true }; },
    commands: { context: async () => ({ isDirty: dirty, composing: false }) },
    getSelectionContext: async () => ({ page: 1 }), destroy() {},
  });
  let command!: (id: string) => void;
  const file = { ...original, bytes: [...bytes], revision: revision ?? undefined };
  const finish = vi.fn(async () => {});
  const saveFile = vi.fn<Native['saveFile']>(async (_data, _name, options) => {
    if (options?.path === original.path) throw conflict();
    return copy;
  });
  window.hancraft = {
    platform: 'darwin', openFile: async () => file, saveFile,
    takeOpenFile: source === 'finder' ? vi.fn<NonNullable<Native['takeOpenFile']>>()
      .mockResolvedValueOnce(file).mockResolvedValue(null) : undefined,
    exportPdf: async () => null, editAction: async () => {},
    closeAfterSave: finish, quitAfterSave: finish, quitForUpdate: finish,
    onCommand(listener) { command = listener; return () => {}; },
  };
  render(<App />);
  const root = await screen.findByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
  const run = async (id: string) => { await act(async () => { command(id); }); };
  if (source === 'open') await run('file.open');
  await waitFor(() => expect(document.title).toBe(original.name));
  const edit = () => act(() => {
    if (rhwp) {
      bytes = saveHwpx(createDocument(), { type: 'doc', content: [
        { type: 'paragraph', content: [{ type: 'text', text: edited }] },
      ] });
      dirty = true;
    } else {
      const view = root.editor.view;
      view.dispatch(view.state.tr.insertText(edited, 1));
    }
  });
  return { run, edit, finish, saveFile, writes: saveFile.mock.calls };
}

afterEach(() => { cleanup(); delete window.hancraft; });

describe.each([false, true])('native save conflict in rhwp=%s', rhwp => {
  it.each(['file.saveAndClose', 'file.saveAndQuit', 'file.saveAndUpdate'])(
    '%s retries via the file chooser and keeps edits through cancellation', async id => {
      const app = await setup(rhwp);
      app.edit();
      await app.run(id);
      expect(app.writes[0][2]).toEqual({ mode: 'save', path: original.path, revision: original.revision });
      expect(screen.getByRole('alert').textContent).toContain('다른 이름');
      expect(app.finish).not.toHaveBeenCalled();
      app.saveFile.mockResolvedValueOnce(null);
      await app.run(id);
      expect(app.writes[1][2]).toEqual({ mode: 'save', path: undefined });
      expect(app.finish).not.toHaveBeenCalled();
      await app.run(id);
      expect(app.writes[2][2]).toEqual({ mode: 'save', path: undefined });
      expect(JSON.stringify(openHwpx(new Uint8Array(app.writes[2][0])).content)).toContain(edited);
      expect(app.finish).toHaveBeenCalledOnce();
    });

  it('keeps Save and Continue pending until a separate copy succeeds', async () => {
    const app = await setup(rhwp, 'finder');
    app.edit();
    await app.run('file.new');
    const proceed = async () => { await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '저장 후 계속' }));
    }); };
    await proceed();
    expect(app.writes[0][2]).toEqual({ mode: 'save', path: original.path, revision: original.revision });
    expect(document.title).toBe(original.name);
    await proceed();
    expect(app.writes[1][2]).toEqual({ mode: 'save', path: undefined });
    expect(JSON.stringify(openHwpx(new Uint8Array(app.writes[1][0])).content)).toContain(edited);
    expect(document.title).toBe('새 문서.hwpx');
  });

  it.each(['open', 'finder'] as const)('never reuses a path without a revision from %s or save', async source => {
    const app = await setup(rhwp, source, null);
    app.saveFile.mockResolvedValueOnce({ name: copy.name, path: copy.path });
    await app.run('file.save');
    await app.run('file.save');
    await app.run('file.save');
    expect(app.writes.map(write => write[2])).toEqual([
      { mode: 'save', path: undefined },
      { mode: 'save', path: undefined },
      { mode: 'save', path: copy.path, revision: copy.revision },
    ]);
  });

  it('a late conflict cannot detach another document opened during the write', async () => {
    const app = await setup(rhwp);
    let fail!: (error: Error) => void;
    app.saveFile.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await app.run('file.save');
    window.hancraft!.openFile = async () => ({ ...copy, bytes: [...createDocument().source] });
    await app.run('file.open');
    expect(document.title).toBe(copy.name);
    await act(async () => { fail(conflict()); });
    await app.run('file.save');
    expect(app.writes[1][2]).toEqual({ mode: 'save', path: copy.path, revision: copy.revision });
  });
});
