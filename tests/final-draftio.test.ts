// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, promises as fs, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { createRecoveryStore } = createRequire(import.meta.url)('../electron/recovery-store.cjs');
const bytes = readFileSync('samples/01-korean.hwpx');
const id = randomUUID();
let root: string;

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'jaegeul-draft-io-'));
  const writer = createRecoveryStore(root);
  writer.use(id);
  await writer.write(id, '안전.hwpx', bytes);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

it.each(['list', 'read'])('waits for temporary storage contention to clear during %s', async operation => {
  const reader = createRecoveryStore(root);
  if (operation === 'read') await reader.list();
  const open = fs.open.bind(fs);
  const busy = Object.assign(new Error('저장 장치 사용 중'), { code: 'EBUSY' });
  let available = false;
  const attempts = vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
    if (!available) {
      setTimeout(() => { available = true; }, 0);
      throw busy;
    }
    return open(...args);
  });
  if (operation === 'list') await expect(reader.list()).resolves.toMatchObject([{ id, broken: false }]);
  else await expect(reader.read(id)).resolves.toEqual(new Uint8Array(bytes));
  expect(attempts).toHaveBeenCalledTimes(2);
});

it.each([['EIO', 2], ['EACCES', 1]] as const)('limits retries on %s and leaves the draft intact', async (code, count) => {
  const reader = createRecoveryStore(root);
  await reader.list();
  const error = Object.assign(new Error('읽기 실패'), { code });
  const open = vi.spyOn(fs, 'open').mockRejectedValue(error);
  await expect(reader.read(id)).rejects.toMatchObject({ code });
  expect(open).toHaveBeenCalledTimes(count);
  open.mockRestore();
  await expect(reader.read(id)).resolves.toEqual(new Uint8Array(bytes));
});

it('does not offer to discard a directory named like a draft', async () => {
  const other = randomUUID();
  const folder = path.join(root, 'Recovery', other + '.draft');
  mkdirSync(folder);
  const nested = path.join(folder, '보관.hwpx');
  writeFileSync(nested, bytes);
  const reader = createRecoveryStore(root);
  const listed = await reader.list();
  expect(listed).toMatchObject([{ id, broken: false }, { id: other, unavailable: true, broken: false }]);
  await expect(reader.read(other)).rejects.toMatchObject({ code: 'EISDIR' });
  await expect(reader.read(id)).resolves.toEqual(new Uint8Array(bytes));
  expect(readFileSync(nested)).toEqual(bytes);
});
