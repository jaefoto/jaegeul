// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

const original = readFileSync('samples/01-korean.hwpx');
const edited = readFileSync('samples/03-table.hwpx');
const parts = unzipSync(edited);
delete parts['Contents/section0.xml'];

describe.each(['save', 'saveAs'] as const)('HWPX export through %s', mode => {
  it.each([
    ['empty export', new Uint8Array()],
    ['truncated export', edited.subarray(0, -12)],
    ['archive without body', zipSync(parts)],
  ] as [string, Uint8Array][])('protects the previous file and permits retry (%s)', async (_, bytes) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-bad-export-'));
    try {
      const name = '작업.hwpx';
      const file = path.join(dir, name);
      writeFileSync(file, original);
      const before = statSync(file);
      const { electron, handlers, event } = desktopHarness();
      electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] });
      const { revision } = await handlers.get('hancraft:open')!(event);
      electron.dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: file });
      const write = (value: Uint8Array) => handlers.get('hancraft:save')!(event, Array.from(value), name,
        mode === 'save' ? { mode, path: file, revision } : { mode });
      await expect.soft(write(bytes)).rejects.toThrow(/문서|HWPX|파일|저장/);
      expect.soft(readFileSync(file).equals(original)).toBe(true);
      expect(statSync(file).ino).toBe(before.ino);
      expect(readdirSync(dir)).toEqual([name]);

      // The last good revision must still authorize saving a complete re-export.
      await expect(write(edited)).resolves.toMatchObject({
        path: file, revision: createHash('sha256').update(edited).digest('hex'),
      });
      expect(readFileSync(file).equals(edited)).toBe(true);
      expect(readdirSync(dir)).toEqual([name]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
