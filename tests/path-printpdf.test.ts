import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

it('rejects a PDF dialog result targeting an open HWPX before rendering or replacing it', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-pdf-'));
  try {
    const source = path.join(dir, '원본.hwpx');
    const original = readFileSync('samples/01-korean.hwpx');
    const pdf = readFileSync('tests/fixtures/office/editable-korean.pdf');
    writeFileSync(source, original);
    const { event, handlers, electron, win } = desktopHarness();
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [source] });
    await handlers.get('hancraft:open')!(event);
    win.webContents.printToPDF.mockResolvedValue(pdf);
    const exportPdf = () => handlers.get('hancraft:pdf')!(event);
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: source });
    await expect.soft(exportPdf()).rejects.toThrow(/PDF/i);
    expect(readFileSync(source).equals(original)).toBe(true);
    expect(win.webContents.printToPDF).not.toHaveBeenCalled();

    const output = path.join(dir, '사본.PDF');
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true });
    await expect(exportPdf()).resolves.toBeNull();
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: output });
    await expect(exportPdf()).resolves.toBe(output);
    expect(readFileSync(output)).toEqual(pdf);
    expect(win.webContents.printToPDF).toHaveBeenCalledTimes(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
