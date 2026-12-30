import { createHash } from 'node:crypto';
import { closeSync, openSync, readFileSync, readSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import App from '../src/App';
import { desktopHarness } from './fixtures/desktopHarness';

const { HwpDocument, initSync } = createRequire(import.meta.url)(
  '../public/rhwp-studio/rhwp.js',
) as typeof import('../public/rhwp-studio/rhwp.js');
const createStudio = vi.hoisted(() => vi.fn());
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(), rhwpMode: true, createDocumentStudio: createStudio,
}));

beforeAll(() => { initSync({ module: readFileSync('public/rhwp-studio/rhwp_bg.wasm') }); });
afterEach(() => { cleanup(); delete window.hancraft; });

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
type Sample = { id: string; suffix: string; input: () => Uint8Array };
function mismatchedSamples(): Sample[] {
  const { JAEGEUL_CORPUS_LIST: list, JAEGEUL_SAMPLES: samples } = process.env;
  const local = () => readFileSync('samples/01-korean.hwpx');
  if (!list) return [
    { id: 'HWPX', suffix: '.hwp', input: local },
    { id: 'HWP', suffix: '.hwpx', input() {
      const doc = new HwpDocument(local());
      try { return doc.exportHwp(); } finally { doc.free(); }
    } },
  ];
  const root = path.resolve(samples!);
  const selected: Sample[] = [];
  for (const line of readFileSync(list, 'utf8').trim().split(/\r?\n/)) {
    const row = JSON.parse(line);
    const file = path.resolve(root, row.path);
    if (!file.startsWith(root + path.sep)) throw new Error('표본 폴더 밖의 파일입니다.');
    const suffix = path.extname(file).toLowerCase();
    const signature = Buffer.alloc(4);
    const fd = openSync(file, 'r');
    try { readSync(fd, signature); } finally { closeSync(fd); }
    const zip = signature.readUInt32LE(0) === 0x04034b50;
    if (suffix !== (zip ? '.hwp' : '.hwpx')) continue;
    selected.push({ id: row.id, suffix, input() {
      const bytes = readFileSync(file);
      expect(hash(bytes)).toBe(row.src);
      return bytes;
    } });
  }
  return selected;
}

// Only the editor's iframe transport and dialogs are simulated. Both file paths
// belong to a temporary directory, including when using the public corpus.
it.each(mismatchedSamples())('keeps $id named $suffix intact across cancel, save and overwrite', async sample => {
  const { electron, handlers, event } = desktopHarness();
  const dir = await mkdtemp(path.join(tmpdir(), 'jaegeul-suffix-'));
  try {
    const file = path.join(dir, '원본' + sample.suffix);
    const copy = path.join(dir, '사본.hwpx');
    const input = sample.input();
    await writeFile(file, input);
    const initial = await stat(file);
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true }).mockResolvedValueOnce({ filePath: copy });
    let doc: InstanceType<typeof HwpDocument> | undefined;
    createStudio.mockResolvedValueOnce({
      loadFile: async (bytes: Uint8Array) => {
        doc = new HwpDocument(bytes);
        return { pageCount: doc.pageCount() };
      },
      exportHwpx: async () => doc!.exportHwpx(),
      getDocumentState: async () => ({ documentEpoch: doc ? 2 : 1 }),
      _request: async (name: string) => name === 'notifySaved' ? { clean: true } : { page: 1, pages: doc?.pageCount() ?? 1 },
      commands: { context: async () => ({ isDirty: false, composing: false }) },
      destroy: () => doc?.free(),
    });
    let command!: (id: string) => void;
    const saveFile = vi.fn<NonNullable<Window['hancraft']>['saveFile']>((...args) => handlers.get('hancraft:save')!(event, ...args));
    window.hancraft = {
      platform: 'darwin', openFile: () => handlers.get('hancraft:open')!(event), saveFile,
      exportPdf: async () => null, editAction: async () => {},
      onCommand(callback) { command = callback; return () => {}; },
    };
    render(<App />);
    await screen.findByRole('textbox', { name: '문서 편집 영역' });
    const run = async (id: string) => { await act(async () => { await command(id); }); };
    await run('file.open');
    expect(doc?.getSourceFormat()).toBe(sample.suffix === '.hwp' ? 'hwpx' : 'hwp');
    await run('file.save');
    expect(saveFile.mock.calls[0][2]?.path).toBeUndefined();
    expect(saveFile.mock.calls[0][1]).toMatch(/\.hwpx$/i);
    expect(saveFile.mock.calls[0][1]).not.toBe(path.basename(file));
    await expect(stat(copy)).rejects.toMatchObject({ code: 'ENOENT' });
    await run('file.save');
    expect(saveFile.mock.calls[1][2]?.path).toBeUndefined();
    const saved = await readFile(copy);
    await run('file.save');
    const { targetKey } = await saveFile.mock.results[1].value;
    expect(targetKey).toEqual(expect.any(String));
    expect(saveFile.mock.calls[2][2]).toEqual({ mode: 'save', path: copy, revision: hash(saved), targetKey });
    expect(electron.dialog.showSaveDialog).toHaveBeenCalledTimes(2);
    expect((await stat(file)).ino).toBe(initial.ino);
    expect((await readFile(file)).equals(input)).toBe(true);
    const written = await readFile(copy);
    await expect(saveFile.mock.results[2].value).resolves.toMatchObject({ path: copy, revision: hash(written) });
    const reopened = new HwpDocument(written);
    try {
      expect(reopened.getSourceFormat()).toBe('hwpx');
      expect(reopened.pageCount()).toBe(doc!.pageCount());
    } finally { reopened.free(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
