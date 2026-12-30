// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createDocument, saveHwpx } from '../src/core/hwpx';
import type { RecoveryBridge } from '../src/native';
import { Recovery } from '../src/rhwp/recovery';

const { createRecoveryStore } = createRequire(import.meta.url)('../electron/recovery-store.cjs');
const hwpx = (text: string) => saveHwpx(createDocument(), {
  type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

it.each(['원본', '복구본'])('%s에서 되돌린 뒤 다음 자동 저장이 끝나면 재시작해도 취소한 글이 남지 않습니다', async source => {
  const root = mkdtempSync(path.join(tmpdir(), 'jaegeul-undo-'));
  try {
    const store = createRecoveryStore(root);
    const bridge: RecoveryBridge = {
      recoveryRead: store.read, recoveryList: store.list, recoveryWrite: store.write,
      recoveryUse: async id => store.use(id), recoveryRemove: async id => store.remove(id),
    };
    const warn = vi.fn();
    const recovery = new Recovery(bridge, warn);
    const name = '기록.hwpx';
    const original = hwpx('저장한 글');
    writeFileSync(path.join(root, name), original);
    const restored = source === '복구본';
    const baseline = restored ? hwpx('저장한 글과 복원된 글') : original;
    const id = restored ? randomUUID() : null;
    if (id) {
      store.use(id);
      await store.write(id, name, baseline);
      await recovery.replace(id);
    }
    let bytes = hwpx('되돌릴 임시 편집');
    const context = { isDirty: true, composing: false, recoveryRevision: 1 };
    const studio = {
      commands: { context: async () => ({ ...context }), execute: vi.fn() },
      exportHwpx: async () => bytes,
      _request: async () => ({ bytes, recoveryRevision: context.recoveryRevision }),
    };
    const poll = (now: number) => recovery.poll(context, studio, name, () => true, now);
    await poll(0);
    await poll(1600);
    const active = store.current();
    expect(await store.read(active)).toEqual(bytes);
    // In the shipped Studio, handleUndo calls afterEdit. Both document-mutated
    // and document-changed advance the revision and mark the document dirty.
    bytes = baseline;
    context.recoveryRevision += 2;
    await poll(1900);
    await poll(3500);
    expect(warn).not.toHaveBeenCalled();
    expect(recovery.restored).toBe(restored);
    // Simulate process loss without the normal save/discard cleanup.
    store.use(null);
    const reopened = createRecoveryStore(root);
    expect(await reopened.list()).toMatchObject([{ id: id ?? active, broken: false }]);
    expect(await reopened.read(active)).toEqual(baseline);
    expect(readFileSync(path.join(root, name))).toEqual(Buffer.from(original));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
