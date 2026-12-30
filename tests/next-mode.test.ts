// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { accessSync, chmodSync, constants, mkdtempSync, promises as fs, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';

const { atomicWrite } = createRequire(import.meta.url)('../electron/atomic-write.cjs');
const original = readFileSync('samples/01-korean.hwpx');
const edited = readFileSync('samples/03-table.hwpx');

it.skipIf(process.platform !== 'darwin').each([
  ['staging', 0o644, 0o600, false],
  ['validation', 0o600, 0o640, false],
  ['validation', 0o644, 0o444, true],
  ['validation', 0o644, 0o444, false],
] as const)('honours the latest permissions during %s (%i to %i, ACL grant %s)', async (phase, start, end, acl) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-late-mode-'));
  const file = path.join(dir, '공유.hwpx');
  try {
    writeFileSync(file, original);
    chmodSync(file, start);
    if (acl) execFileSync('/bin/chmod', ['+a', userInfo().username + ' allow write', file]);
    const initial = statSync(file);
    const change = vi.fn(() => {
      chmodSync(file, end);
      expect(statSync(file).mtimeMs).toBe(initial.mtimeMs);
      expect(readFileSync(file).equals(original)).toBe(true);
    });
    // Both points occur after the preserving copy acquired its original mode.
    if (phase === 'staging') {
      const writeFile = fs.writeFile.bind(fs);
      vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (target, bytes, options) => {
        await writeFile(target, bytes, options);
        change();
      });
    }
    const save = atomicWrite(file, edited, undefined, async () => {
      if (phase === 'validation') change();
    });
    const writable = () => accessSync(file, constants.W_OK);
    if (end === 0o444 && !acl) {
      await expect.soft(save).rejects.toThrow();
      expect.soft(statSync(file).ino).toBe(initial.ino);
      expect.soft(readFileSync(file).equals(original)).toBe(true);
      expect.soft(writable).toThrow();
    } else {
      await save;
      expect(readFileSync(file).equals(edited)).toBe(true);
      expect(writable).not.toThrow();
    }
    expect(change).toHaveBeenCalledOnce();
    expect(statSync(file).mode & 0o777).toBe(end);
    expect(readdirSync(dir)).toEqual([path.basename(file)]);
  } finally {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.skipIf(process.platform !== 'darwin')('does not publish a read-only clone if write access now depends on a new ACL', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-new-acl-'));
  const file = path.join(dir, '공유.hwpx');
  try {
    writeFileSync(file, original);
    const save = atomicWrite(file, edited, undefined, async () => {
      execFileSync('/bin/chmod', ['+a', userInfo().username + ' allow write', file]);
      chmodSync(file, 0o444);
      accessSync(file, constants.W_OK);
    });
    await expect(save).rejects.toMatchObject({ code: 'EACCES' });
    expect(readFileSync(file).equals(original)).toBe(true);
    expect(readdirSync(dir)).toEqual([path.basename(file)]);
    expect(statSync(file).mode & 0o777).toBe(0o444);
    accessSync(file, constants.W_OK);
    await atomicWrite(file, edited);
    expect(readFileSync(file).equals(edited)).toBe(true);
    accessSync(file, constants.W_OK);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
