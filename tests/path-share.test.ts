// @vitest-environment node
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';

const main = createRequire(import.meta.url).resolve('../electron/main.cjs');
const local = createRequire(main);
const fs: typeof import('node:fs/promises') = local('node:fs/promises');

it('does not report a committed save as failed when the share disconnects after rename', async () => {
  const { atomicWrite } = local('./atomic-write.cjs');
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'jaegeul-rename-'));
  const file = path.join(dir, '공유.hwpx');
  try {
    await fs.writeFile(file, 'before');
    const remove = vi.spyOn(fs, 'rm').mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'EIO' }));
    await expect(atomicWrite(file, Buffer.from('after'))).resolves.toBeUndefined();
    expect(remove).not.toHaveBeenCalled();
    expect(await fs.readFile(file, 'utf8')).toBe('after');
    expect(await fs.readdir(dir)).toEqual([path.basename(file)]);
  } finally {
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
