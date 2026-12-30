// @vitest-environment node
import { mkdtemp, readFile, readlink, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { importHwp } from '../src/core/hwp-import';
import { importOffice } from '../src/core/office-import';
import { desktopHarness } from './fixtures/desktopHarness';

it.each(['pdf', 'hwpx'])('allows another export to a new copy created at the former source path (%s)', async ext => {
  const dir = await mkdtemp(path.join(tmpdir(), 'jaegeul-moved-source-'));
  try {
    const source = path.join(dir, '원본.' + ext), moved = path.join(dir, '이동.' + ext);
    const original = await readFile(ext === 'pdf' ? 'tests/fixtures/office/editable-korean.pdf' : 'tests/fixtures/hwp/10-import.hwp');
    const { event, handlers, electron, win } = desktopHarness();
    await writeFile(source, original);
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [source] });
    await handlers.get('hancraft:open')!(event);
    await rename(source, moved);
    const save = async (filePath: string, sample: string) => {
      electron.dialog.showSaveDialog.mockResolvedValueOnce({ filePath });
      const bytes = await readFile(sample);
      if (ext === 'pdf') {
        win.webContents.printToPDF.mockResolvedValueOnce(Buffer.concat([original, Buffer.from('% ' + sample)]));
        return handlers.get('hancraft:pdf')!(event);
      }
      return handlers.get('hancraft:save')!(event, [...bytes], '변환.hwpx', { mode: 'saveAs' });
    };
    await save(source, 'samples/01-korean.hwpx');
    const first = await readFile(source);
    await save(source, 'samples/03-table.hwpx');
    expect((await readFile(source)).equals(first)).toBe(false);
    await expect(save(moved, 'samples/01-korean.hwpx')).rejects.toThrow(/원본/);
    expect((await readFile(moved)).equals(original)).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// The dialog can return the imported source itself. In particular, a binary
// HWP misnamed .hwpx passes an extension filter intended for the new copy.
it.each([
  ['HWP', 'direct'], ['HWP', 'symlink'], ['PDF', 'direct'], ['PDF', 'symlink'],
  ['HWP', 'replaced'], ['PDF', 'replaced'],
] as const)('keeps the imported %s when its %s path is selected as output', async (kind, via) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'jaegeul-import-source-'));
  try {
    const pdf = kind === 'PDF';
    const ext = pdf ? '.pdf' : '.hwpx';
    const source = path.join(dir, '원본' + ext);
    const chosen = via === 'symlink' ? path.join(dir, '바로가기' + ext) : source;
    const copy = path.join(dir, '사본' + ext);
    const before = await readFile(pdf ? 'tests/fixtures/office/editable-korean.pdf' : 'tests/fixtures/hwp/10-import.hwp');
    await writeFile(source, before);
    if (via === 'symlink') await symlink(path.basename(source), chosen);
    let ino = (await stat(source)).ino;
    const { event, handlers, electron, win } = desktopHarness();
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [source] });
    const opened = await handlers.get('hancraft:open')!(event);
    expect(opened.revision).toBeUndefined();
    const bytes = new Uint8Array(opened.bytes);
    const imported = pdf ? await importOffice(bytes, opened.name) : await importHwp(bytes, opened.name);
    expect(imported.warnings.join(' ')).toMatch(/원본/);
    const expected = via === 'replaced' ? Buffer.concat([before, Buffer.from('\n% updated externally\n')]) : before;
    if (via === 'replaced') {
      await writeFile(copy, expected);
      await rename(copy, source);
      ino = (await stat(source)).ino;
    }
    // Keep the simulated printToPDF output distinct from the input.
    const rendered = Buffer.concat([before, Buffer.from('\n% printed copy\n')]);
    const output = 'source' in imported ? Buffer.from(imported.source) : rendered;
    win.webContents.printToPDF.mockResolvedValue(rendered);
    const write = () => pdf ? handlers.get('hancraft:pdf')!(event)
      : handlers.get('hancraft:save')!(event, [...output], imported.name, { mode: 'saveAs' });
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ filePath: chosen }).mockResolvedValueOnce({ filePath: copy });
    const error = await write().then(() => null, (e: Error) => e);
    expect.soft((await readFile(source)).equals(expected)).toBe(true);
    expect.soft((await stat(source)).ino).toBe(ino);
    expect.soft(error?.message).toMatch(/원본|사본|다른 이름/);
    if (via === 'symlink') expect(await readlink(chosen)).toBe(path.basename(source));
    await write();
    expect((await readFile(copy)).equals(output)).toBe(true);
    expect((await readFile(source)).equals(expected)).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
