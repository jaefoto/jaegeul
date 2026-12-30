// @vitest-environment node
import { mkdirSync, mkdtempSync, promises as fs, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

it('stops direct Save when the parent link moves just after its initial lookup', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-parent-'));
  const a = path.join(dir, 'A'), b = path.join(dir, 'B'), link = path.join(dir, '현재');
  const name = '보고서.hwpx', file = path.join(link, name);
  try {
    const source = readFileSync('samples/01-korean.hwpx');
    for (const folder of [a, b]) {
      mkdirSync(folder);
      writeFileSync(path.join(folder, name), source);
    }
    symlinkSync(a, link);
    const { electron, handlers, event } = desktopHarness();
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
    const { revision, targetKey } = await handlers.get('hancraft:open')!(event);
    let moved = false;
    const stat = fs.stat.bind(fs);
    vi.spyOn(fs, 'stat').mockImplementation(async (target, options) => {
      const result = await stat(target, options);
      if (target === link && !moved) {
        moved = true;
        unlinkSync(link);
        symlinkSync(b, link);
      }
      return result;
    });
    const save = handlers.get('hancraft:save')!(event, [...readFileSync('samples/03-table.hwpx')], name,
      { mode: 'save', path: file, revision, targetKey });
    await expect.soft(save).rejects.toThrow(/변경|다른 이름/);
    expect(moved).toBe(true);
    for (const folder of [a, b]) {
      expect(readFileSync(path.join(folder, name)).equals(source)).toBe(true);
      expect(readdirSync(folder)).toEqual([name]);
    }
  } finally {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  }
});
