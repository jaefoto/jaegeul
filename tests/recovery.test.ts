// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { Recovery } from '../src/rhwp/recovery';

function setup(request?: (method: string, params: Record<string, unknown>) => Promise<unknown>) {
  const bridge = {
    recoveryRead: vi.fn(), recoveryList: vi.fn(), recoveryWrite: vi.fn(),
    recoveryUse: vi.fn(), recoveryRemove: vi.fn(),
  };
  const warning = vi.fn();
  const recovery = new Recovery(bridge, warning);
  const context = { isDirty: true, composing: false, recoveryRevision: 1 };
  const studio = {
    _request: request,
    exportHwpx: vi.fn(async () => new Uint8Array([1,2,3])),
    commands: { context: vi.fn(async () => ({ ...context })), execute: vi.fn() },
  };
  let valid = true;
  const poll = (time: number) => recovery.poll(context, studio, '실험 문서.hwpx', () => valid, time);
  return { bridge, recovery, context, studio, poll, warning, change: () => { valid = false; } };
}
it('saves once after idle, never when clean or during Korean composition', async () => {
  const { context, poll, studio, bridge } = setup();
  context.isDirty = false;
  await poll(0); await poll(2000);
  context.isDirty = context.composing = true;
  await poll(3000); await poll(25000);
  expect(studio.exportHwpx).not.toHaveBeenCalled();
  context.composing = false;
  await poll(25300); await poll(26000); await poll(50000);
  expect(bridge.recoveryWrite).toHaveBeenCalledTimes(1);
  expect(bridge.recoveryUse).toHaveBeenCalledWith(bridge.recoveryWrite.mock.calls[0][0]);
});
it('bounds the delay during continuous edits', async () => {
  const { context, poll, bridge } = setup();
  for (let i = 0; i < 20; i++) { context.recoveryRevision++; await poll(i * 1000); }
  expect(bridge.recoveryWrite).not.toHaveBeenCalled();
  context.recoveryRevision++; await poll(20000);
  expect(bridge.recoveryWrite).toHaveBeenCalledTimes(1);
});
it('counts the pagination flush included in the snapshot and starts the next idle timer afresh', async () => {
  const request = vi.fn();
  const { context, recovery, poll, studio, bridge } = setup(request);
  recovery.pages = 157;
  const bytes = new Uint8Array([1, 2, 3]);
  request.mockImplementation(async () => ({ recoveryRevision: ++context.recoveryRevision, bytes }));
  await poll(0); await poll(5000); await poll(5300); await poll(15000);
  expect(request).toHaveBeenCalledWith('exportHwpx', { includeRecoveryRevision: true });
  expect(request).toHaveBeenCalledOnce();
  expect(studio.exportHwpx).not.toHaveBeenCalled();
  expect(bridge.recoveryWrite).toHaveBeenCalledOnce();
  expect(bridge.recoveryWrite.mock.calls[0][2]).toBe(bytes);
  context.recoveryRevision++;
  await poll(90000);
  expect(request).toHaveBeenCalledOnce();
  await poll(95000);
  expect(bridge.recoveryWrite).toHaveBeenCalledTimes(2);
});
it('keeps edits arriving between the exported snapshot and the next context check', async () => {
  const request = vi.fn();
  const { context, poll, bridge } = setup(request);
  request.mockImplementationOnce(async () => {
    const snapshot = { recoveryRevision: ++context.recoveryRevision, bytes: new Uint8Array([1]) };
    context.recoveryRevision++;
    return snapshot;
  }).mockImplementationOnce(async () => ({ recoveryRevision: context.recoveryRevision, bytes: new Uint8Array([2]) }));
  await poll(0); await poll(1600); await poll(2000); await poll(3600); await poll(5600);
  expect(bridge.recoveryWrite.mock.calls.map(call => call[2][0])).toEqual([1, 2]);
});
it('keeps the conservative pre-export revision for older Studios returning bare bytes', async () => {
  const request = vi.fn();
  const { context, poll, bridge } = setup(request);
  request.mockImplementationOnce(async () => {
    context.recoveryRevision++;
    return new Uint8Array([1]);
  }).mockResolvedValueOnce([2]);
  await poll(0); await poll(1600); await poll(2000); await poll(3600); await poll(5600);
  expect(bridge.recoveryWrite.mock.calls.map(call => call[2][0])).toEqual([1, 2]);
});
it('defers if composition starts inside the Studio and retries a failed stamped write', async () => {
  const request = vi.fn();
  const { context, poll, bridge, warning } = setup(request);
  request.mockResolvedValueOnce(null).mockImplementation(async () => ({
    recoveryRevision: context.recoveryRevision, bytes: new Uint8Array([1]),
  }));
  await poll(0); await poll(1600);
  expect(bridge.recoveryWrite).not.toHaveBeenCalled();
  expect(warning).not.toHaveBeenCalled();
  bridge.recoveryWrite.mockRejectedValueOnce(new Error());
  await poll(2000); await poll(3600);
  expect(warning).toHaveBeenCalledOnce();
  await poll(12000); await poll(15000);
  expect(bridge.recoveryWrite).toHaveBeenCalledTimes(2);
});
it('discards a stamped snapshot when the active document is replaced', async () => {
  const request = vi.fn();
  const { context, recovery, poll, bridge } = setup(request);
  await recovery.replace('restored');
  request.mockImplementationOnce(async () => {
    await recovery.replace();
    return { recoveryRevision: context.recoveryRevision, bytes: new Uint8Array([1]) };
  }).mockImplementationOnce(async () => ({ recoveryRevision: context.recoveryRevision, bytes: new Uint8Array([2]) }));
  await poll(0); await poll(1600); await poll(2000); await poll(3600);
  expect(bridge.recoveryRemove).toHaveBeenCalledWith('restored');
  expect(bridge.recoveryWrite.mock.calls.map(call => call[2][0])).toEqual([2]);
});
it('refuses a stale export if a load begins in flight', async () => {
  const { studio, change, poll, bridge } = setup();
  studio.exportHwpx.mockImplementationOnce(async () => { change(); return new Uint8Array(1); });
  await poll(0); await poll(1600);
  expect(studio.exportHwpx).toHaveBeenCalledOnce();
  expect(bridge.recoveryWrite).not.toHaveBeenCalled();
});
it('rechecks composition after export and retries after it ends', async () => {
  const { studio, context, poll, bridge } = setup();
  studio.exportHwpx.mockImplementationOnce(async () => { context.composing = true; return new Uint8Array(1); });
  await poll(0); await poll(1600); await poll(1700);
  expect(bridge.recoveryWrite).not.toHaveBeenCalled();
  context.composing = false;
  await poll(3500);
  expect(bridge.recoveryWrite).toHaveBeenCalledOnce();
});
it('invalidates pending exports when the user discards changes', async () => {
  const { recovery, studio, poll, bridge } = setup();
  await recovery.replace('restored');
  expect(recovery.restored).toBe(true);
  studio.exportHwpx.mockImplementationOnce(async () => { await recovery.replace(); return new Uint8Array(1); });
  await poll(0); await poll(1600);
  expect(bridge.recoveryRemove).toHaveBeenCalledWith('restored');
  expect(recovery.restored).toBe(false);
  expect(bridge.recoveryWrite).not.toHaveBeenCalled();
  await poll(3000); await poll(4600);
  expect(bridge.recoveryWrite.mock.calls[0][0]).not.toBe('restored');
});
it('keeps the previous snapshot and retries failed writes without a flood of alerts', async () => {
  const { poll, warning, bridge } = setup();
  bridge.recoveryWrite.mockRejectedValueOnce(new Error()).mockRejectedValueOnce(new Error());
  await poll(0); await poll(1600); await poll(1800); await poll(12000); await poll(23000);
  expect(bridge.recoveryWrite).toHaveBeenCalledTimes(3);
  expect(bridge.recoveryRemove).not.toHaveBeenCalled();
  expect(warning).toHaveBeenCalledOnce();
});
it.each([[75, 5000, 60000], [381, 8000, 90000]])('allows more idle time on %i pages, with a bounded deadline', async (pages, idle, deadline) => {
  const { context, poll, bridge, recovery } = setup();
  recovery.pages = pages;
  await poll(0); await poll(idle - 1);
  expect(bridge.recoveryWrite).not.toHaveBeenCalled();
  await poll(idle);
  for (let i = 0; i < deadline; i += 1000) {
    context.recoveryRevision++;
    await poll(idle + 1000 + i);
  }
  expect(bridge.recoveryWrite).toHaveBeenCalledOnce();
  await poll(idle + 1000 + deadline);
  expect(bridge.recoveryWrite).toHaveBeenCalledTimes(2);
});

it('updates an already written dirty draft once when Save As finishes after a later edit', async () => {
  const { context, recovery, studio, bridge, poll } = setup();
  await poll(0);
  await poll(1600);
  const [id, oldName, originalBytes] = bridge.recoveryWrite.mock.calls[0];
  expect(oldName).toBe('실험 문서.hwpx');
  for (const time of [4500, 7500])
    await recovery.poll(context, studio, '저장한 사본.hwpx', () => true, time);
  expect(bridge.recoveryWrite).toHaveBeenCalledTimes(2);
  expect(bridge.recoveryWrite).toHaveBeenLastCalledWith(id, '저장한 사본.hwpx', originalBytes);
  expect(studio.exportHwpx).toHaveBeenCalledTimes(2);
});
