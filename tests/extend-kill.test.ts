// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

const { createRecoveryStore } = createRequire(import.meta.url)('../electron/recovery-store.cjs');

// Stop only this child. Intercept both rename APIs before loading the real writers
// so the test exercises their complete staging, flush and pre-commit checks.
const writer = `
  const fs = require('node:fs');
  const path = require('node:path');
  const assert = require('node:assert/strict');
  const [root, id, kind, phase] = process.argv.slice(1);
  const dest = kind === 'draft' ? path.join(root, 'Recovery', id + '.draft') : path.join(root, 'original.hwpx');
  const bytes = fs.readFileSync('samples/07-merged-table.hwpx');
  const intercept = rename => function (from, to) {
    if (to !== dest) return rename(from, to);
    assert.equal(path.dirname(from), path.dirname(dest));
    assert.ok(fs.readFileSync(from).subarray(-bytes.length).equals(bytes));
    if (phase === 'before') process.kill(process.pid, 'SIGKILL');
    return rename(from, to);
  };
  fs.renameSync = intercept(fs.renameSync);
  fs.promises.rename = intercept(fs.promises.rename);
  async function write() {
    if (kind === 'draft') {
      const store = require('./electron/recovery-store.cjs').createRecoveryStore(root);
      await store.read(id);
      store.use(id);
      await store.write(id, '새 복구본', bytes);
    } else {
      await require('./electron/atomic-write.cjs').atomicWrite(dest, bytes);
    }
    if (phase === 'after') process.kill(process.pid, 'SIGKILL');
  }
  write().catch(error => { console.error(error); process.exitCode = 1; });
`;

it.each([
  ['document', 'before'], ['draft', 'before'], ['document', 'after'],
])('reads the last committed bytes after SIGKILL of the %s writer %s replacement', async (kind, phase) => {
  const root = mkdtempSync(path.join(tmpdir(), 'jaegeul-kill-'));
  try {
    const id = randomUUID();
    const file = path.join(root, 'original.hwpx');
    const original = readFileSync('samples/05-opaque-preservation.hwpx');
    const draft = readFileSync('samples/08-two-sections.hwpx');
    writeFileSync(file, original);
    const store = createRecoveryStore(root);
    store.use(id);
    await store.write(id, '이전 복구본', draft);

    const child = spawnSync(process.execPath, ['-e', writer, root, id, kind, phase],
      { encoding: 'utf8', timeout: 10000 });
    expect(child.error).toBeUndefined();
    expect(child.signal, child.stderr).toBe('SIGKILL');
    const expected = phase === 'after' ? readFileSync('samples/07-merged-table.hwpx') : original;
    expect(readFileSync(file).equals(expected)).toBe(true);
    const restarted = createRecoveryStore(root);
    expect(await restarted.list()).toMatchObject([{ id, name: '이전 복구본', broken: false }]);
    expect(Buffer.from(await restarted.read(id)).equals(draft)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
