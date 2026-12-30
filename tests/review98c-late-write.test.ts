// @vitest-environment node
import { mkdtempSync, promises as fs, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

it('preserves an in-place edit during the final alias check after hashing', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-late-write-'));
  const file = path.join(dir, '원본.hwpx'), alias = path.join(dir, '바로가기.hwpx');
  try {
    const initial = readFileSync('samples/01-korean.hwpx');
    const external = readFileSync('samples/08-two-sections.hwpx');
    const edited = readFileSync('samples/03-table.hwpx');
    expect(external.length).not.toBe(initial.length);
    writeFileSync(file, initial);
    symlinkSync(file, alias);
    const inode = statSync(file).ino;
    const realpath = fs.realpath.bind(fs);
    const resolve = vi.spyOn(fs, 'realpath');
    const { electron, handlers, event } = desktopHarness();
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [alias] });
    const { revision } = await handlers.get('hancraft:open')!(event);
    let checks = 0;
    resolve.mockImplementation(async (name, options) => {
      const result = await realpath(name, options);
      if (name === alias && ++checks === 2) {
        writeFileSync(file, external);
        expect(statSync(file).ino).toBe(inode);
      }
      return result;
    });
    const save = handlers.get('hancraft:save')!(event, [...edited], '바로가기.hwpx',
      { mode: 'save', path: alias, revision });
    await expect.soft(save).rejects.toThrow(/변경|다른 이름/);
    expect(checks).toBe(2);
    expect(readFileSync(file).equals(external)).toBe(true);
    expect(readdirSync(dir)).toHaveLength(2);
  } finally {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  }
});
