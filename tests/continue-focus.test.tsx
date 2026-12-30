import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';

const createStudio = vi.hoisted(() => vi.fn());
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(), rhwpMode: true, createDocumentStudio: createStudio,
}));
afterEach(() => { cleanup(); delete window.hancraft; });

it('교체를 취소하고 계속 편집을 누르면 원래 문서로 입력이 돌아갑니다', async () => {
  const frame = document.createElement('iframe');
  const loadFile = vi.fn();
  createStudio.mockImplementation(async (container: HTMLElement) => {
    container.appendChild(frame);
    return { loadFile, destroy() {}, getDocumentState: async () => ({ documentEpoch: 1 }),
      commands: { context: async () => ({ isDirty: true, composing: false }) } };
  });
  let command!: (id: string) => void;
  window.hancraft = {
    platform: 'darwin', editAction: async () => {}, exportPdf: async () => null,
    openFile: async () => null, saveFile: async () => null,
    onCommand: fn => { command = fn; return () => {}; },
  };
  await act(async () => { render(<App />); });
  frame.focus();
  await act(async () => { command('file.new'); });
  const button = screen.getByRole('button', { name: '계속 편집' });
  button.focus();
  fireEvent.click(button);
  expect(loadFile).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(frame);
});
