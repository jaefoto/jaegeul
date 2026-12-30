import { mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, openHwpx, saveHwpx } from '../src/core/hwpx';
import { desktopHarness } from './fixtures/desktopHarness';

it.each(['original', 'symlink', 'replaced'])('keeps external edits when retrying a conflicting save through the %s', async via => {
  const dir = await mkdtemp(path.join(tmpdir(), 'jaegeul-retry-'));
  try {
    const source = path.join(dir, '원본.hwpx');
    const choice = via !== 'symlink' ? source : path.join(dir, '다른 이름.hwpx');
    const copy = path.join(dir, '새 사본.hwpx');
    await writeFile(source, createDocument().source);
    if (choice !== source) await symlink(path.basename(source), choice);
    const { electron, event, handlers } = desktopHarness();
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [source] });
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ filePath: choice }).mockResolvedValueOnce({ filePath: copy });
    electron.dialog.showMessageBox.mockImplementation(async (_, options) => ({ response: options.cancelId ?? 1 }));
    let command!: (id: string) => void;
    const quit = vi.fn(async () => {});
    window.hancraft = {
      platform: 'darwin', openFile: () => handlers.get('hancraft:open')!(event),
      async saveFile(...args) {
        try { return await handlers.get('hancraft:save')!(event, ...args); }
        // IPC rejection creates a fresh Error in the renderer, not a VM Error.
        catch (error) { throw new Error(String(error)); }
      },
      quitAfterSave: quit, exportPdf: async () => null, editAction: async () => {},
      onCommand(callback) { command = callback; return () => {}; },
    };
    render(<App />);
    const root = await screen.findByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
    const run = async (id: string) => { await act(async () => { await command(id); }); };
    await run('file.open');
    expect(document.title).toBe(path.basename(source));
    const view = root.editor.view;
    act(() => { view.dispatch(view.state.tr.insertText('내가 편집한 본문', 1)); });
    const external = saveHwpx(createDocument(), { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: '다른 창의 변경' }] },
    ] });
    await writeFile(source, external);
    await run('file.save');
    expect(electron.dialog.showSaveDialog).not.toHaveBeenCalled();
    expect((await readFile(source)).equals(external)).toBe(true);
    expect.soft(screen.queryByRole('alert')?.textContent).toMatch(/변경|바뀌|달라/);
    if (via === 'replaced') {
      const replacement = path.join(dir, 'second.hwpx');
      await writeFile(replacement, external);
      await rename(replacement, source);
    }
    await run('file.saveAndQuit');
    expect(electron.dialog.showSaveDialog).toHaveBeenCalledOnce();
    expect.soft((await readFile(source)).equals(external)).toBe(true);
    expect(quit).not.toHaveBeenCalled();
    await run('file.saveAndQuit');
    expect(quit).toHaveBeenCalledOnce();
    expect(JSON.stringify(openHwpx(new Uint8Array(await readFile(copy))).content)).toContain('내가 편집한 본문');
    expect((await readFile(source)).equals(external)).toBe(true);
  } finally {
    cleanup();
    delete window.hancraft;
    await rm(dir, { recursive: true, force: true });
  }
});
