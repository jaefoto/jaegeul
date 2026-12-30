// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { access, chmod, constants, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

describe.skipIf(process.platform !== 'darwin')('macOS document permissions and metadata', () => {
  it.each(['shared', 'ACL writable', 'read only'] as const)('saves according to effective access (%s)', async kind => {
    const dir = await mkdtemp(path.join(tmpdir(), 'jaegeul-metadata-'));
    try {
      const name = '공유.hwpx';
      const file = path.join(dir, name);
      const original = await readFile('samples/01-korean.hwpx');
      const edited = await readFile('samples/03-table.hwpx');
      await writeFile(file, original);
      const tag = 'com.apple.metadata:_kMDItemUserTags';
      execFileSync('/usr/bin/xattr', ['-w', tag, 'Red', file]);
      if (kind === 'ACL writable') execFileSync('/bin/chmod', ['+a', userInfo().username + ' allow write', file]);
      const mode = kind === 'shared' ? 0o644 : 0o444;
      await chmod(file, mode);
      const before = await stat(file, { bigint: true });
      expect(Number(before.mode) & 0o777).toBe(mode);
      const writable = () => access(file, constants.W_OK);
      if (kind === 'read only') await expect(writable()).rejects.toMatchObject({ code: 'EACCES' });
      else await writable();

      const { electron, handlers, event } = desktopHarness();
      electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] });
      const opened = await handlers.get('hancraft:open')!(event);
      const saving = handlers.get('hancraft:save')!(event, Array.from(edited), opened.name,
        { mode: 'save', path: opened.path, revision: opened.revision });
      if (kind === 'read only') {
        await expect(saving).rejects.toThrow();
        expect((await readFile(file)).equals(original)).toBe(true);
        await expect(writable()).rejects.toMatchObject({ code: 'EACCES' });
      } else {
        await saving;
        expect((await readFile(file)).equals(edited)).toBe(true);
        await writable();
      }
      const after = await stat(file, { bigint: true });
      expect.soft(Number(after.mode) & 0o777).toBe(mode);
      expect.soft(after.birthtimeNs).toBe(before.birthtimeNs);
      expect(execFileSync('/usr/bin/xattr', ['-p', tag, file], { encoding: 'utf8' }).trim()).toBe('Red');
      expect(await readdir(dir)).toEqual([name]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
