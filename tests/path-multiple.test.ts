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
let root: string;
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'jaegeul-shared-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

// Independent Electron main processes use the same userData directory. B opens
// A's snapshot, then A autosaves again while B still has the earlier content.
it.each(['delete in the list', 'remove after restore', 'autosave after restore'])(
  'protects a newer recovery snapshot from a second editor trying to %s', async action => {
    const a = createRecoveryStore(root);
    const b = createRecoveryStore(root);
    const id = randomUUID();
    const name = '공동 작업.hwpx';
    a.use(id);
    await a.write(id, name, original);
    expect(await b.list()).toMatchObject([{ id, name }]);
    if (action !== 'delete in the list') {
      expect(Buffer.from(await b.read(id))).toEqual(original);
      b.use(id);
    }
    await a.write(id, name, edited);
    if (action === 'delete in the list') {
      expect(() => b.remove(id)).toThrow();
    } else if (action === 'remove after restore') {
      expect(() => b.remove(id)).toThrow();
    } else {
      await expect(b.write(id, name, original)).rejects.toThrow();
    }
    expect(Buffer.from(await createRecoveryStore(root).read(id))).toEqual(edited);
  },
);
