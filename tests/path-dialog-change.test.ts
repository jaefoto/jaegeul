// @vitest-environment node
import { mkdtempSync, promises as fs, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

const pdf = readFileSync('tests/fixtures/office/editable-korean.pdf');
const original = readFileSync('samples/01-korean.hwpx');
const edited = readFileSync('samples/02-mixed-format.hwpx');
const other = readFileSync('samples/03-table.hwpx');

describe.each(['save', 'saveAs', 'pdf'] as const)('%s after the destination dialog closes', mode => {
  const name = mode === 'pdf' ? 'out.pdf' : 'out.hwpx';
  const before = mode === 'pdf' ? Buffer.concat([pdf, Buffer.from('\n% original\n')]) : original;
  const external = mode === 'pdf' ? Buffer.concat([pdf, Buffer.from('\n% external\n')]) : other;
  const output = mode === 'pdf' ? pdf : edited;

  async function attempt(exists: boolean, change: 'none' | 'temporary write' | 'PDF render') {
    const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-dialog-'));
    const file = path.join(dir, name);
    try {
      if (exists) writeFileSync(file, before);
      const { electron, event, handlers, win } = desktopHarness();
      electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: file });
      const outsideEdit = vi.fn(() => writeFileSync(file, external));
      win.webContents.printToPDF.mockImplementationOnce(async () => {
        if (change === 'PDF render') outsideEdit();
        return pdf;
      });
      if (change === 'temporary write') {
        const write = fs.writeFile.bind(fs);
        vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (target, data, options) => {
          await write(target, data, options);
          outsideEdit();
        });
      }
      const save = mode === 'pdf' ? handlers.get('hancraft:pdf')!(event)
        : handlers.get('hancraft:save')!(event, Array.from(output), name, { mode });
      if (change === 'none') {
        await expect(save).resolves.toEqual(mode === 'pdf' ? file : expect.objectContaining({ path: file }));
        expect(readFileSync(file).equals(output)).toBe(true);
      } else {
        await expect.soft(save).rejects.toThrow(/변경|바뀌|다른 이름|생겼|생성/);
        expect(outsideEdit).toHaveBeenCalledOnce();
        expect(readFileSync(file).equals(external)).toBe(true);
      }
      expect(readdirSync(dir)).toEqual([name]);
      expect(electron.dialog.showSaveDialog).toHaveBeenCalledOnce();
    } finally {
      vi.restoreAllMocks();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it.each([false, true])('preserves an external write during staging (already existed=%s)',
    exists => attempt(exists, 'temporary write'));
  it.each([false, true])('saves normally when the chosen destination is unchanged (already existed=%s)',
    exists => attempt(exists, 'none'));
  if (mode === 'pdf') {
    it.each([false, true])('preserves an external write during PDF rendering (already existed=%s)',
      exists => attempt(exists, 'PDF render'));
  }
});

it('does not export to a replacement directory created while the PDF was rendering', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'jaegeul-pdf-folder-'));
  const chosen = path.join(root, '선택한 폴더'), moved = path.join(root, '이전 위치');
  try {
    await fs.mkdir(chosen);
    const { handlers, event, electron, win } = desktopHarness();
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ filePath: path.join(chosen, '출력.pdf') });
    win.webContents.printToPDF.mockImplementationOnce(async () => {
      await fs.rename(chosen, moved);
      await fs.mkdir(chosen);
      return pdf;
    });
    await expect.soft(handlers.get('hancraft:pdf')!(event)).rejects.toThrow(/변경|다른 이름/);
    expect(readdirSync(moved)).toEqual([]);
    expect(readdirSync(chosen)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
