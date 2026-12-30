import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument } from '../src/core/hwpx';

const convert = vi.hoisted(() => vi.fn());
const importHwp = vi.hoisted(() => vi.fn());
vi.mock('../src/editor/import-hwp', () => ({ importHwpInWorker: importHwp }));
vi.mock('../src/editor/import-office', () => ({ importOfficeInWorker: convert }));
const studio = vi.hoisted(() => ({ enabled: true, create: vi.fn() }));
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  get rhwpMode() { return studio.enabled; },
  createDocumentStudio: studio.create,
}));

afterEach(() => {
  cleanup();
  delete window.hancraft;
  studio.create.mockReset();
  convert.mockReset();
  importHwp.mockReset();
  vi.useRealTimers();
});

async function start(enabled = true, name = '다음.hwpx') {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  studio.enabled = enabled;
  const execute = vi.fn().mockResolvedValue({ ok: true });
  const load = vi.fn(async () => {});
  const read = vi.fn(async () => 1);
  let documentEpoch = 1;
  studio.create.mockResolvedValue({
    async loadFile() { await load(); documentEpoch++; return { pageCount: 1 }; },
    commands: { execute, context: async () => ({ isDirty: false, composing: false, hasDocument: true }) },
    getDocumentState: async () => ({ documentEpoch }),
    getSelectionContext: async () => ({ page: 1, documentEpoch }),
    hwpctrl: { call: read },
    destroy() {},
  });
  let command!: (id: string) => void;
  const printDocument = vi.fn(async () => ({ canceled: true }));
  const exportPdf = vi.fn(async () => null);
  const saveFile = vi.fn(async () => null);
  window.hancraft = {
    platform: 'darwin', printDocument, exportPdf, saveFile, editAction: async () => {},
    openFile: async () => ({
      name, path: '/docs/' + name, revision: 'a'.repeat(64), bytes: Array.from(createDocument().source),
    }),
    onCommand(listener) { command = listener; return () => {}; },
  };
  await act(async () => { render(<App />); });
  const run = async (id: string) => { await act(async () => { command(id); }); };
  return { execute, load, read, run, printDocument, exportPdf, saveFile };
}

const routes = [['file.print', 'file:print', '인쇄'], ['file.exportPdf', 'file:print-to-pdf', 'PDF']] as const;

it.each(routes)('reports a disabled Studio %s command', async (id, mapped, label) => {
  const { execute, run, saveFile } = await start();
  execute.mockResolvedValueOnce({ ok: false, reason: 'disabled' });
  await run(id);
  expect(execute).toHaveBeenCalledExactlyOnceWith(mapped, undefined, { allowDialog: true });
  expect(document.querySelector('.toast[role="alert"]')?.textContent).toContain(label);
  expect(saveFile).not.toHaveBeenCalled();
});

const replacementRoutes = [...routes, ['page.setup', 'page:setup', '편집 용지'],
  ['page.settings', 'page:setup', '편집 용지 정보'], ['page.number', 'page:page-number', '쪽 번호']] as const;

it.each(replacementRoutes)('does not send %s to the previous document during replacement', async (id, mapped) => {
  const { execute, load, run } = await start();
  let release!: () => void;
  const opening = new Promise<void>(resolve => { release = resolve; });
  load.mockImplementationOnce(() => opening);
  await run('file.open');
  expect(load).toHaveBeenCalledOnce();
  await run(id);
  const duringLoad = document.querySelector('.toast')?.textContent;
  await act(async () => { release(); });
  expect(document.title).toBe('다음.hwpx');
  expect(execute).not.toHaveBeenCalled();
  expect(duringLoad).toMatch(/여는 중|열기|불러|열고|준비/);
  await run(id);
  expect(execute).toHaveBeenCalledExactlyOnceWith(mapped, undefined, { allowDialog: true });
});

it.each(routes)('does not claim %s succeeded when Studio only accepted the dialog command', async (id, mapped) => {
  const { run, execute, printDocument, exportPdf, saveFile } = await start();
  await run(id);
  expect(execute).toHaveBeenCalledExactlyOnceWith(mapped, undefined, { allowDialog: true });
  expect(document.querySelector('.toast')).toBeNull();
  expect(printDocument).not.toHaveBeenCalled();
  expect(exportPdf).not.toHaveBeenCalled();
  expect(saveFile).not.toHaveBeenCalled();
});

it.each(routes)('shows a normal Electron %s cancellation without reporting a save or an error', async id => {
  const { run, execute, printDocument, exportPdf, saveFile } = await start(false);
  await run(id);
  expect(id === 'file.print' ? printDocument : exportPdf).toHaveBeenCalledOnce();
  expect(document.querySelector('.toast[role="status"]')?.textContent).toContain('취소');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(execute).not.toHaveBeenCalled();
  expect(saveFile).not.toHaveBeenCalled();
});

it.each(['보고서.docx', '보고서.pdf', '보고서.hwpx'])('blocks old document commands while opening %s', async name => {
  const { execute, read, load, run } = await start(true, name);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const worker = !name.endsWith('.hwpx');
  if (worker) convert.mockImplementationOnce(async () => {
    await gate;
    return { name: '변환.hwpx', bytes: createDocument().source, warnings: [] };
  });
  else load.mockImplementationOnce(() => gate);
  await run('file.open');
  expect(worker ? convert : load).toHaveBeenCalledOnce();
  if (worker) expect(load).not.toHaveBeenCalled();
  for (const id of ['file.print', 'file.exportPdf', 'page.setup', 'page.number', 'edit.undo', 'format.bold',
    'insert.table', 'table.addRow', 'view.zoomIn', 'view.properties', 'document.statistics']) await run(id);
  expect.soft(execute.mock.calls.map(call => call[0])).toEqual([]);
  expect.soft(read).not.toHaveBeenCalled();
  expect.soft(screen.queryByRole('alert')?.textContent).toMatch(/열기|여는 중/);
  await act(async () => { release(); });
  expect(document.title).toBe(worker ? '변환.hwpx' : name);
  execute.mockClear();
  await run('file.print');
  expect(execute).toHaveBeenCalledExactlyOnceWith('file:print', undefined, { allowDialog: true });
});

it('blocks native output during fallback PDF conversion', async () => {
  const { run, printDocument, exportPdf } = await start(false, '강의.pdf');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  convert.mockImplementationOnce(async () => {
    await gate;
    return { name: '강의.hwpx', bytes: createDocument().source, warnings: [] };
  });
  await run('file.open');
  await run('file.print');
  await run('file.exportPdf');
  await act(async () => { release(); });
  expect(printDocument).not.toHaveBeenCalled();
  expect(exportPdf).not.toHaveBeenCalled();
  await run('file.print');
  expect(printDocument).toHaveBeenCalledOnce();
});

it.each([false, true])('ignores an older HWP reply during fallback PDF conversion (failure=%s)', async fail => {
  const { run, printDocument, exportPdf } = await start(false, '이전.hwp');
  let finishHwp!: () => void, finishPdf!: () => void;
  importHwp.mockImplementationOnce(async () => {
    await new Promise<void>(resolve => { finishHwp = resolve; });
    if (fail) throw new Error('이전 변환 실패');
    return createDocument();
  });
  convert.mockImplementationOnce(async () => {
    await new Promise<void>(resolve => { finishPdf = resolve; });
    return { name: '새 문서.hwpx', bytes: createDocument().source, warnings: [] };
  });
  await run('file.open');
  window.hancraft!.openFile = async () => ({ name: '새 문서.pdf', path: '/docs/새 문서.pdf', bytes: [1] });
  await run('file.open');
  expect(convert).toHaveBeenCalledOnce();
  await act(async () => { finishHwp(); });
  expect.soft(screen.queryByRole('alert')?.textContent ?? '').not.toContain('이전 변환 실패');
  await run('file.print');
  await run('file.exportPdf');
  await act(async () => { finishPdf(); });
  expect(printDocument).not.toHaveBeenCalled();
  expect(exportPdf).not.toHaveBeenCalled();
  await run('file.print');
  expect(printDocument).toHaveBeenCalledOnce();
});
