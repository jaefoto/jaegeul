import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, openHwpx, saveHwpx } from '../src/core/hwpx';

type Native = NonNullable<Window['hancraft']>;
type Saved = Awaited<ReturnType<Native['saveFile']>>;
const studio = vi.hoisted(() => ({ epoch: 0, bytes: new Uint8Array() as Uint8Array, dirty: false }));
vi.mock('../src/rhwp/studio', async importOriginal => ({
  ...await importOriginal<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true,
  createDocumentStudio: async () => ({
    async loadFile(bytes: Uint8Array) {
      openHwpx(bytes); // A rejected load leaves the displayed document intact.
      studio.bytes = bytes.slice(); studio.epoch++; studio.dirty = false;
      return { pageCount: 1 };
    },
    exportHwpx: async () => studio.bytes.slice(),
    getDocumentState: async () => ({ documentEpoch: studio.epoch }),
    _request: async (_method: string, args: { expectedDocumentEpoch: number }) => {
      const clean = args.expectedDocumentEpoch === studio.epoch;
      if (clean) studio.dirty = false;
      return { clean };
    },
    commands: { execute: async () => ({ ok: true }), context: async () => ({ isDirty: studio.dirty, composing: false }) },
    hwpctrl: { call: async () => '' }, getSelectionContext: async () => ({ page: 1 }), destroy() {},
  }),
}));

afterEach(() => { cleanup(); delete window.hancraft; });

it.each([false, true])('routes the next save after a concurrent open during Save As (open succeeds=%s)', async success => {
  let command!: (id: string) => void;
  let finish!: (result: Saved) => void;
  const original = { name: '원본.hwpx', path: '/docs/원본.hwpx', revision: 'a'.repeat(64) };
  const copy = { name: '사본.hwpx', path: '/docs/사본.hwpx', revision: 'b'.repeat(64) };
  const other = { name: '다른.hwpx', path: '/docs/다른.hwpx', revision: 'c'.repeat(64) };
  const blank = createDocument();
  const valid = Array.from(saveHwpx(blank, blank.content));
  let file = { ...original, bytes: valid };
  const writes: Parameters<Native['saveFile']>[] = [];
  studio.dirty = false;
  window.hancraft = {
    platform: 'darwin', openFile: async () => file,
    saveFile: async (...args) => {
      writes.push(args);
      if (args[2]?.mode === 'saveAs') return new Promise<Saved>(resolve => { finish = resolve; });
      return { name: args[1], path: args[2]!.path!, revision: 'd'.repeat(64) };
    },
    exportPdf: async () => null, editAction: async () => {},
    onCommand(callback) { command = callback; return () => {}; },
  };
  render(<App />);
  await screen.findByRole('textbox', { name: '문서 편집 영역' });
  const run = async (id: string) => { await act(async () => { command(id); }); };
  await run('file.open');
  expect(document.title).toBe(original.name);
  await run('file.saveAs');
  expect(writes[0][2]).toEqual({ mode: 'saveAs' });
  file = { ...other, bytes: success ? valid : [1, 2, 3] };
  await run('file.open');
  if (!success) expect(screen.getByRole('alert')).toBeDefined();
  expect(document.title).toBe(success ? other.name : original.name);
  await act(async () => { finish(copy); });
  studio.bytes = saveHwpx(blank, { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '추가 편집' }] }] });
  studio.dirty = true;
  await run('file.save');
  expect(JSON.stringify(openHwpx(new Uint8Array(writes[1][0])).content)).toContain('추가 편집');
  const target = success ? other : copy;
  expect(writes[1][2]).toEqual({ mode: 'save', path: target.path, revision: target.revision });
  expect(document.title).toBe(target.name);
});
