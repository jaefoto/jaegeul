import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as CFB from 'cfb';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import App from '../src/App';
import { desktopHarness } from './fixtures/desktopHarness';

const { HwpDocument, initSync } = createRequire(import.meta.url)(
  '../public/rhwp-studio/rhwp.js',
) as typeof import('../public/rhwp-studio/rhwp.js');
type Doc = InstanceType<typeof HwpDocument>;
const createStudio = vi.hoisted(() => vi.fn());
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(), rhwpMode: true, createDocumentStudio: createStudio,
}));
beforeAll(() => { initSync({ module: readFileSync('public/rhwp-studio/rhwp_bg.wasm') }); });
afterEach(() => { cleanup(); delete window.hancraft; });

const { JAEGEUL_CORPUS_LIST: list, JAEGEUL_SAMPLES: samples } = process.env;
function input(id: string) {
  if (!list) {
    const original = readFileSync('tests/fixtures/hwp/10-import.hwp');
    if (id !== 'tracked') return original;
    const container = CFB.read(original, { type: 'buffer' });
    CFB.find(container, '/FileHeader')!.content[37] |= 0x40;
    return Buffer.from(CFB.write(container, { type: 'buffer' }));
  }
  const row = readFileSync(list, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)).find(r => r.id === id);
  const root = path.resolve(samples!);
  const file = path.resolve(root, row.path);
  expect(file.startsWith(root + path.sep)).toBe(true);
  const bytes = readFileSync(file);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(row.src);
  return bytes;
}

// Count Unicode scalars rather than UTF-16 units. Do not print document text.
function scan(doc: Doc): string {
  const items = JSON.parse((doc as Doc & { getScanItems(): string }).getScanItems());
  return items.map((item: { text: string }) => item.text).join('');
}
function summarize(a: string, b: string) {
  const delta = new Map<string, number>();
  for (const c of a) delta.set(c, (delta.get(c) ?? 0) - 1);
  for (const c of b) delta.set(c, (delta.get(c) ?? 0) + 1);
  const code = (c: string) => 'U+' + c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0');
  const changes = [...delta].filter(([, n]) => n).map(([c, n]) => [code(c), n]);
  const spacesMoved: Record<string, number> = {};
  if (a !== b && a.replace(/\s/gu, '') === b.replace(/\s/gu, '')) {
    const after = [...b];
    [...a].forEach((c, i) => {
      if (/\s/u.test(c) && after[i] !== c) spacesMoved[code(c)] = (spacesMoved[code(c)] ?? 0) + 1;
    });
  }
  return { same: a === b, changes: changes.slice(0, 12), spacesMoved };
}

it.each(list ? ['0157', '0533', '0845', '0419', '0704'] : ['10-import', 'tracked'])(
  'explains conversion before saving %s as HWPX and clears the warning on native reopen', async id => {
    const original = input(id);
    const dir = await mkdtemp(path.join(tmpdir(), 'jaegeul-fidelity-'));
    try {
      const file = path.join(dir, '원본.hwp'), copy = path.join(dir, '사본.hwpx');
      await writeFile(file, original);
      const { electron, handlers, event } = desktopHarness();
      electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] }).mockResolvedValueOnce({ filePaths: [copy] });
      electron.dialog.showSaveDialog.mockResolvedValueOnce({ filePath: copy });
      let doc: Doc | undefined, epoch = 1;
      createStudio.mockResolvedValueOnce({
        async loadFile(bytes: Uint8Array) {
          const next = new HwpDocument(bytes);
          doc?.free();
          doc = next;
          epoch++;
          return { pageCount: doc.pageCount() };
        },
        exportHwpx: async () => doc!.exportHwpx(),
        getDocumentState: async () => ({ documentEpoch: epoch }),
        _request: async (name: string) => name === 'notifySaved' ? { clean: true } : { page: 1, pages: doc?.pageCount() ?? 1 },
        commands: { context: async () => ({ isDirty: false, composing: false }) },
        destroy: () => doc?.free(),
      });
      let command!: (id: string) => void;
      window.hancraft = {
        platform: 'darwin', openFile: () => handlers.get('hancraft:open')!(event),
        saveFile: (...args) => handlers.get('hancraft:save')!(event, ...args),
        exportPdf: async () => null, editAction: async () => {},
        onCommand(callback) { command = callback; return () => {}; },
      };
      render(<App />);
      await screen.findByRole('textbox', { name: '문서 편집 영역' });
      const run = async (id: string) => { await act(async () => { await command(id); }); };
      const notices = () => [...screen.queryAllByRole('status'), ...screen.queryAllByRole('alert')]
        .map(el => el.textContent).join(' ');
      await run('file.open');
      expect(doc?.getSourceFormat()).toBe('hwp');
      const pages = doc!.pageCount(), before = scan(doc!), notice = notices();
      await run('file.save');
      expect((await readFile(file)).equals(original)).toBe(true);
      expect(electron.dialog.showSaveDialog).toHaveBeenCalledOnce();
      expect(notices()).not.toMatch(/HWPX 사본|변경 이력|삭제한 글/);
      await run('file.open');
      expect(doc?.getSourceFormat()).toBe('hwpx');
      const after = scan(doc!);
      if (list) console.info(JSON.stringify({ id, pages: [pages, doc!.pageCount()], ...summarize(before, after) }));
      expect(doc!.pageCount()).toBe(pages);
      expect(notice).toMatch(/기호|특수\s*문자/);
      expect(notice).toMatch(/공백|띄어쓰기/);
      expect(notice).toMatch(/사본|별도\s*파일|다른\s*이름/);
      // Matching page counts in Studio do not imply identical pagination in
      // the original application, particularly in documents with tracked edits.
      expect.soft(notice).toMatch(/쪽\s*수/);
      if (['tracked', '0419', '0704'].includes(id)) {
        expect.soft(notice).toMatch(/변경\s*(?:이력|추적)/);
        expect.soft(notice).toMatch(/삭제한 글/);
      } else expect(notice).not.toMatch(/변경\s*(?:이력|추적)/);
      expect(notices()).not.toMatch(/기호|특수\s*문자|변경\s*(?:이력|추적)/);
    } finally { await rm(dir, { recursive: true, force: true }); }
  },
);
