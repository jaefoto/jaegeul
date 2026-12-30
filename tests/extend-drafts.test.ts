// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { createRecoveryStore } = require('../electron/recovery-store.cjs');
const sample = readFileSync('samples/09-mixed-page-sizes.hwpx');
const next = readFileSync('samples/07-merged-table.hwpx');
const id = randomUUID();
let root: string;
const restart = () => createRecoveryStore(root);

beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'jaegeul-drafts-')); });
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

it('keeps the previous draft if the next HWPX ends halfway through the ZIP end record', async () => {
  const app = restart();
  app.use(id);
  await app.write(id, '여러 쪽.hwpx', sample);
  const end = next.lastIndexOf('PK\x05\x06');
  expect(end).toBeGreaterThan(4);
  const truncated = next.subarray(0, end + 4);
  expect(() => unzipSync(truncated)).toThrow();
  await expect.soft(app.write(id, '표.hwpx', truncated)).rejects.toThrow();
  expect(Buffer.from(await restart().read(id)).equals(sample)).toBe(true);
});

it('accepts a complete HWPX even when its ZIP comment ends with a second signature', async () => {
  const app = restart();
  app.use(id);
  const end = next.lastIndexOf('PK\x05\x06');
  const comment = Buffer.from('note PK\x05\x06');
  const bytes = Buffer.concat([next.subarray(0, end + 22), comment]);
  bytes.writeUInt16LE(comment.length, end + 20);
  expect(Object.keys(unzipSync(bytes))).toEqual(Object.keys(unzipSync(next)));
  await app.write(id, '표.hwpx', bytes);
  expect(Buffer.from(await restart().read(id)).equals(bytes)).toBe(true);
});

it.each(['open', 'lstat'])('offers the draft after a transient %s failure during listing', async step => {
  const app = restart();
  app.use(id);
  await app.write(id, '여러 쪽.hwpx', sample);
  const recovered = restart();
  const fs = require('node:fs');
  const failure = Object.assign(new Error('잠시 읽기 실패'), { code: 'EIO' });
  if (step === 'open') {
    vi.spyOn(fs.promises, 'open').mockRejectedValueOnce(failure);
  } else {
    const lstat = fs.lstatSync;
    let failed = false;
    vi.spyOn(fs, 'lstatSync').mockImplementation((...args: unknown[]) => {
      if (!failed && args[0] === path.join(root, 'Recovery', id + '.draft')) {
        failed = true;
        throw failure;
      }
      return lstat(...args);
    });
  }
  const listed = await recovered.list();
  expect(Buffer.from(await recovered.read(id)).equals(sample)).toBe(true);
  expect(listed).toMatchObject([{ id, broken: false }]);
});
