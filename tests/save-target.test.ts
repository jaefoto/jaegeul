// @vitest-environment node
import { appendFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';
import { makePackage } from './fixtures/savePackages';

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'jaegeul-target-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));
const bytes = [...makePackage('empty manifest')];

it('does not replace another kind of file behind an .hwpx link', async () => {
  const sheet = path.join(root, '중요.xlsx'), link = path.join(root, '별칭.hwpx');
  writeFileSync(sheet, 'sheet'); symlinkSync(sheet, link);
  const { handlers, event, electron } = desktopHarness();
  electron.dialog.showSaveDialog.mockResolvedValue({ filePath: link });
  await expect(handlers.get('hancraft:save')!(event, bytes, '새 문서.hwpx', { mode: 'saveAs' })).rejects.toThrow(/형식/);
  expect(readFileSync(sheet, 'utf8')).toBe('sheet');
});

it('warns before replacing an original that grew past the open limit elsewhere', async () => {
  const file = path.join(root, '보고서.hwpx'); writeFileSync(file, Uint8Array.from(bytes));
  const { handlers, event, electron } = desktopHarness();
  electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
  const opened = await handlers.get('hancraft:open')!(event);
  appendFileSync(file, Buffer.alloc(33 * 1024 * 1024));
  const size = readFileSync(file).length;
  await expect(handlers.get('hancraft:save')!(event, bytes, opened.name,
    { mode: 'save', path: opened.path, revision: opened.revision })).rejects.toThrow(/변경/);
  electron.dialog.showSaveDialog.mockResolvedValue({ filePath: file });
  electron.dialog.showMessageBox.mockClear();
  electron.dialog.showMessageBox.mockResolvedValue({ response: 1 });
  await handlers.get('hancraft:save')!(event, bytes, opened.name, { mode: 'saveAs' });
  expect(electron.dialog.showMessageBox).toHaveBeenCalled();
  expect(readFileSync(file).length).toBe(size);
});
