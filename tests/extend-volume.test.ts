// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  rmdirSync, statSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

// Opt in explicitly: only the private image created below is mounted or detached.
it.runIf(process.platform === 'darwin' && process.env.JAEGEUL_VOLUME_TEST === '1')(
  'keeps the original on a full, disconnected and read-only volume and saves after reconnection', async () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'jaegeul-volume-')));
    const image = path.join(root, 'fixture.dmg');
    const mount = path.join(root, 'volume');
    const docs = path.join(mount, 'docs');
    const file = path.join(docs, 'edit.hwpx');
    const MiB = 1024 * 1024;
    const disk = (...args: string[]) => execFileSync('/usr/bin/hdiutil', args, { timeout: 30_000 });
    const mounted = () => existsSync(mount) && statSync(mount).dev !== statSync(root).dev;
    const attach = (mode: '-readwrite' | '-readonly') => {
      mkdirSync(mount, { recursive: true });
      disk('attach', mode, '-nobrowse', '-noautoopen', '-mountpoint', mount, image);
      expect(mounted()).toBe(true);
    };
    const detach = () => {
      if (mounted()) disk('detach', mount);
      expect(mounted()).toBe(false);
    };
    try {
      disk('create', '-size', '20m', '-fs', 'HFS+', '-volname', 'JaegeulTest', image);
      attach('-readwrite');
      mkdirSync(docs);
      const original = readFileSync('samples/03-table.hwpx');
      const edited = readFileSync('samples/07-merged-table.hwpx');
      writeFileSync(file, original);
      const { handlers, event, electron } = desktopHarness();
      electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
      const { revision } = await handlers.get('hancraft:open')!(event);
      const save = (bytes: Uint8Array) => handlers.get('hancraft:save')!(event, Array.from(bytes),
        path.basename(file), { mode: 'save', path: file, revision });
      const unchanged = () => {
        expect(readFileSync(file).equals(original)).toBe(true);
        expect(readdirSync(docs)).toEqual([path.basename(file)]);
      };

      // Bound all allocation to the new image. Leave room for metadata and
      // the staging copy, but insufficient space for the larger edited package.
      const { blocks, bavail, bsize } = statfsSync(mount);
      expect(blocks * bsize).toBeLessThanOrEqual(20 * MiB);
      expect(bavail * bsize).toBeGreaterThan(2 * MiB);
      const filler = path.join(mount, 'filler');
      writeFileSync(filler, Buffer.alloc(bavail * bsize - MiB, 1));
      const large = zipSync({ ...unzipSync(edited), 'BinData/test.bin': new Uint8Array(2 * MiB) }, { level: 0 });
      await expect(save(large)).rejects.toMatchObject({ code: 'ENOSPC' });
      unchanged();
      unlinkSync(filler);

      detach();
      await expect(save(edited)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(existsSync(docs)).toBe(false);
      attach('-readonly');
      unchanged();
      await expect(save(edited)).rejects.toMatchObject({ code: expect.stringMatching(/^(EROFS|EACCES)$/) });
      unchanged();

      detach();
      attach('-readwrite');
      unchanged();
      await expect(save(edited)).resolves.toMatchObject({ path: file });
      expect(readFileSync(file).equals(edited)).toBe(true);
      expect(readdirSync(docs)).toEqual([path.basename(file)]);
    } finally {
      // A failed detach leaves the test image intact. Never recursively remove a mount.
      detach();
      if (existsSync(mount)) rmdirSync(mount);
      if (existsSync(image)) unlinkSync(image);
      rmdirSync(root);
    }
  }, 240_000,
);
