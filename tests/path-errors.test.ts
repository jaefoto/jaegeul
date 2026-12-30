// @vitest-environment node
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const fs: typeof import('node:fs/promises') = require('node:fs/promises');
const { atomicWrite } = require('../electron/atomic-write.cjs');
const before = Buffer.from('original');
const edited = Buffer.from('edited document');
let dir: string;
let file: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), 'jaegeul-write-'));
  file = path.join(dir, 'original.hwpx');
  await fs.writeFile(file, before);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(dir, { recursive: true, force: true });
});

it('does not replace a read-only file even when its directory is writable', async () => {
  await fs.chmod(file, 0o444);
  await expect(atomicWrite(file, edited)).rejects.toThrow();
  expect((await fs.stat(file)).mode & 0o777).toBe(0o444);
  expect(await fs.readFile(file)).toEqual(before);
  expect(await fs.readdir(dir)).toEqual([path.basename(file)]);
  await fs.chmod(file, 0o600);
  await atomicWrite(file, edited);
  expect(await fs.readFile(file)).toEqual(edited);
});

it.each(['ENOSPC', 'EACCES', 'EROFS'])('reports %s and preserves the original for retry', async code => {
  const write = fs.writeFile;
  vi.spyOn(fs, 'writeFile').mockImplementationOnce(async temporary => {
    if (code === 'ENOSPC') await write(temporary, edited.subarray(0, 3));
    throw Object.assign(new Error(code), { code });
  });
  await expect(atomicWrite(file, edited)).rejects.toMatchObject({ code });
  expect(await fs.readFile(file)).toEqual(before);
  expect(await fs.readdir(dir)).toEqual([path.basename(file)]);
  await atomicWrite(file, edited);
  expect(await fs.readFile(file)).toEqual(edited);
});

it('keeps the storage failure visible if removing a partial temporary file also fails', async () => {
  const write = fs.writeFile;
  vi.spyOn(fs, 'writeFile').mockImplementationOnce(async temporary => {
    await write(temporary, edited.subarray(0, 3));
    throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
  });
  vi.spyOn(fs, 'rm').mockRejectedValueOnce(Object.assign(new Error('EIO'), { code: 'EIO' }));
  await expect(atomicWrite(file, edited)).rejects.toMatchObject({
    code: 'ENOSPC', message: expect.stringMatching(/ENOSPC.*EIO/),
  });
  expect(await fs.readFile(file)).toEqual(before);
});
