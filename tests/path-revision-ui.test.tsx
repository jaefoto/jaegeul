import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, openHwpx, saveHwpx } from '../src/core/hwpx';

type Native = NonNullable<Window['hancraft']>;
type Destination = { path: string; name: string; revision: string };
const studio = vi.hoisted(() => ({ enabled: false, epoch: 0, bytes: new Uint8Array() as Uint8Array }));
vi.mock('../src/rhwp/studio', async importOriginal => ({
  ...await importOriginal<typeof import('../src/rhwp/studio')>(),
  get rhwpMode() { return studio.enabled; },
  createDocumentStudio: async () => ({
    async loadFile(bytes: Uint8Array) {
      openHwpx(bytes);
      studio.bytes = bytes.slice(); studio.epoch++;
      return { pageCount: 1 };
    },
    getDocumentState: async () => ({ documentEpoch: studio.epoch }),
    exportHwpx: async () => studio.bytes.slice(),
    _request: async (_method: string, args: { expectedDocumentEpoch: number }) => ({
      clean: args.expectedDocumentEpoch === studio.epoch,
    }),
    commands: { execute: async () => ({ ok: true }), context: async () => ({ isDirty: false, composing: false }) },
    hwpctrl: { call: async () => '' }, getSelectionContext: async () => ({ page: 1 }), destroy() {},
  }),
}));

function file(name: string, revision: string, text: string) {
  const bytes = saveHwpx(createDocument(), { type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'text', text }] },
  ] });
  return { name, path: '/docs/' + name, revision, bytes: Array.from(bytes) };
}

const a = file('A.hwpx', 'a0', '사본으로 저장한 내용');
const b = file('B.hwpx', 'b0', '교체 전 내용');
const copy = { name: b.name, path: b.path, revision: 'b1' };

async function setup(rhwp: boolean) {
  studio.enabled = rhwp;
  let command!: (id: string) => void;
  let nextOpen = a;
  let finish!: (destination: Destination) => void;
  const writes: Parameters<Native['saveFile']>[] = [];
  window.hancraft = {
    platform: 'darwin', openFile: async () => nextOpen,
    saveFile: async (...args) => {
      writes.push(args);
      if (args[2]?.mode === 'saveAs') return new Promise<Destination>(resolve => { finish = resolve; });
      return { path: args[2]!.path!, name: args[1], revision: 'write-' + writes.length };
    },
    exportPdf: async () => null, editAction: async () => {},
    onCommand(callback) { command = callback; return () => {}; },
  };
  render(<App />);
  await screen.findByRole('textbox', { name: '문서 편집 영역' });
  const run = async (id: string) => { await act(async () => { command(id); }); };
  await run('file.open');
  expect(document.title).toBe(a.name);
  return {
    run, writes,
    async openB() { nextOpen = b; await run('file.open'); },
    async finishCopy() { await act(async () => { finish(copy); }); },
  };
}

afterEach(() => { cleanup(); delete window.hancraft; });

describe.each([false, true])('native save revisions in rhwp=%s', rhwp => {
  it('keeps the revision read from B when Save As from A to B completes after opening B', async () => {
    const app = await setup(rhwp);
    await app.run('file.saveAs');
    expect(app.writes[0][2]).toEqual({ mode: 'saveAs' });
    await app.openB();
    expect(document.title).toBe(b.name);
    await app.finishCopy();
    await app.run('file.save');
    const text = (index: number) => JSON.stringify(openHwpx(new Uint8Array(app.writes[index][0])).content);
    expect(text(0)).toContain('사본으로 저장한 내용');
    expect(text(1)).toContain('교체 전 내용');
    // The main process must see b0, never the revision b1 of A's completed write.
    expect(app.writes[1][2]).toEqual({ mode: 'save', path: b.path, revision: b.revision });
  });

  it('advances the revision on ordinary saves and switches it with the destination on Save As', async () => {
    const app = await setup(rhwp);
    await app.run('file.save');
    await app.run('file.save');
    await app.run('file.saveAs');
    await app.finishCopy();
    await app.run('file.save');
    expect(app.writes.map(write => write[2])).toEqual([
      { mode: 'save', path: a.path, revision: a.revision },
      { mode: 'save', path: a.path, revision: 'write-1' },
      { mode: 'saveAs' },
      { mode: 'save', path: b.path, revision: copy.revision },
    ]);
  });
});
