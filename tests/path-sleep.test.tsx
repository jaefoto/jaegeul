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

it.each(['rejected', 'incomplete'])('protects an unpolled edit when context is %s after a sleep gap and resumes recovery', async fault => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'] });
  const bytes = saveHwpx(createDocument(), {
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '잠들기 전 마지막 입력' }] }],
  });
  let dirty = false, offline = false;
  studio.create.mockResolvedValue({
    commands: { context: async () => {
      if (offline && fault === 'rejected') throw new Error('Studio timeout');
      if (offline) return {};
      return { isDirty: dirty, recoveryRevision: Number(dirty), composing: false };
    } },
    exportHwpx: async () => bytes,
    getSelectionContext: async () => ({ page: 1 }),
    hwpctrl: { call: async (method: string) => method === 'PageCount' ? 1 : '' },
    destroy() {},
  });
  const recoveryWrite = vi.fn(async () => {});
  window.hancraft = {
    platform: 'darwin', openFile: async () => null, saveFile: async () => null, exportPdf: async () => null,
    editAction: async () => {}, onCommand: () => () => {}, recoveryList: async () => [],
    recoveryRead: async () => bytes, recoveryUse: async () => {}, recoveryWrite, recoveryRemove: async () => {},
  };
  await act(async () => { render(<App />); });
  await advance(300);
  expect(screen.getByTestId('save-status').title).toBe('변경사항 없음');
  dirty = true;
  // No polling between the edit and wake. Inject a separate Studio failure on wake.
  vi.setSystemTime(Date.now() + 8 * 60 * 60 * 1000);
  offline = true;
  await advance(3600);
  expect(recoveryWrite).not.toHaveBeenCalled();
  expect(screen.getByTestId('save-status').title).toBe('변경사항 있음');
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
  expect(screen.getByRole('alert').textContent).toMatch(/복구|변경 상태/);
  offline = false;
  await advance(2400);
  expect(recoveryWrite).toHaveBeenCalledOnce();
  expect(recoveryWrite).toHaveBeenCalledWith(expect.any(String), expect.any(String), bytes);
  expect(screen.getByTestId('save-status').title).toBe('변경사항 있음');
});
