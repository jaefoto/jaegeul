import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import App from '../src/App';
import type { RecoveryBridge } from '../src/native';
import { desktopHarness } from './fixtures/desktopHarness';

const { HwpDocument, initSync } = createRequire(import.meta.url)(
  '../public/rhwp-studio/rhwp.js',
) as typeof import('../public/rhwp-studio/rhwp.js');
type Document = InstanceType<typeof HwpDocument>;
const api = HwpDocument as typeof HwpDocument & {
  openWithPassword(bytes: Uint8Array, password: string): Document;
};
const createStudio = vi.hoisted(() => vi.fn());
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(), rhwpMode: true, createDocumentStudio: createStudio,
}));
beforeAll(() => { initSync({ module: readFileSync('public/rhwp-studio/rhwp_bg.wasm') }); });
afterEach(() => { cleanup(); delete window.hancraft; vi.useRealTimers(); vi.restoreAllMocks(); });

it.each(['hwpx', 'hwp', 'plain'])('protects the source and recovery data during editing (%s)', async kind => {
  const plain = kind === 'plain';
  const password = randomUUID().slice(0, 12);
  const seed = new HwpDocument(readFileSync('samples/01-korean.hwpx'));
  let input: Uint8Array;
  try {
    input = plain ? seed.exportHwpx() : kind === 'hwp'
      ? seed.exportHwpWithPassword(password) : seed.exportHwpxWithPassword(password);
  } finally { seed.free(); }
  if (!plain) expect(() => new HwpDocument(input).free()).toThrow(/비밀번호가 필요한 암호 문서/);

  const dir = await mkdtemp(path.join(tmpdir(), 'jaegeul-protected-'));
  try {
    const file = path.join(dir, kind === 'hwp' ? '문서.hwp' : '문서.hwpx');
    await writeFile(file, input);
    const { handlers, event, electron } = desktopHarness();
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
    electron.dialog.showSaveDialog.mockResolvedValue({ canceled: true });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'] });
    let doc: Document | undefined, dirty = false;
    // Simulate the iframe transport and a successful entry of this test's own password.
    // The actual editor performs both exports, as in Studio's embedded host API.
    createStudio.mockResolvedValueOnce({
      async loadFile(bytes: Uint8Array) {
        doc = plain ? new HwpDocument(bytes) : api.openWithPassword(bytes, password);
        return { pageCount: doc.pageCount() };
      },
      exportHwpx: async () => doc!.exportHwpx(),
      getDocumentState: async () => ({ documentEpoch: doc ? 2 : 1 }),
      commands: { context: async () => ({ isDirty: dirty, composing: false, recoveryRevision: 1 }) },
      async _request(method: string) {
        if (method === 'exportHwpx') return { bytes: new Uint8Array(doc!.exportHwpx()), recoveryRevision: 1 };
        if (method === 'notifySaved') { dirty = false; return { clean: true }; }
        return { page: 1, pages: 1 };
      },
      destroy: () => doc?.free(),
    });
    let command!: (id: string) => void;
    const saveFile = vi.fn<NonNullable<Window['hancraft']>['saveFile']>((...args) => handlers.get('hancraft:save')!(event, ...args));
    const recoveryWrite = vi.fn<RecoveryBridge['recoveryWrite']>().mockResolvedValue(undefined);
    window.hancraft = {
      platform: 'darwin', openFile: () => handlers.get('hancraft:open')!(event), saveFile,
      exportPdf: async () => null, editAction: async () => {}, onCommand(fn) { command = fn; return () => {}; },
      recoveryList: async () => [], recoveryRead: async () => input, recoveryWrite,
      recoveryUse: async () => {}, recoveryRemove: async () => {},
    };
    await act(async () => { render(<App />); });
    await act(async () => { await command('file.open'); });
    expect(doc?.getSourceFormat()).toBe(kind === 'hwp' ? 'hwp' : 'hwpx');
    doc!.insertText(0, 0, 0, '가');
    dirty = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(2400); });
    const beforeSave = document.body.textContent;
    await act(async () => { await command('file.save'); });
    const unchanged = (await readFile(file)).equals(input);
    if (plain) {
      expect(recoveryWrite).toHaveBeenCalledOnce();
      expect(saveFile.mock.calls[0][2]?.path).toBe(file);
      expect(unchanged).toBe(false);
      return;
    }
    for (const [, , snapshot] of recoveryWrite.mock.calls) {
      expect.soft(() => new HwpDocument(snapshot).free()).toThrow(/비밀번호가 필요한 암호 문서/);
    }
    expect.soft(unchanged).toBe(true);
    expect.soft(saveFile.mock.calls.some(([, , target]) => target?.path === file)).toBe(false);
    expect.soft(dirty).toBe(true);
    const notices = [beforeSave, document.body.textContent, ...confirm.mock.calls.flat(),
      ...electron.dialog.showSaveDialog.mock.calls.map(([, options]) => (options as { title?: string }).title)].join(' ');
    expect(notices).toMatch(/(?:암호|비밀번호).{0,60}(?:사본|저장|복구)|(?:사본|저장|복구).{0,60}(?:암호|비밀번호)/);
    expect(beforeSave).toContain('자동 복구본');
    expect(electron.dialog.showSaveDialog).toHaveBeenCalledWith(expect.anything(),
      expect.objectContaining({ title: expect.stringContaining('암호 없는') }));
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ filePath: file });
    await act(async () => { await command('file.saveAs'); });
    expect((await readFile(file)).equals(input)).toBe(true);
    expect(dirty).toBe(true);
    const copy = path.join(dir, '새 사본.hwpx');
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ filePath: copy });
    await act(async () => { await command('file.save'); });
    expect((await readFile(file)).equals(input)).toBe(true);
    const saved = new HwpDocument(await readFile(copy));
    try { expect(saved.renderPageSvg(0)).toContain('가'); } finally { saved.free(); }
    expect(dirty).toBe(false);
    expect(document.body.textContent).not.toContain('자동 복구본');
    doc!.insertText(0, 0, 0, '나');
    dirty = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(2400); });
    expect(recoveryWrite).toHaveBeenCalledOnce();
    await act(async () => { await command('file.save'); });
    expect(saveFile.mock.calls.at(-1)?.[2]?.path).toBe(copy);
    expect((await readFile(file)).equals(input)).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
