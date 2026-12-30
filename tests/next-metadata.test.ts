// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { accessSync, chmodSync, constants, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';

// With no ACL the clone is sufficient. Otherwise interrupt just the first
// preserving copy and check that the retry keeps real macOS metadata.
it.skipIf(process.platform !== 'darwin').each(['shared', 'ACL writable'])(
  'keeps tags and permits the next save after a transient metadata failure (%s)', async kind => {
    const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-retry-metadata-'));
    try {
      const file = path.join(dir, '편집 중.hwpx');
      const edited = readFileSync('samples/03-table.hwpx');
      const latest = readFileSync('samples/07-merged-table.hwpx');
      writeFileSync(file, readFileSync('samples/01-korean.hwpx'));
      const tag = 'com.apple.metadata:_kMDItemUserTags';
      execFileSync('/usr/bin/xattr', ['-w', tag, 'Review', file]);
      if (kind === 'ACL writable') execFileSync('/bin/chmod', ['+a', userInfo().username + ' allow write', file]);
      const mode = kind === 'shared' ? 0o640 : 0o444;
      chmodSync(file, mode);
      accessSync(file, constants.W_OK);
      const created = statSync(file, { bigint: true }).birthtimeNs;

      let cloned = false, interrupted = false;
      let copies = 0;
      function execFile(program: string, args: string[], done: (error: Error | null, result?: { stdout: string }) => void) {
        if (program === '/bin/cp' && args[0] === '-p') copies++;
        if (cloned && !interrupted && args[0] === '-p') {
          interrupted = true;
          done(Object.assign(new Error('interrupted copy'), { code: 'EINTR' }));
          return;
        }
        try {
          const stdout = execFileSync(program, args, { encoding: 'utf8' });
          if (args[0] === '-cp') cloned = true;
          done(null, { stdout });
        } catch (error) { done(error as Error); }
      }
      const local = createRequire(import.meta.url);
      const atomicWrite = runInNewContext(readFileSync(local.resolve('../electron/atomic-write.cjs'), 'utf8') +
        '\nmodule.exports.atomicWrite', {
        module: { exports: {} }, process,
        require: (name: string) => name === 'node:child_process' ? { execFile } : local(name),
      });
      await atomicWrite(file, edited);
      expect(cloned).toBe(true);
      expect(copies).toBe(kind === 'shared' ? 0 : 2);
      expect(interrupted).toBe(kind === 'ACL writable');
      expect(readFileSync(file).equals(edited)).toBe(true);
      expect.soft(statSync(file).mode & 0o777).toBe(mode);
      expect.soft(statSync(file, { bigint: true }).birthtimeNs).toBe(created);
      expect.soft(execFileSync('/usr/bin/xattr', [file], { encoding: 'utf8' })).toContain(tag);
      expect.soft(() => accessSync(file, constants.W_OK)).not.toThrow();
      await atomicWrite(file, latest);
      expect(copies).toBe(kind === 'shared' ? 0 : 3);
      expect(readFileSync(file).equals(latest)).toBe(true);
      expect(execFileSync('/usr/bin/xattr', ['-p', tag, file], { encoding: 'utf8' }).trim()).toBe('Review');
      expect(readdirSync(dir)).toEqual([path.basename(file)]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
);
