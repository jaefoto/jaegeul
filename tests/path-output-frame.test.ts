// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

it.each(['save', 'pdf'])('drops a stale %s dialog after a renderer crash', async mode => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-crash-'));
  try {
    const file = path.join(dir, mode === 'pdf' ? 'old.pdf' : 'old.hwpx');
    const original = readFileSync(mode === 'pdf' ? 'tests/fixtures/office/editable-korean.pdf' : 'samples/01-korean.hwpx');
    writeFileSync(file, original);
    const { win, handlers, electron, event, ready } = desktopHarness(true, '', '새 문서.hwpx', true);
    electron.app.getPath.mockReturnValue(dir);
    ready();
    let choose!: () => void;
    electron.dialog.showSaveDialog.mockImplementationOnce(() => new Promise(resolve => {
      choose = () => resolve({ canceled: false, filePath: file });
    }));
    win.webContents.printToPDF.mockResolvedValue(Buffer.concat([original, Buffer.from('\n% different')]));
    const output = handlers.get('hancraft:' + mode)!(event, [...readFileSync('samples/03-table.hwpx')], 'old.hwpx', { mode: 'saveAs' });
    win.webContents.on.mock.calls.find(call => call[0] === 'render-process-gone')![1]({}, { reason: 'crashed' });
    choose();
    await expect.soft(output).rejects.toThrow(/창|화면/);
    expect(readFileSync(file).equals(original)).toBe(true);
    expect(win.webContents.printToPDF).not.toHaveBeenCalled();
    await expect(handlers.get('hancraft:save')!(event, [...original], 'old.hwpx',
      { mode: 'save', path: file })).rejects.toThrow(/경로/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
