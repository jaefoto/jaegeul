// @vitest-environment node
import { createHash } from 'node:crypto';
import { promises as fs, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

function documentBytes(text: string) {
  const files = unzipSync(readFileSync('samples/01-korean.hwpx'));
  const section = 'Contents/section0.xml';
  files[section] = strToU8(strFromU8(files[section]).replace(/<hp:t>[^<]+<\/hp:t>/, '<hp:t>' + text + '</hp:t>'));
  return Buffer.from(zipSync(files, { level: 0 }));
}
const revision = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

it.each(['replacement', 'in-place edit', 'metadata only'] as const)(
  'checks a same-length document before granting overwrite permission after a mid-read %s', async change => {
    const before = documentBytes('이전 본문');
    const synced = documentBytes('최신 본문');
    const edited = documentBytes('편집 본문');
    expect(before.length).toBe(synced.length);
    expect(revision(before)).not.toBe(revision(synced));
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'jaegeul-sync-read-'));
    const name = '동기화.hwpx';
    const file = path.join(dir, name);
    const stamp = new Date('2025-01-01T00:00:00Z');
    try {
      await fs.writeFile(file, before, { mode: 0o600 });
      await fs.utimes(file, stamp, stamp);
      const initial = await fs.stat(file);
      // The harness copies the fs methods when it loads main.cjs.
      const io: { readFile(file: string): Promise<Buffer> } = fs;
      const read = io.readFile.bind(io);
      const readFile = vi.spyOn(io, 'readFile').mockImplementationOnce(async target => {
        const bytes = await read(target);
        if (change === 'replacement') {
          const other = path.join(dir, 'incoming.hwpx');
          await fs.writeFile(other, synced);
          await fs.utimes(other, stamp, stamp);
          await fs.rename(other, file);
        } else if (change === 'in-place edit') {
          await fs.writeFile(file, synced);
        } else {
          await fs.chmod(file, 0o640);
        }
        return bytes;
      });
      const { electron, handlers, event } = desktopHarness();
      electron.dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [file] });
      const open = () => handlers.get('hancraft:open')!(event);
      const save = (version: string) => handlers.get('hancraft:save')!(event, [...edited], name,
        { mode: 'save', path: file, revision: version });
      const opening = open();
      if (change !== 'metadata only') {
        await expect.soft(opening).rejects.toThrow(/다시|바뀌|동기화|변경/);
        // Even a valid hash of the current file must not grant access after a failed open.
        await expect.soft(save(revision(synced))).rejects.toThrow(/경로/);
      }
      const opened = change === 'metadata only' ? await opening : await open();
      expect(readFile).toHaveBeenCalledWith(file);
      const current = await fs.stat(file);
      expect(current.size).toBe(initial.size);
      if (change === 'replacement') expect(current.ino).not.toBe(initial.ino);
      if (change !== 'in-place edit') expect(current.mtimeMs).toBe(initial.mtimeMs);
      const expected = change === 'metadata only' ? before : synced;
      expect((await read(file)).equals(expected)).toBe(true);
      expect(Buffer.from(opened.bytes).equals(expected)).toBe(true);
      expect(opened.revision).toBe(revision(expected));
      await save(opened.revision);
      expect((await read(file)).equals(edited)).toBe(true);
    } finally {
      vi.restoreAllMocks();
      await fs.rm(dir, { recursive: true, force: true });
    }
  },
);
