// @vitest-environment node
import { Recovery } from '../src/rhwp/recovery';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const local = createRequire(import.meta.url);
const { createRecoveryStore } = local('../electron/recovery-store.cjs');
const { atomicWrite } = local('../electron/atomic-write.cjs');
const original = readFileSync('samples/01-korean.hwpx');
const edited = readFileSync('samples/03-table.hwpx');
let root: string;
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'jaegeul-switch-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

it.each(['other', 'detach', 'back'])('discards a late staged write after switch to %s', async kind => {
  const id = randomUUID(), next = randomUUID();
  let switchNow = false;
  const writer = createRecoveryStore(root, (target: string, bytes: Buffer, commit: (temp: string) => boolean) =>
    atomicWrite(target, bytes, (temp: string) => {
      if (switchNow) {
        writer.use(kind === 'detach' ? null : next);
        if (kind === 'back') writer.use(id);
      }
      return commit(temp);
    }));
  writer.use(id);
  await writer.write(id, '원본.hwpx', original);
  switchNow = true;
  await writer.write(id, '늦은 사본.hwpx', edited);
  expect(Buffer.from(await createRecoveryStore(root).read(id)).equals(original)).toBe(true);
  expect(writer.current()).toBe(kind === 'detach' ? null : kind === 'back' ? id : next);
  switchNow = false;
  writer.use(id);
  await writer.write(id, '다시 저장.hwpx', edited);
  expect(Buffer.from(await createRecoveryStore(root).read(id)).equals(edited)).toBe(true);
});

it('cannot use a conflict write to replace an existing or inactive draft', async () => {
  const a = randomUUID(), b = randomUUID();
  const store = createRecoveryStore(root);
  store.use(a);
  await store.write(a, '첫째.hwpx', original);
  store.use(b);
  await store.write(b, '둘째.hwpx', edited);
  await expect(store.write(a, '덮어쓰기.hwpx', edited, b)).rejects.toThrow();
  await expect(store.write(randomUUID(), '다른 문서.hwpx', edited, a)).rejects.toThrow();
  expect(store.current()).toBe(b);
  expect(Buffer.from(await createRecoveryStore(root).read(a)).equals(original)).toBe(true);
});

it.skipIf(process.platform !== 'darwin').each(['ENOENT', 'ENOLCK'])(
  'can keep editing if lock acquisition reports %s when activating a known draft', async code => {
    const fs: typeof import('node:fs') = local('node:fs');
    const writer = createRecoveryStore(root);
    const reader = createRecoveryStore(root, undefined, { protectActive: true });
    const id = randomUUID();
    writer.use(id);
    await writer.write(id, '첫째.hwpx', original);
    await reader.read(id);
    const open = vi.spyOn(fs, 'openSync').mockImplementationOnce(file => {
      if (code === 'ENOENT') fs.unlinkSync(file);
      throw Object.assign(new Error(code), { code });
    });
    try {
      expect(() => reader.use(id)).not.toThrow();
      expect(open).toHaveBeenCalledOnce();
    } finally { open.mockRestore(); }
    try {
      await reader.write(id, '수정.hwpx', edited);
      expect(Buffer.from(await createRecoveryStore(root).read(id)).equals(edited)).toBe(true);
    } finally { reader.use(null); }
  },
);

it('warns and retries the same revision if the recovery directory vanishes just before commit', async () => {
  let attempts = 0;
  const writer = createRecoveryStore(root, (target: string, bytes: Buffer, commit: (temp: string) => boolean) =>
    atomicWrite(target, bytes, (temp: string) => {
      if (++attempts === 1) rmSync(path.join(root, 'Recovery'), { recursive: true });
      return commit(temp);
    }));
  const warn = vi.fn();
  const recovery = new Recovery({
    recoveryList: writer.list, recoveryRead: writer.read, recoveryWrite: writer.write,
    recoveryUse: async id => writer.use(id), recoveryRemove: async id => writer.remove(id),
  }, warn);
  const state = { isDirty: true, composing: false, recoveryRevision: 1 };
  const studio = {
    commands: { context: async () => state, execute: vi.fn() },
    exportHwpx: async () => edited,
  };
  const poll = (now: number) => recovery.poll(state, studio, '문서.hwpx', () => true, now);
  await poll(0);
  await poll(1600);
  expect.soft(warn).toHaveBeenCalledOnce();
  expect(await writer.list()).toEqual([]);
  await poll(11599);
  expect(attempts).toBe(1);
  await poll(11600);
  await poll(22000);
  expect(attempts).toBe(2);
  const restarted = createRecoveryStore(root);
  expect(await restarted.list()).toMatchObject([{ id: writer.current(), broken: false }]);
  expect(Buffer.from(await restarted.read(writer.current())).equals(edited)).toBe(true);
});
