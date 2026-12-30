// @vitest-environment node
import { chmodSync, mkdtempSync, promises as fs, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

const original = readFileSync('samples/01-korean.hwpx');
const first = readFileSync('samples/03-table.hwpx');
const next = readFileSync('samples/08-two-sections.hwpx');
const name = '공유.hwpx';
let dir: string, file: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-access-'));
  file = path.join(dir, name);
  writeFileSync(file, original);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function host() {
  const { handlers, electron, event } = desktopHarness();
  const dialog = electron.dialog.showSaveDialog.mockResolvedValueOnce({ filePath: file });
  const save = (bytes: Buffer, options: object) => handlers.get('hancraft:save')!(event, [...bytes], name, options);
  return { dialog, save };
}

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'asks where to save again after Save As to a write-only file', async () => {
    chmodSync(file, 0o200);
    const copy = path.join(dir, '다음.hwpx');
    const { dialog, save } = host();
    dialog.mockResolvedValueOnce({ filePath: copy });
    const saved = await save(first, { mode: 'saveAs' });
    expect(saved.path).toBe(file);
    expect(statSync(file).mode & 0o777).toBe(0o200);
    // App keeps a direct overwrite target only if the main process gave it a revision.
    const options = saved.revision ? { path: saved.path, revision: saved.revision } : {};
    await expect(save(next, { mode: 'save', ...options })).resolves.toMatchObject({ path: copy });
    expect(dialog).toHaveBeenCalledTimes(2);
    chmodSync(file, 0o600);
    expect(readFileSync(file)).toEqual(first);
    expect(readFileSync(copy)).toEqual(next);
  },
);

it.each(['EPERM', 'ENOENT', 'ELOOP'])('handles %s while reading the chosen target for Save As', async code => {
  // The IPC harness snapshots fs methods, so inject the first open error before creating it.
  const read = vi.spyOn(fs, 'open').mockRejectedValueOnce(Object.assign(new Error(code), { code }));
  const { save } = host();
  const result = save(first, { mode: 'saveAs' });
  if (code === 'EPERM') {
    await expect(result).resolves.toMatchObject({ path: file });
    expect(readFileSync(file)).toEqual(first);
  } else {
    await expect(result).rejects.toThrow(/변경|다른 이름|바뀌/);
    expect(readFileSync(file)).toEqual(original);
  }
  expect(read.mock.calls[0][0]).toBe(file);
  expect(readdirSync(dir)).toEqual([name]);
});

it.each([true, false])('tracks a zero-byte destination by identity even when size, time and hash agree (replaced %s)', async replace => {
  const timestamp = new Date('2026-01-01T00:00:00Z');
  const empty = (target: string) => {
    writeFileSync(target, '');
    utimesSync(target, timestamp, timestamp);
  };
  empty(file);
  const before = statSync(file);
  const write = fs.writeFile.bind(fs);
  let replacement: number | undefined;
  vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (target, bytes, options) => {
    await write(target, bytes, options);
    if (!replace) return;
    const incoming = path.join(dir, '새 항목');
    empty(incoming);
    renameSync(incoming, file);
    const current = statSync(file);
    expect(current.mtimeMs).toBe(before.mtimeMs);
    replacement = current.ino;
    expect(replacement).not.toBe(before.ino);
  });
  const result = host().save(first, { mode: 'saveAs' });
  if (replace) {
    await expect(result).rejects.toThrow(/변경|다른 이름|바뀌/);
    expect(statSync(file)).toMatchObject({ ino: replacement, size: 0 });
  } else {
    await expect(result).resolves.toMatchObject({ path: file });
    expect(readFileSync(file)).toEqual(first);
  }
  expect(readdirSync(dir)).toEqual([name]);
});
