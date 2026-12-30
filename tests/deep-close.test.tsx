import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument } from '../src/core/hwpx';

const createStudio = vi.hoisted(() => vi.fn());
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true, createDocumentStudio: createStudio,
}));
afterEach(() => { cleanup(); delete window.hancraft; vi.useRealTimers(); });

it.each([
  ['file.open', 'edit'], ['file.open', 'composition'], ['file.open', 'clean'],
  ['file.new', 'edit'], ['file.new', 'composition'], ['file.new', 'clean'],
])('keeps the native close check valid through %s (%s)', async (action, state) => {
    // Run before the 300 ms poll. Main awaits a snapshot, then retries close,
    // which triggers a separate synchronous beforeunload in the renderer.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let release!: () => void;
    const reply = new Promise<void>(resolve => { release = resolve; });
    let epoch = 0, dirty = false, composing = false;
    const loadFile = vi.fn(async () => {
      epoch++;
      await reply;
      return { pageCount: 1 };
    });
    const context = vi.fn(async () => ({ isDirty: dirty, composing }));
    createStudio.mockResolvedValue({
      loadFile, commands: { context }, destroy() {},
      getDocumentState: async () => ({ documentEpoch: epoch }),
      getSelectionContext: async () => ({ page: 1, documentEpoch: epoch }),
    });
    let command!: (id: string) => void;
    window.hancraft = {
      platform: 'darwin', exportPdf: async () => null, editAction: async () => {},
      saveFile: async () => null,
      openFile: async () => ({
        path: '/docs/첫째.hwpx', name: '첫째.hwpx', bytes: Array.from(createDocument().source),
        revision: 'a'.repeat(64),
      }),
      onCommand(listener) { command = listener; return () => {}; },
    };
    await act(async () => { render(<App />); });
    await act(async () => { command(action); });
    expect(loadFile).toHaveBeenCalledOnce();
    const check = window.__jaegeulRefreshDirtyBeforeClose!;
    const canLeave = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    // The iframe has swapped documents but has yet to deliver the load reply.
    dirty = state === 'edit';
    composing = state === 'composition';
    context.mockClear();
    await act(async () => { expect(await check()).toBe(true); });
    expect(context).toHaveBeenCalled();
    if (state === 'clean') {
      // Opening a document can take a long time. A genuinely clean editor can close.
      expect(canLeave()).toBe(true);
      await act(async () => { release(); });
      return;
    }
    // The reply reaches the host after the check and before the native retry.
    await act(async () => { release(); });
    if (action === 'file.open') expect(document.title).toBe('첫째.hwpx');
    expect(canLeave()).toBe(false);
    // A new close check after undo must still allow closing.
    dirty = composing = false;
    await act(async () => { expect(await check()).toBe(true); });
    expect(canLeave()).toBe(true);
  },
);

it.each([
  ['file.open', 'edit'], ['file.open', 'composition'],
  ['file.new', 'edit'], ['file.new', 'composition'],
])('keeps input made during the last document query before %s (%s)', async (action, state) => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  let release!: () => void;
  const reply = new Promise<void>(resolve => { release = resolve; });
  let input = false;
  const loadFile = vi.fn(async () => ({ pageCount: 1 }));
  const selection = vi.fn(async () => {
    await reply;
    return { page: 1, documentEpoch: 1 };
  });
  createStudio.mockResolvedValue({
    loadFile, getSelectionContext: selection, destroy() {},
    commands: { context: async () => ({ isDirty: input && state === 'edit', composing: input && state === 'composition' }) },
  });
  let command!: (id: string) => void;
  window.hancraft = {
    platform: 'darwin', exportPdf: async () => null, editAction: async () => {}, saveFile: async () => null,
    openFile: async () => ({ path: '/docs/다음.hwpx', name: '다음.hwpx', bytes: Array.from(createDocument().source) }),
    onCommand(listener) { command = listener; return () => {}; },
  };
  await act(async () => { render(<App />); });
  await act(async () => { command(action); });
  expect(selection).toHaveBeenCalledOnce();
  expect(loadFile).not.toHaveBeenCalled();
  input = true;
  await act(async () => { release(); });
  expect(loadFile).not.toHaveBeenCalled();
  expect(document.querySelector('[aria-label="저장하지 않은 변경사항"]')).not.toBeNull();
});

it('lets the window close while the studio is still starting, but still asks a studio that arrives in time', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  let ready!: (studio: unknown) => void;
  createStudio.mockReturnValue(new Promise(resolve => { ready = resolve; }));
  window.hancraft = {
    platform: 'darwin', exportPdf: async () => null, editAction: async () => {},
    saveFile: async () => null, openFile: async () => null, onCommand: () => () => {},
  };
  await act(async () => { render(<App />); });
  const check = window.__jaegeulRefreshDirtyBeforeClose!;
  const starting = check();
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  await expect(starting).resolves.toBe(true);

  const context = vi.fn(async () => ({ isDirty: true, composing: false }));
  const arriving = check();
  await act(async () => {
    ready({ loadFile: vi.fn(), commands: { context }, destroy() {}, getDocumentState: async () => ({ documentEpoch: 0 }),
      getSelectionContext: async () => ({ page: 1, documentEpoch: 0 }) });
  });
  await act(async () => { await expect(arriving).resolves.toBe(true); });
  expect(context).toHaveBeenCalled();
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
});
