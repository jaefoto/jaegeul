import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';

const setup = vi.hoisted(() => vi.fn());
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(), rhwpMode: true, createDocumentStudio: setup,
}));
afterEach(() => { cleanup(); delete window.hancraft; vi.restoreAllMocks(); });

it('알림이 열려 있는 동안 앱 메뉴의 되돌리기가 문서를 바꾸지 않습니다', async () => {
  const studioEditAction = vi.fn(async () => ({ ok: true }));
  let command!: (id: string) => void;
  window.hancraft = {
    platform: 'darwin', openFile: async () => null, saveFile: async () => null, exportPdf: async () => null,
    editAction: async () => {}, studioEditAction, onCommand: cb => { command = cb; return () => {}; },
  };
  setup.mockResolvedValue({ commands: { context: async () => ({ isDirty: false, composing: false }) }, destroy() {} });
  await act(async () => { render(<App />); });
  const alert = render(<dialog open className="update-dialog" />);
  await act(async () => { command('edit.undo'); });
  expect(studioEditAction).not.toHaveBeenCalled();
  alert.unmount();
  await act(async () => { command('edit.undo'); });
  expect(studioEditAction).toHaveBeenCalledExactlyOnceWith('undo');
});
