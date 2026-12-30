// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdtempSync, promises as fs, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RecoveryBridge } from '../src/native';
import { Recovery } from '../src/rhwp/recovery';
import { desktopHarness } from './fixtures/desktopHarness';

const name = '같이 연 문서.hwpx';
const first = readFileSync('samples/01-korean.hwpx');
const other = readFileSync('samples/03-table.hwpx');
const edited = readFileSync('samples/07-merged-table.hwpx');
const latest = readFileSync('samples/09-mixed-page-sizes.hwpx');
let root: string;
const close: (() => void)[] = [];
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'jaegeul-recovery-conflict-')); });
afterEach(() => {
  for (const release of close.splice(0)) release();
  rmSync(root, { recursive: true, force: true });
});

function editor(current = () => true, afterFork = () => {}) {
  const { electron, ready, win, handlers, event } = desktopHarness(true, '', name, true);
  electron.app.getPath.mockReturnValue(root);
  ready();
  close.push(() => win.on.mock.calls.find(call => call[0] === 'closed')![1]());
  async function invoke(method: keyof RecoveryBridge, ...args: unknown[]) {
    try { return await handlers.get('hancraft:' + method)!(event, ...args); }
    catch (error) {
      // An ipcRenderer.invoke rejection can arrive with only the message.
      throw new Error(`Error invoking remote method 'hancraft:${method}': ${String(error)}`);
    }
  }
  const bridge: RecoveryBridge = {
    recoveryList: () => invoke('recoveryList'),
    recoveryRead: id => invoke('recoveryRead', id),
    recoveryWrite: async (id, title, bytes, previous?: string) => {
      await invoke('recoveryWrite', id, title, bytes, previous);
      if (previous) afterFork();
    },
    recoveryUse: id => invoke('recoveryUse', id),
    recoveryRemove: id => invoke('recoveryRemove', id),
  };
  const warning = vi.fn();
  const recovery = new Recovery(bridge, warning);
  const state = { isDirty: true, composing: false, recoveryRevision: 1 };
  const studio = {
    commands: { context: async () => ({ ...state }), execute: vi.fn() },
    exportHwpx: async () => state.recoveryRevision === 1 ? edited : latest,
  };
  const poll = (time: number) => recovery.poll(state, studio, name, current, time);
  return { bridge, warning, recovery, state, poll };
}

it.skipIf(process.platform !== 'darwin')('keeps the new draft ID if polling pauses during a successful fork', async () => {
  let enabled = true;
  const a = editor(), b = editor(() => enabled, () => { enabled = false; });
  const id = randomUUID();
  await a.recovery.replace(id);
  await a.bridge.recoveryWrite(id, name, first);
  await b.bridge.recoveryRead(id);
  await b.recovery.replace(id);
  await b.poll(0);
  await b.poll(1600);
  expect(enabled).toBe(false);
  const reader = editor().bridge;
  expect(await reader.recoveryList()).toHaveLength(2);
  // The other editor exits without discarding. Only our own copy may be removed.
  await a.bridge.recoveryUse(null);
  enabled = true;
  await b.recovery.replace();
  expect(await reader.recoveryList()).toMatchObject([{ id }]);
  expect(Buffer.from(await reader.recoveryRead(id)).equals(first)).toBe(true);
});

it('recovers both editors after the other window replaces their shared draft', async () => {
  const a = editor(), b = editor(), id = randomUUID();
  await a.recovery.replace(id);
  await a.bridge.recoveryWrite(id, name, first);
  expect(Buffer.from(await b.bridge.recoveryRead(id)).equals(first)).toBe(true);
  await a.bridge.recoveryWrite(id, name, other);
  await b.recovery.replace(id);

  // The second editor is now stale. Waiting out the normal retry interval
  // alone cannot grant it permission to update the first editor's version.
  for (const now of [0, 1600, 2000, 12000]) await b.poll(now);
  const restart = editor().bridge;
  const drafts = await restart.recoveryList();
  expect(Buffer.from(await restart.recoveryRead(id)).equals(other)).toBe(true);
  expect(drafts).toHaveLength(2);
  const separate = drafts.find(draft => draft.id !== id)!;
  expect(Buffer.from(await restart.recoveryRead(separate.id)).equals(edited)).toBe(true);
  expect(b.recovery.restored).toBe(true);
  expect(b.warning.mock.calls.flat().join(' ')).toMatch(/다른 창|충돌|별도/);

  // Further changes and final cleanup must be confined to the new copy.
  b.state.recoveryRevision++;
  for (const now of [13000, 22000, 34000]) await b.poll(now);
  const next = editor().bridge;
  expect(await next.recoveryList()).toHaveLength(2);
  expect(Buffer.from(await next.recoveryRead(separate.id)).equals(latest)).toBe(true);
  expect(await b.recovery.replace()).toBe(true);
  expect(await next.recoveryList()).toMatchObject([{ id }]);
  expect(Buffer.from(await next.recoveryRead(id)).equals(other)).toBe(true);
});

it('retries a temporary storage failure with the existing recovery ID', async () => {
  const a = editor(), id = randomUUID();
  await a.recovery.replace(id);
  await a.bridge.recoveryWrite(id, name, first);
  const write = vi.spyOn(a.bridge, 'recoveryWrite').mockRejectedValueOnce(new Error('저장 공간을 확인해 주세요.'));
  for (const now of [0, 1600, 2000, 12000]) await a.poll(now);
  expect(write.mock.calls.map(([key]) => key)).toEqual([id, id]);
  const next = editor().bridge;
  expect(await next.recoveryList()).toMatchObject([{ id }]);
  expect(Buffer.from(await next.recoveryRead(id)).equals(edited)).toBe(true);
});

it('recognizes a lock conflict delivered by Electron without its code', async () => {
  const a = editor(), id = randomUUID();
  await a.recovery.replace(id);
  await a.bridge.recoveryWrite(id, name, first);
  const write = vi.spyOn(a.bridge, 'recoveryWrite').mockRejectedValueOnce(
    new Error("Error invoking remote method 'hancraft:recoveryWrite': Error: 다른 창에서 이 복구본을 사용 중입니다."));
  await a.poll(0);
  await a.poll(1600);
  expect(write).toHaveBeenCalledTimes(2);
  const fork = write.mock.calls[1][0];
  expect(fork).not.toBe(id);
  const reader = editor().bridge;
  expect(Buffer.from(await reader.recoveryRead(id)).equals(first)).toBe(true);
  expect(Buffer.from(await reader.recoveryRead(fork)).equals(edited)).toBe(true);
});

it.skipIf(process.platform !== 'darwin')('keeps the previous lock and retries its ID after publication fails', async () => {
  const a = editor(), id = randomUUID();
  await a.recovery.replace(id);
  await a.bridge.recoveryWrite(id, name, first);
  const write = vi.spyOn(a.bridge, 'recoveryWrite').mockRejectedValueOnce(
    new Error('다른 창에서 복구본을 변경했습니다. 문서를 다른 이름으로 저장해 주세요.'));
  const staging = vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(Object.assign(new Error('full'), { code: 'ENOSPC' }));
  try {
    await a.poll(0);
    await a.poll(1600);
    expect(staging).toHaveBeenCalledOnce();
  } finally { staging.mockRestore(); }
  const otherWindow = editor().bridge;
  expect(await otherWindow.recoveryList()).toMatchObject([{ id }]);
  await expect.soft(otherWindow.recoveryRemove(id)).rejects.toThrow(/사용 중/);
  expect(a.recovery.restored).toBe(true);
  await a.poll(12000);
  expect(write.mock.calls[1][0]).not.toBe(id);
  expect(write.mock.calls[2][0]).toBe(id);
  const reader = editor().bridge;
  expect(await reader.recoveryList()).toMatchObject([{ id }]);
  expect(Buffer.from(await reader.recoveryRead(id)).equals(edited)).toBe(true);
});

it.skipIf(process.platform !== 'darwin').each([true, false])(
  'cleans up the fork if Save finishes before its IPC reply (other editor active=%s)', async active => {
    const a = editor(), id = randomUUID();
    let cleanup: ReturnType<Recovery['replace']> | undefined;
    const b = editor(() => true, () => {
      if (!active) void a.bridge.recoveryUse(null);
      cleanup = b.recovery.replace();
    });
    await a.recovery.replace(id);
    await a.bridge.recoveryWrite(id, name, first);
    await b.bridge.recoveryRead(id);
    await b.recovery.replace(id);
    await b.poll(0);
    await b.poll(1600);
    expect.soft(await cleanup).toBe(true);
    const reader = editor().bridge;
    expect(await reader.recoveryList()).toMatchObject([{ id }]);
    expect(Buffer.from(await reader.recoveryRead(id)).equals(first)).toBe(true);
  },
);
