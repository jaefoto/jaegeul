// @vitest-environment node
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

const { atomicWrite } = createRequire(import.meta.url)('../electron/atomic-write.cjs');

it.each([
  ['hwpx', 'EACCES'], ['pdf', 'EMLINK'],
])('publishes a new %s when only hard links are refused with %s', async (ext, code) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'jaegeul-share-'));
  try {
    const name = '문서.' + ext, file = path.join(dir, name);
    const input = await fs.readFile(ext === 'pdf' ? 'tests/fixtures/office/editable-korean.pdf' : 'samples/03-table.hwpx');
    const { handlers, event, electron, win } = desktopHarness();
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: file });
    win.webContents.printToPDF.mockResolvedValueOnce(input);
    const link = vi.spyOn(fs, 'link').mockRejectedValueOnce(Object.assign(new Error(code), { code }));
    if (ext === 'pdf') await expect(handlers.get('hancraft:pdf')!(event)).resolves.toBe(file);
    else await expect(handlers.get('hancraft:save')!(event, [...input], name, { mode: 'save' }))
      .resolves.toMatchObject({ path: file });
    expect(link).toHaveBeenCalledOnce();
    expect((await fs.readFile(file)).equals(input)).toBe(true);
    expect(await fs.readdir(dir)).toEqual([name]);
  } finally {
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it.each(['parent symlink', 'NFD filename'])('reserves a missing destination through a %s until publication', async alias => {
  if (alias === 'NFD filename' && process.platform !== 'darwin') return;
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'jaegeul-reserve-'));
  try {
    const folder = path.join(dir, 'original'), link = path.join(dir, 'alias');
    await fs.mkdir(folder);
    await fs.symlink(folder, link, 'dir');
    const name = '공동작업.hwpx';
    const file = path.join(folder, name);
    const other = alias === 'parent symlink' ? path.join(link, name) : path.join(folder, name.normalize('NFD'));
    const first = await fs.readFile('samples/03-table.hwpx');
    const second = await fs.readFile('samples/08-two-sections.hwpx');
    vi.spyOn(fs, 'link').mockRejectedValue(Object.assign(new Error('no links'), { code: 'ENOTSUP' }));
    // Both choosers observed a missing file. The first writer is validating
    // its renderer after the link failure when the second writer arrives.
    let checks = 0;
    const validate = async () => {
      if (++checks !== 2) return;
      await expect(atomicWrite(other, second)).rejects.toThrow(/저장 중|다른 창|충돌/);
    };
    await atomicWrite(file, first, undefined, validate);
    expect(checks).toBe(2);
    expect((await fs.readFile(other)).equals(first)).toBe(true);
    expect(await fs.readdir(folder)).toHaveLength(1);
  } finally {
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
