import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, saveHwpx } from '../src/core/hwpx';

const createStudio = vi.hoisted(() => vi.fn());
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true, createDocumentStudio: createStudio,
}));
afterEach(() => { cleanup(); delete window.hancraft; vi.useRealTimers(); });

// Exercise the shipped transport's pending map and expiry callback without
// a real iframe. Only its module exports, port and clock are replaced.
function stalledRequest() {
  const source = readFileSync('public/rhwp-sdk/transport.js', 'utf8').replace(/^export /gm, '');
  let expire!: () => void, delay!: number;
  const Transport = runInNewContext(source + '\nEditorTransport', {
    window, crypto, URL, Error,
    setTimeout(fn: () => void, ms: number) { expire = fn; delay = ms; return 1; },
    clearTimeout() {},
  });
  const bridge = new Transport({}, 'https://studio.jaegeul.local/');
  let envelope!: { id: number; version: number; sessionId: string };
  bridge._send = (message: typeof envelope) => { envelope = message; };
  return {
    request: (method: string) => bridge.request(method),
    timeout: () => delay, expire: () => expire(),
    complete(result: unknown) {
      const { id, version, sessionId } = envelope;
      bridge._handlePortMessage({ type: 'rhwp-response', id, version, sessionId, result });
    },
  };
}

it.each(['exportHwpx', 'notifySaved'])('protects edits when Studio never answers %s during save and quit', async method => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const stalled = stalledRequest();
  const make = (text: string) => saveHwpx(createDocument(), {
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  });
  const original = make('처음 입력'), updated = make('처음 입력과 대기 중 추가 입력');
  let current = original, dirty = true, first = true;
  createStudio.mockResolvedValue({
    commands: { context: async () => ({ isDirty: dirty, composing: false }) },
    getDocumentState: async () => ({ documentEpoch: 1 }),
    exportHwpx: async () => first && method === 'exportHwpx' ? stalled.request(method) : current.slice(),
    async _request(name: string) {
      if (first && name === method) return stalled.request(method);
      dirty = false;
      return { clean: true };
    },
    destroy() {},
  });
  let command!: (id: string) => void;
  const quitAfterSave = vi.fn(async () => {});
  const saveFile = vi.fn<NonNullable<Window['hancraft']>['saveFile']>()
    .mockResolvedValue({ name: '작업.hwpx', path: '/docs/작업.hwpx', revision: 'a'.repeat(64) });
  window.hancraft = {
    platform: 'darwin', saveFile, quitAfterSave, editAction: async () => {},
    exportPdf: async () => null, openFile: async () => null,
    onCommand(listener) { command = listener; return () => {}; },
  };
  await act(async () => { render(<App />); });
  await act(async () => { command('file.saveAndQuit'); });
  expect(stalled.timeout()).toBe(method === 'exportHwpx' ? 60000 : 10000);
  expect(await window.__jaegeulRefreshDirtyBeforeClose!()).toBe(false);
  current = updated;
  await act(async () => { command('file.save'); stalled.expire(); });
  const warning = screen.getByRole('alert').textContent;
  if (method === 'exportHwpx') expect.soft(warning).toMatch(/저장하지 못|저장되지 않|저장할 수 없/);
  else expect(warning).toContain('저장했지만');
  await act(async () => { stalled.complete(method === 'exportHwpx' ? original : { clean: true }); });
  expect(saveFile).toHaveBeenCalledTimes(method === 'exportHwpx' ? 0 : 1);
  expect(quitAfterSave).not.toHaveBeenCalled();
  await act(async () => { expect(await window.__jaegeulRefreshDirtyBeforeClose!()).toBe(true); });
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
  first = false;
  await act(async () => { command('file.save'); });
  expect(saveFile).toHaveBeenCalledTimes(method === 'exportHwpx' ? 1 : 2);
  expect(saveFile.mock.calls.at(-1)![0]).toEqual(Array.from(updated));
  expect(quitAfterSave).not.toHaveBeenCalled();
  expect(screen.getByTestId('save-status').textContent).toContain('변경사항 없음');
});
