import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';

const studio = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true, createDocumentStudio: studio.create,
}));

afterEach(() => { cleanup(); delete window.hancraft; vi.useRealTimers(); vi.resetAllMocks(); });
const poll = (count = 1) => act(async () => { await vi.advanceTimersByTimeAsync(count * 300); });
const clean = { isDirty: false, composing: false, recoveryRevision: 0, canUndo: true, zoom: 1.25 };

async function start() {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'] });
  const context = vi.fn<() => Promise<unknown>>().mockResolvedValue(clean);
  studio.create.mockResolvedValue({
    commands: { context }, getSelectionContext: async () => ({ page: 1 }),
    hwpctrl: { call: async (method: string) => method === 'PageCount' ? 1 : '' }, destroy() {},
  });
  window.hancraft = {
    platform: 'darwin',
    openFile: async () => null, saveFile: async () => null, exportPdf: async () => null,
    editAction: async () => {}, onCommand: () => () => {}, recoveryList: async () => [],
    recoveryRead: async () => new Uint8Array(), recoveryUse: async () => {},
    recoveryWrite: async () => {}, recoveryRemove: async () => {},
  };
  await act(async () => { render(<App />); });
  await poll();
  expect(screen.getByTestId('save-status').title).toBe('변경사항 없음');
  expect(screen.getByTestId('zoom-value').textContent).toBe('125%');
  return { context };
}

it.each([null, undefined, {}])('protects close and retains the toolbar on context %j', async response => {
  const { context } = await start();
  const undo = screen.getByRole('button', { name: '되돌리기' }) as HTMLButtonElement;
  expect(undo.disabled).toBe(false);
  context.mockResolvedValue(response);
  await poll();
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
  expect(screen.getByTestId('save-status').title).toBe('변경사항 있음');
  expect(undo.disabled).toBe(false);
  await poll(2);
  expect(screen.getByRole('alert').textContent).toContain('자동 복구');
  context.mockResolvedValue(clean);
  await poll();
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
});

it('keeps the last finite zoom when Studio reports NaN', async () => {
  const { context } = await start();
  context.mockResolvedValue({ ...clean, zoom: NaN, isDirty: true });
  await poll();
  expect(screen.getByTestId('zoom-value').textContent).toBe('125%');
  expect(screen.getByTestId('save-status').title).toBe('변경사항 있음');
});

