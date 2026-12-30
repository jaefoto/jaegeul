// @vitest-environment node
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

it.each([false, true])('saves a complete document when both metadata copies fail (partial copy: %s)', async partial => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-copy-'));
  const file = path.join(dir, '공유 문서.hwpx');
  try {
    const original = readFileSync('samples/01-korean.hwpx');
    const edited = readFileSync('samples/03-table.hwpx');
    writeFileSync(file, original);
    chmodSync(file, 0o640);
    const cleanStarts: boolean[] = [];
    const execFile = vi.fn((_program: string, args: string[], done: (error: Error) => void) => {
      const temporary = args[2];
      cleanStarts.push(!existsSync(temporary));
      if (partial) writeFileSync(temporary, original.subarray(0, 100));
      done(Object.assign(new Error('Metadata unsupported'), { code: 'ENOTSUP' }));
    });
    const local = createRequire(import.meta.url);
    const atomicWrite = runInNewContext(readFileSync(local.resolve('../electron/atomic-write.cjs'), 'utf8') +
      '\nmodule.exports.atomicWrite', {
      module: { exports: {} }, process: { platform: 'darwin' },
      require: (name: string) => name === 'node:child_process' ? { execFile } : local(name),
    });
    const beforeReplace = vi.fn(() => expect(readFileSync(file).equals(original)).toBe(true));
    await atomicWrite(file, edited, undefined, beforeReplace);
    expect(execFile.mock.calls.map(([program, args]) => [program, args[0], args[1]])).toEqual([
      ['/bin/cp', '-cp', file], ['/bin/cp', '-p', file],
    ]);
    expect(cleanStarts).toEqual([true, true]);
    expect(beforeReplace).toHaveBeenCalledOnce();
    expect(readFileSync(file).equals(edited)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o640);
    expect(readdirSync(dir)).toEqual([path.basename(file)]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
