import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';

const createStudio = vi.hoisted(() => vi.fn());
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(), rhwpMode: true, createDocumentStudio: createStudio,
}));
afterEach(() => { cleanup(); delete window.hancraft; });

it('메뉴로 연 도움말은 키보드 포커스를 가져가고 Esc로 닫으면 문서로 돌려줍니다', async () => {
  const frame = document.createElement('iframe');
  createStudio.mockImplementation(async (container: HTMLElement) => {
    container.appendChild(frame);
    return { loadFile: vi.fn(), destroy() {}, getDocumentState: async () => ({ documentEpoch: 1 }),
      commands: { context: async () => ({ isDirty: false, composing: false }) } };
  });
  let command!: (id: string) => void;
  window.hancraft = {
    platform: 'darwin', editAction: async () => {}, exportPdf: async () => null,
    openFile: async () => null, saveFile: async () => null,
    onCommand: fn => { command = fn; return () => {}; },
  };
  await act(async () => { render(<App />); });
  frame.focus();
  await act(async () => { command('help.shortcuts'); });
  const dialog = screen.getByRole('dialog', { name: /안내/ });
  // 문서(iframe)에 포커스가 남아 있으면 Esc와 입력이 뒤의 문서로 간다.
  expect(dialog.contains(document.activeElement)).toBe(true);
  for (const shiftKey of [false, true]) {
    expect(fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey })).toBe(false);
  }
  // 안내 글을 누르면 초점이 단추에서 창으로 옮겨 갑니다.
  dialog.focus();
  expect(fireEvent.keyDown(dialog, { key: 'Tab' })).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '안내 닫기' }));
  await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); });
  expect(screen.queryByRole('dialog', { name: /안내/ })).toBeNull();
  expect(document.activeElement).toBe(frame);
});
