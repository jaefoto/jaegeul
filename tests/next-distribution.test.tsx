import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import * as CFB from 'cfb';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { sourceFlags } from '../src/core/document-protection';

const createStudio = vi.hoisted(() => vi.fn());
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(), rhwpMode: true, createDocumentStudio: createStudio,
}));
afterEach(() => { cleanup(); delete window.hancraft; });

// Only a synthetic public header goes to the mock. There is no document body.
function headerOnly(attributes: number) {
  const container = CFB.utils.cfb_new();
  const header = Buffer.alloc(256);
  header.write('HWP Document File');
  header.writeUInt32LE(0x05000100, 32);
  header.writeUInt32LE(attributes, 36);
  CFB.utils.cfb_add(container, 'FileHeader', header);
  return Array.from<number>(CFB.write(container, { type: 'buffer' }));
}

it.each([
  [0x05, '가.hwp', true], [0x05, '나.hwpx', true], [0x20005, '다.hwp', true], [0x01, '라.hwp', false],
] as const)('explains the distribution risk for attributes %i in %s before saving a separate copy', async (flags, name, marked) => {
  const ordinary = readFileSync('samples/01-korean.hwpx');
  createStudio.mockResolvedValueOnce({
    loadFile: async () => ({ pageCount: 1 }),
    exportHwpx: async () => ordinary,
    commands: { context: async () => ({ isDirty: false, composing: false }) },
    getDocumentState: async () => ({ documentEpoch: 1 }),
    destroy() {},
  });
  let command!: (id: string) => void;
  const saveFile = vi.fn<NonNullable<Window['hancraft']>['saveFile']>().mockResolvedValue(null);
  window.hancraft = {
    platform: 'darwin', saveFile, exportPdf: async () => null, editAction: async () => {},
    openFile: vi.fn()
      .mockResolvedValueOnce({ name, path: '/docs/' + name, revision: 'a'.repeat(64), bytes: headerOnly(flags) })
      .mockResolvedValueOnce({ name: '다음.hwpx', path: '/docs/다음.hwpx', bytes: Array.from(ordinary) }),
    onCommand(callback) { command = callback; return () => {}; },
  };
  render(<App />);
  await screen.findByRole('textbox', { name: '문서 편집 영역' });
  const run = (id: string) => act(async () => { await command(id); });
  const notices = () => screen.queryAllByRole('status').map(el => el.textContent).join(' ');
  await run('file.open');
  expect(notices()).toContain('사본');
  expect(notices()).not.toContain('암호');
  if (marked) expect.soft(notices()).toMatch(/배포용.*(?:설정|제한|보호|상태)/);
  else expect(notices()).not.toContain('배포용');
  await run('file.save');
  expect(saveFile).toHaveBeenCalledOnce();
  expect(saveFile.mock.calls[0][2]?.path).toBeUndefined();
  expect(notices()).toContain('사본'); // Cancelled.
  const copy = { name: '저장.hwpx', path: '/docs/저장.hwpx', revision: 'b'.repeat(64) };
  saveFile.mockResolvedValue(copy);
  await run('file.save');
  expect.soft(notices()).not.toMatch(/사본|배포용/);
  await run('file.save');
  expect(saveFile.mock.calls[2][2]).toMatchObject({ path: copy.path, revision: copy.revision });
  expect(notices()).not.toMatch(/사본|배포용/);
  await run('file.open');
  expect(notices()).not.toContain('배포용');
});

// Optional corpus pass inspects the flags only, without invoking the editor.
const { JAEGEUL_CORPUS_LIST: list, JAEGEUL_SAMPLES: samples } = process.env;
if (list && samples) {
  it('recognizes the six public HWP5 distribution headers independently of passwords', () => {
    const root = resolve(samples);
    const pending = new Set(['0005', '0141', '0195', '0521', '1031', '1142']);
    for (const line of readFileSync(list, 'utf8').trim().split(/\r?\n/)) {
      const { path, src, id } = JSON.parse(line);
      if (!pending.delete(id)) continue;
      const file = resolve(root, path);
      expect(file.startsWith(root + sep)).toBe(true);
      const bytes = readFileSync(file);
      expect(createHash('sha256').update(bytes).digest('hex'), id).toBe(src);
      expect(sourceFlags(bytes), id).toMatchObject({ distribution: true, passwordMarked: false });
    }
    expect(pending.size).toBe(0);
  });
}
