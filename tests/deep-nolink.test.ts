// @vitest-environment node
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';

const { atomicWrite } = createRequire(import.meta.url)('../electron/atomic-write.cjs');

it('keeps the file created during final validation when the volume cannot link', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'jaegeul-nolink-'));
  try {
    const name = '공동 작업.hwpx';
    const file = path.join(dir, name);
    const external = await fs.readFile('samples/03-table.hwpx');
    const edited = await fs.readFile('samples/07-merged-table.hwpx');
    const link = vi.spyOn(fs, 'link').mockRejectedValue(
      Object.assign(new Error('unsupported'), { code: 'ENOTSUP' }));
    // The native save handler awaits a path check after the failed link.
    // A second process can finish creating the chosen file in that interval.
    const create = vi.fn(() => fs.writeFile(file, external, { flag: 'wx' }));
    const beforeReplace = async () => {
      if (link.mock.calls.length && !create.mock.calls.length) await create();
    };
    await expect.soft(atomicWrite(file, edited, undefined, beforeReplace))
      .rejects.toThrow(/다른 이름|이미|충돌|변경/);
    expect(create).toHaveBeenCalledOnce();
    expect((await fs.readFile(file)).equals(external)).toBe(true);
    expect(await fs.readdir(dir)).toEqual([name]);

    const retry = path.join(dir, '다른 이름.hwpx');
    await atomicWrite(retry, edited, undefined, beforeReplace);
    expect((await fs.readFile(retry)).equals(edited)).toBe(true);
    expect((await fs.readFile(file)).equals(external)).toBe(true);
    expect((await fs.readdir(dir)).sort()).toEqual([name, path.basename(retry)].sort());
  } finally {
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
