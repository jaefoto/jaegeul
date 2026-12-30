import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, saveHwpx } from '../src/core/hwpx';
import { desktopHarness } from './fixtures/desktopHarness';

const studio = vi.hoisted(() => ({ enabled: false, create: vi.fn() }));
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  get rhwpMode() { return studio.enabled; },
  createDocumentStudio: studio.create,
}));
afterEach(() => {
  cleanup();
  delete window.hancraft;
  studio.create.mockReset();
  vi.useRealTimers();
});

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}
const first = '출력할 문서';
const next = '나중에 열 문서';
function file(text: string) {
  const bytes = saveHwpx(createDocument(), {
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  });
  return { name: text + '.hwpx', bytes: Array.from(bytes), path: '/docs/' + text + '.hwpx', revision: 'a'.repeat(64) };
}

const routes = [
  ['file.exportPdf', 'file.open'], ['file.exportPdf', 'file.new'],
  ['file.print', 'file.open'], ['file.print', 'file.new'],
] as const;

it.each(routes)('keeps the requested page on screen while Electron prepares %s before %s', async (route, replace) => {
  studio.enabled = false;
  const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-output-'));
  const pending = gate(), entered = gate();
  try {
    const destination = path.join(dir, '처음.pdf');
    const { event, win, electron, handlers } = desktopHarness();
    electron.dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: destination });
    const selected = vi.fn(async () => file(next)).mockResolvedValueOnce(file(first));
    let command!: (id: string) => void;
    const output = (channel: string) => handlers.get('hancraft:' + channel)!(event);
    const exportPdf = vi.fn(() => output('pdf'));
    const printDocument = vi.fn(() => output('print'));
    window.hancraft = {
      platform: 'darwin', openFile: selected, exportPdf, printDocument,
      saveFile: async () => null, editAction: async () => {},
      onCommand(listener) { command = listener; return () => {}; },
    };
    render(<App />);
    const editor = await screen.findByRole('textbox', { name: '문서 편집 영역' });
    const run = (id: string) => act(async () => { command(id); });
    await run('file.open');
    expect(editor.textContent).toBe(first);
    // Pause the real main handler after it has the output path, but before
    // Chromium snapshots the DOM. Read the current editor at print time.
    win.webContents.executeJavaScript.mockImplementationOnce(async () => {
      entered.release();
      await pending.wait;
      return true;
    });
    const printed: (string | null)[] = [];
    const pdf = readFileSync('tests/fixtures/office/editable-korean.pdf');
    win.webContents.printToPDF.mockImplementation(async () => {
      printed.push(editor.textContent);
      return Buffer.concat([pdf, Buffer.from('\n% ' + editor.textContent)]);
    });
    win.webContents.print.mockImplementation((_options, reply) => { printed.push(editor.textContent); reply(true, ''); });
    await run(route);
    await entered.wait;
    expect.soft(await window.__jaegeulRefreshDirtyBeforeClose!()).toBe(false);
    await run(replace);
    const job = route === 'file.exportPdf' ? exportPdf : printDocument;
    await act(async () => { pending.release(); await job.mock.results[0].value; });
    expect(printed).toEqual([first]);
    expect(await window.__jaegeulRefreshDirtyBeforeClose!()).toBe(true);
    if (route === 'file.exportPdf') expect(readFileSync(destination).equals(Buffer.concat([pdf, Buffer.from('\n% ' + first)]))).toBe(true);
    if (editor.textContent === first) await run(replace);
    expect(editor.textContent).toBe(replace === 'file.new' ? '' : next);
  } finally {
    pending.release();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each(routes)('keeps the Studio document until %s answers before %s', async (route, replace) => {
  studio.enabled = true;
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const pending = gate();
  let epoch = 1;
  const printed: number[] = [];
  const execute = vi.fn(async () => {
    await pending.wait;
    printed.push(epoch);
    return { ok: true };
  });
  studio.create.mockResolvedValue({
    commands: { execute, context: async () => ({ isDirty: false, composing: false }) },
    getDocumentState: async () => ({ documentEpoch: epoch }),
    getSelectionContext: async () => ({ page: 1, documentEpoch: epoch }),
    async loadFile() { epoch++; return { pageCount: 1 }; }, destroy() {},
  });
  let command!: (id: string) => void;
  window.hancraft = {
    platform: 'darwin', openFile: async () => file(next), saveFile: async () => null,
    exportPdf: async () => null, editAction: async () => {},
    onCommand(listener) { command = listener; return () => {}; },
  };
  await act(async () => { render(<App />); });
  const run = (id: string) => act(async () => { command(id); });
  await run(route);
  expect(execute).toHaveBeenCalledOnce();
  await act(async () => { expect.soft(await window.__jaegeulRefreshDirtyBeforeClose!()).toBe(false); });
  await run(replace);
  await act(async () => { pending.release(); });
  expect(printed).toEqual([1]);
  await act(async () => { expect(await window.__jaegeulRefreshDirtyBeforeClose!()).toBe(true); });
  if (epoch === 1) await run(replace);
  expect(epoch).toBe(2);
});
