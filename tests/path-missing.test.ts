// @vitest-environment node
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

it.each(['moved file', 'renamed folder', 'reused mount path', 'moved save-as copy'] as const)(
  'does not silently recreate a missing original on ordinary save (%s)',
  async scenario => {
    const root = await mkdtemp(path.join(tmpdir(), 'jaegeul-missing-'));
    try {
      const folder = path.join(root, 'drive');
      const name = '원본.hwpx';
      const file = path.join(folder, name);
      const moved = path.join(root, 'moved');
      const before = await readFile('samples/01-korean.hwpx');
      const edited = await readFile('samples/03-table.hwpx');
      await mkdir(folder);
      const { event, handlers, electron } = desktopHarness();
      const save = handlers.get('hancraft:save')!;
      let opened;
      if (scenario === 'moved save-as copy') {
        electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: file });
        opened = await save(event, Array.from(before), name, { mode: 'saveAs' });
      } else {
        await writeFile(file, before);
        electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] });
        opened = await handlers.get('hancraft:open')!(event);
      }
      expect(opened.path).toBe(file);
      // A different volume can appear at the old mount point. Only simulate the path change here.
      const movedFolder = scenario === 'renamed folder' || scenario === 'reused mount path';
      await rename(movedFolder ? folder : file, moved);
      if (scenario === 'reused mount path') await mkdir(folder);
      await expect(save(event, Array.from(edited), name, { mode: 'save', path: file, revision: opened.revision })).rejects.toThrow();
      expect(await readFile(movedFolder ? path.join(moved, name) : moved)).toEqual(before);
      if (scenario === 'renamed folder') await expect(readdir(folder)).rejects.toMatchObject({ code: 'ENOENT' });
      else expect(await readdir(folder)).toEqual([]);

      const copy = path.join(root, '사본.hwpx');
      electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: copy });
      await expect(save(event, Array.from(edited), name, { mode: 'saveAs' })).resolves.toMatchObject({ path: copy });
      expect(await readFile(copy)).toEqual(edited);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
