import { createElement } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';

const studio = vi.hoisted(() => ({ isDirty: false, composing: false }));
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true,
  createDocumentStudio: async () => ({
    commands: { context: async () => ({ ...studio }) },
    destroy() {},
  }),
}));

afterEach(() => { cleanup(); vi.useRealTimers(); });

it('protects a pending Korean composition during the final quit check before logout', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  await act(async () => { render(createElement(App)); });
  const check = window.__jaegeulRefreshDirtyBeforeClose!;
  const mayQuitWithoutPrompt = async () => {
    let ready: unknown;
    await act(async () => { ready = await check(); });
    return ready !== false && window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  };
  expect(await mayQuitWithoutPrompt()).toBe(true);
  // The IME has started, but the edit has yet to enter the undo history.
  studio.composing = true;
  expect(await mayQuitWithoutPrompt()).toBe(false);
  studio.composing = false;
  studio.isDirty = true;
  expect(await mayQuitWithoutPrompt()).toBe(false);
  studio.isDirty = false;
  expect(await mayQuitWithoutPrompt()).toBe(true);
});
