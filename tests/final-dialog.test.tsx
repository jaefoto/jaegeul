import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { RecoveryDialog } from '../src/components/RecoveryDialog';
import type { RecoveryBridge } from '../src/native';

vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true,
  createDocumentStudio: async () => ({
    commands: { context: async () => ({ isDirty: false, composing: false }) },
    destroy() {},
  }),
}));

afterEach(() => {
  cleanup();
  delete window.hancraft;
});

const blocked = [1, 2].map(() => ({
  id: crypto.randomUUID(), name: '읽지 못한 복구본', time: 0, broken: false, unavailable: true,
}));
function recovery(reject = false): RecoveryBridge {
  return {
    recoveryList: async () => {
      if (reject) throw new Error('EIO');
      return blocked;
    },
    recoveryRead: vi.fn(), recoveryRemove: vi.fn(), recoveryWrite: vi.fn(), recoveryUse: vi.fn(),
  };
}

// The current store rejects on total failure. The bridge type also permits
// a resolved list with no selectable item. Both must release Finder's queue.
it.each([true, false])('reports inaccessible drafts and resumes Finder opens (list rejects: %s)', async reject => {
  const bridge = recovery(reject);
  const takeOpenFile = vi.fn(async () => null);
  window.hancraft = {
    ...bridge, platform: 'darwin', takeOpenFile, openFile: async () => null,
    saveFile: async () => null, exportPdf: async () => null, editAction: async () => {},
    onCommand: () => () => {},
  };
  await act(async () => { render(<App />); });
  await waitFor(() => expect(takeOpenFile).toHaveBeenCalled());
  expect(screen.getByRole('alert').textContent).toMatch(/복구본.*(?:읽지 못|읽을 수 없|확인하지 못)/);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(bridge.recoveryRead).not.toHaveBeenCalled();
  expect(bridge.recoveryRemove).not.toHaveBeenCalled();
});

it('does not offer a recovery action without a selectable draft', () => {
  const bridge = recovery();
  render(<RecoveryDialog items={blocked} bridge={bridge} close={vi.fn()} restore={vi.fn()} />);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(bridge.recoveryRead).not.toHaveBeenCalled();
  expect(bridge.recoveryRemove).not.toHaveBeenCalled();
});
