// @vitest-environment node
import { link, lstat, mkdtemp, readFile, readdir, readlink, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

it.each([
  ['symbolic', 'save'], ['symbolic', 'saveAs'], ['hard', 'save'],
  ['dangling', 'save'], ['dangling', 'saveAs'],
] as const)('handles a %s link through document IPC (%s)', async (kind, mode) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'jaegeul-linked-'));
  try {
    const original = path.join(dir, 'original.hwpx');
    const selected = path.join(dir, 'selected.hwpx');
    const before = await readFile('samples/01-korean.hwpx');
    const edited = await readFile('samples/03-table.hwpx');
    await writeFile(original, before);
    if (kind === 'hard') await link(original, selected);
    else await symlink(path.basename(original), selected);

    const { electron, handlers, event } = desktopHarness();
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [selected] });
    const opened = await handlers.get('hancraft:open')!(event);
    expect(Buffer.from(opened.bytes).equals(before)).toBe(true);
    if (kind === 'dangling') await unlink(original);
    if (mode === 'saveAs') {
      electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: selected });
    }
    const entries = (await readdir(dir)).sort();
    const save = handlers.get('hancraft:save')!;
    const pending = save(event, Array.from(edited), opened.name, mode === 'saveAs'
      ? { mode } : { mode, path: opened.path, revision: opened.revision });
    if (kind === 'dangling') {
      await expect(pending).rejects.toThrow();
      await expect(stat(original)).rejects.toMatchObject({ code: 'ENOENT' });
    } else {
      const written = await pending;
      expect((await readFile(selected)).equals(edited)).toBe(true);
      if (kind === 'hard') {
        // Atomic replacement changes only the selected directory entry.
        expect((await stat(selected)).ino).not.toBe((await stat(original)).ino);
        expect((await readFile(original)).equals(before)).toBe(true);
      } else {
        expect((await readFile(original)).equals(edited)).toBe(true);
      }
      const next = await save(event, Array.from(before), written.name,
        { mode: 'save', path: written.path, revision: written.revision });
      expect(next.revision).toBe(opened.revision);
      expect((await readFile(selected)).equals(before)).toBe(true);
    }
    expect(electron.dialog.showSaveDialog).toHaveBeenCalledTimes(mode === 'saveAs' ? 1 : 0);
    expect((await readdir(dir)).sort()).toEqual(entries);
    if (kind !== 'hard') {
      expect((await lstat(selected)).isSymbolicLink()).toBe(true);
      expect(await readlink(selected)).toBe(path.basename(original));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.each(['hwpx', 'pdf'])('protects an imported source behind a misleading .%s output link', async extension => {
  const dir = await mkdtemp(path.join(tmpdir(), 'jaegeul-format-link-'));
  try {
    const original = path.join(dir, '문서.hwp');
    const selected = path.join(dir, '사본.' + extension);
    const before = await readFile('tests/fixtures/hwp/10-import.hwp');
    await writeFile(original, before);
    await symlink(path.basename(original), selected);
    const { electron, handlers, event, win } = desktopHarness();
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: selected });
    win.webContents.printToPDF.mockResolvedValue(await readFile('tests/fixtures/office/editable-korean.pdf'));
    const writing = extension === 'pdf' ? handlers.get('hancraft:pdf')!(event) :
      handlers.get('hancraft:save')!(event, [...await readFile('samples/01-korean.hwpx')], '문서.hwpx', { mode: 'saveAs' });
    await expect.soft(writing).rejects.toThrow(/HWPX|PDF/);
    expect((await readFile(original)).equals(before)).toBe(true);
    expect(await readlink(selected)).toBe(path.basename(original));
    expect(await readdir(dir)).toHaveLength(2);
  } finally { await rm(dir, { force: true, recursive: true }); }
});
