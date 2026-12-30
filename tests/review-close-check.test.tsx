import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';

const create = vi.hoisted(() => vi.fn());
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true, createDocumentStudio: create,
}));
afterEach(() => { cleanup(); vi.useRealTimers(); create.mockReset(); });

it.each(['startup', 'context'])('expires a pending close check during %s and ignores a late reply', async stage => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let clean = true;
  const context = vi.fn(async () => {
    const state = { isDirty: !clean, composing: false };
    if (stage === 'context') await pending;
    return state;
  });
  create.mockImplementation(async () => {
    if (stage === 'startup') await pending;
    return { commands: { context }, destroy() {} };
  });
  await act(async () => { render(<App/>); });
  const check = window.__jaegeulRefreshDirtyBeforeClose!;
  const failed = vi.fn(), allowed = vi.fn();
  const checking = check().then(allowed, failed);
  await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
  // A studio that has not started holds no document, so closing may go on; a started one must answer.
  expect(failed).toHaveBeenCalledTimes(stage === 'startup' ? 0 : 1);
  expect(allowed.mock.calls).toEqual(stage === 'startup' ? [[true]] : []);
  clean = false;
  await act(async () => { release(); await checking; await check(); });
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
});
