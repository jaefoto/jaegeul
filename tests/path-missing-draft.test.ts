// @vitest-environment node
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const { createRecoveryStore } = createRequire(import.meta.url)('../electron/recovery-store.cjs');
const original = readFileSync('samples/01-korean.hwpx');
const edited = readFileSync('samples/03-table.hwpx');
const name = '공동 작업.hwpx';
let root: string;
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'jaegeul-missing-draft-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function sharedDraft() {
  const writer = createRecoveryStore(root);
  const reader = createRecoveryStore(root);
  const id = randomUUID();
  writer.use(id);
  await writer.write(id, name, original);
  expect(await reader.list()).toMatchObject([{ id, name }]);
  return { writer, reader, id };
}

it('resumes autosaving edits after another editor removed the last snapshot', async () => {
  const { writer, reader, id } = await sharedDraft();
  reader.remove(id);
  expect(await createRecoveryStore(root).list()).toEqual([]);
  await writer.write(id, name, edited);
  expect(Buffer.from(await createRecoveryStore(root).read(id))).toEqual(edited);
});

it('allows Don’t Save after another editor already removed the draft', async () => {
  const { writer, reader, id } = await sharedDraft();
  reader.remove(id);
  expect(() => writer.discardCurrent()).not.toThrow();
  expect(writer.current()).toBeNull();
  await expect(writer.write(id, name, edited)).rejects.toThrow();
  expect(await createRecoveryStore(root).list()).toEqual([]);
});

it('allows Don’t Save in a stale editor without removing a newer snapshot', async () => {
  const { writer, reader, id } = await sharedDraft();
  expect(Buffer.from(await reader.read(id))).toEqual(original);
  reader.use(id);
  await writer.write(id, name, edited);
  expect(() => reader.discardCurrent()).not.toThrow();
  expect(reader.current()).toBeNull();
  await expect(reader.write(id, name, original)).rejects.toThrow();
  expect(Buffer.from(await createRecoveryStore(root).read(id))).toEqual(edited);
});

it('rejects a stale list selection without granting deletion of the unseen replacement', async () => {
  const { writer, reader, id } = await sharedDraft();
  await writer.write(id, '변경된 복구본.hwpx', edited);
  await expect(reader.read(id)).rejects.toThrow();
  expect(() => reader.remove(id)).toThrow();
  expect(Buffer.from(await createRecoveryStore(root).read(id))).toEqual(edited);
  expect(await reader.list()).toMatchObject([{ id, name: '변경된 복구본.hwpx' }]);
  expect(Buffer.from(await reader.read(id))).toEqual(edited);
});
