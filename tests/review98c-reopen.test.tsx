import { mkdtemp, readFile, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, expect, it } from 'vitest';
import App from '../src/App';
import { createDocument } from '../src/core/hwpx';
import { desktopHarness } from './fixtures/desktopHarness';

let dir: string;
afterEach(async () => {
  cleanup();
  delete window.hancraft;
  await rm(dir, { recursive: true, force: true });
});

async function setup() {
  dir = await mkdtemp(path.join(tmpdir(), 'jaegeul-reopen-'));
  const a = path.join(dir, '가.hwpx'), b = path.join(dir, '나.hwpx');
  const alias = path.join(dir, '바로가기.hwpx');
  const original = createDocument().source;
  await writeFile(a, original);
  await writeFile(b, original);
  await symlink(a, alias);
  const { handlers, electron, event } = desktopHarness();
  let command!: (id: string) => void;
  window.hancraft = {
    platform: 'darwin', openFile: () => handlers.get('hancraft:open')!(event),
    async saveFile(...args) {
      try { return await handlers.get('hancraft:save')!(event, ...args); }
      catch (error) { throw new Error(String(error)); }
    },
    onCommand(listener) { command = listener; return () => {}; },
    exportPdf: async () => null, editAction: async () => {},
  };
  render(<App />);
  const root = await screen.findByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
  const run = (id: string) => act(async () => { await command(id); });
  const open = async (name: string, first = false) => {
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [name] });
    if (first) {
      await run('file.open');
      expect(document.title).toBe(path.basename(name));
      act(() => { root.editor.view.dispatch(root.editor.view.state.tr.insertText('보존할 편집', 1)); });
    } else {
      await act(async () => { command('file.open'); });
      await screen.findByRole('dialog', { name: '저장하지 않은 변경사항' });
    }
  };
  return { a, b, alias, original, root, open, run };
}

it('does not redirect direct Save after canceling a reopen of a retargeted link with identical bytes', async () => {
  const { a, b, alias, original, root, open, run } = await setup();
  await open(alias, true);
  await unlink(alias);
  await symlink(b, alias);
  await open(alias);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '계속 편집' })); });
  await run('file.save');
  expect((await readFile(a)).equals(original)).toBe(true);
  expect((await readFile(b)).equals(original)).toBe(true);
  expect(root.textContent).toContain('보존할 편집');
  await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/변경|다른 이름/));
});

it.each([false, true])('does not reload stale bytes after Save and Continue through an alias (alias first=%s)', async aliasFirst => {
  const { a, alias, original, root, open } = await setup();
  await open(aliasFirst ? alias : a, true);
  await open(aliasFirst ? a : alias);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '저장 후 계속' })); });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect((await readFile(a)).equals(original)).toBe(false);
  expect(root.textContent).toContain('보존할 편집');
});

it.skipIf(process.platform !== 'darwin')('keeps saved edits when the same file is reopened with a different extension case', async t => {
  const { a, root, open, run } = await setup();
  const upper = a.replace('.hwpx', '.HWPX');
  if (!await stat(upper).catch(() => undefined)) t.skip('Case-sensitive directory');
  expect((await stat(upper)).ino).toBe((await stat(a)).ino);
  await open(a, true);
  await open(upper);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '저장 후 계속' })); });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(root.textContent).toContain('보존할 편집');
  await run('file.save');
  expect(screen.queryByRole('alert')).toBeNull();
});
