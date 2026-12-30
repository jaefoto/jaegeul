import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';

const state = vi.hoisted(() => ({ picture: false, execute: vi.fn(async () => ({ ok: true })) }));
vi.mock('../src/rhwp/studio', async importOriginal => ({
  ...await importOriginal<typeof import('../src/rhwp/studio')>(), rhwpMode: true,
  createDocumentStudio: async () => ({
    commands: { execute: state.execute, context: async () => ({
      hasSelection: false, inPictureObjectSelection: state.picture, inFormMode: false,
    }) },
    hwpctrl: { call: async () => '' }, getSelectionContext: async () => ({ page: 1 }), destroy() {},
  }),
}));
afterEach(() => { cleanup(); state.picture = false; vi.clearAllMocks(); });

it('routes ribbon copy for a selected picture even without a text range', async () => {
  render(<App />);
  const copy = await screen.findByRole('button', { name: '복사하기' }) as HTMLButtonElement;
  expect(copy.disabled).toBe(true);
  state.picture = true;
  await waitFor(() => expect(copy.disabled).toBe(false), { timeout: 1800 });
  await act(async () => { fireEvent.click(copy); });
  expect(state.execute).toHaveBeenCalledWith('edit:copy', undefined, { allowDialog: true });
  state.picture = false;
  await waitFor(() => expect(copy.disabled).toBe(true), { timeout: 1800 });
});
