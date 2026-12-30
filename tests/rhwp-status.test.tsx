import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { studioTextStatistics } from '../src/rhwp/studio';

const mock = vi.hoisted(() => ({
  context: { isDirty: true, recoveryRevision: 1, composing: false },
  text: vi.fn(async (): Promise<string> => '한글'),
  load: vi.fn(async () => ({ pageCount: 1 })),
  selection: vi.fn(async () => ({ page: 1 })),
  request: vi.fn(async () => ({ page: 2, pages: 5 })),
}));
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(), rhwpMode: true,
  createDocumentStudio: async () => ({
    commands: { context: async () => ({ ...mock.context }) },
    loadFile: mock.load, _request: mock.request, getSelectionContext: mock.selection,
    hwpctrl: { call: async (method: string) => method === 'PageCount' ? 5 : mock.text() },
    destroy() {},
  }),
}));

async function open() {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  await act(async () => { render(<App />); });
}
const wait = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
afterEach(() => {
  cleanup(); delete window.hancraft; vi.useRealTimers(); vi.clearAllMocks();
  Object.assign(mock.context, { isDirty: true, recoveryRevision: 1, composing: false });
});

it('polls the page only, even while the active paragraph is editable', async () => {
  await open();
  await wait(1500);
  expect(mock.selection).not.toHaveBeenCalled();
  expect(mock.request).toHaveBeenCalledWith('getPageStatus', {});
  expect(screen.getByTestId('page-status').textContent).toBe('2/5쪽');
});

it('counts once per revision even when unsaved, and recounts on a clean undo', async () => {
  await open();
  await wait(12000);
  expect(mock.text).toHaveBeenCalledTimes(1);
  mock.context.recoveryRevision++;
  mock.text.mockResolvedValueOnce('한글😀');
  await wait(6000);
  expect(mock.text).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId('character-count').textContent).toBe('3글자');
  mock.context.isDirty = false; mock.context.recoveryRevision++;
  await wait(3000);
  expect(screen.getByTestId('character-count').textContent).toBe('2글자');
});

it('defers during composition and retries failed reads', async () => {
  mock.context.composing = true;
  await open();
  await wait(3000);
  expect(mock.text).not.toHaveBeenCalled();
  mock.context.composing = false;
  mock.text.mockRejectedValueOnce(new Error('busy'));
  await wait(9000);
  expect(mock.text).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId('character-count').textContent).toBe('2글자');
});

it('preserves code point and whitespace semantics', () => {
  for (const s of ['', '한 😀\r\n👩‍💻\t한\u00a0글\u3000\ufeff', 'a\u2028b\u2029c']) {
    expect(studioTextStatistics(s)).toEqual({
      characters: Array.from(s.replace(/[\r\n]/g, '')).length,
      charactersNoSpaces: Array.from(s.replace(/\s/g, '')).length,
    });
  }
});

it('drops a delayed text result on replacement and counts a new document with the same revision', async () => {
  let command!: (id: string) => void;
  window.hancraft = {
    platform: 'darwin', openFile: async () => null, saveFile: async () => null, exportPdf: async () => null,
    editAction: async () => {}, onCommand(callback) { command = callback; return () => {}; },
  };
  mock.context.isDirty = false;
  await open();
  await wait(3000);
  expect(screen.getByTestId('character-count').textContent).toBe('2글자');
  let resolve!: (text: string) => void;
  mock.text.mockReturnValueOnce(new Promise<string>(done => { resolve = done; }));
  mock.context.recoveryRevision++;
  await wait(3000);
  await act(async () => { command('file.new'); });
  expect(mock.load).toHaveBeenCalledOnce();
  await act(async () => { resolve('이전 문서'); });
  expect(screen.getByTestId('character-count').textContent).not.toBe('5글자');
  mock.text.mockResolvedValueOnce('');
  await wait(3000);
  expect(screen.getByTestId('character-count').textContent).toBe('0글자');
  await act(async () => { command('file.new'); });
  await wait(3000);
  expect(mock.text).toHaveBeenCalledTimes(4);
});
