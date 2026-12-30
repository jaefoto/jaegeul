import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, saveHwpx } from '../src/core/hwpx';

const studio = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true, createDocumentStudio: studio.create,
}));

afterEach(() => { cleanup(); delete window.hancraft; vi.useRealTimers(); vi.resetAllMocks(); });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it.each([
  ['missing revision', { composing: false }],
  ['negative revision', { composing: false, recoveryRevision: -1 }],
  ['fractional revision', { composing: false, recoveryRevision: 1.5 }],
  ['missing composition status', { recoveryRevision: 2 }],
] as const)('warns when dirty edits cannot be recovered after wake (%s), then writes the latest bytes', async (_, partial) => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'] });
  const snapshot = (text: string) => saveHwpx(createDocument(), {
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  });
  let bytes = snapshot('이전 입력');
  let status: Record<string, unknown> = { composing: false, recoveryRevision: 1 };
  const exportHwpx = vi.fn(async () => bytes);
  studio.create.mockResolvedValue({
    commands: { context: async () => ({ isDirty: true, ...status }) }, exportHwpx,
    getSelectionContext: async () => ({ page: 1 }),
    hwpctrl: { call: async (method: string) => method === 'PageCount' ? 1 : '' },
    destroy() {},
  });
  const recoveryWrite = vi.fn(async (_id: string, _name: string, _bytes: Uint8Array) => {});
  window.hancraft = {
    platform: 'darwin', openFile: async () => null, saveFile: async () => null, exportPdf: async () => null,
    editAction: async () => {}, onCommand: () => () => {}, recoveryList: async () => [],
    recoveryRead: async () => bytes, recoveryUse: async () => {}, recoveryWrite, recoveryRemove: async () => {},
  };
  await act(async () => { render(<App />); });
  await advance(2100);
  expect(recoveryWrite).toHaveBeenCalledOnce();
  const [id, name] = recoveryWrite.mock.calls[0];
  expect(recoveryWrite.mock.calls[0][2]).toEqual(bytes);

  // A gap alone does not imply a failed Studio call. Inject a partial reply
  // that still reports a dirty document, so the ordinary close guard works.
  bytes = snapshot('절전 직전 추가 입력');
  vi.setSystemTime(Date.now() + 8 * 60 * 60 * 1000);
  status = { composing: true };
  await advance(2100);
  expect(screen.queryByRole('alert')).toBeNull();
  status = partial;
  await advance(600);
  expect(screen.queryByRole('alert')).toBeNull();
  await advance(1800);
  expect(exportHwpx).toHaveBeenCalledOnce();
  expect(recoveryWrite).toHaveBeenCalledOnce();
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
  expect(screen.getByRole('alert').textContent).toContain('자동 복구');

  status = { composing: false, recoveryRevision: 2 };
  await advance(2400);
  expect(recoveryWrite).toHaveBeenCalledTimes(2);
  expect(recoveryWrite).toHaveBeenLastCalledWith(id, name, bytes);
});
