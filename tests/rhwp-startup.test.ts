// @vitest-environment-options {"url":"https://jaegeul.local/"}
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, expect, it, vi } from 'vitest';
import { openHwpx, type HwpxDocument } from '../src/core/hwpx';
import { createDocumentStudio } from '../src/rhwp/studio';
import App from '../src/App';

const sdk = vi.hoisted(() => ({ createStudio: vi.fn() }));
vi.mock('https://jaegeul.local/rhwp-sdk/index.js', () => sdk);
afterEach(() => { cleanup(); delete window.hancraft; vi.resetAllMocks(); });

it('opens an empty A4 document before the embedded editor is ready for a Finder document', async () => {
  let finishLoad!: () => void;
  const firstLoad = new Promise<void>(resolve => { finishLoad = resolve; });
  const loaded: HwpxDocument[] = [];
  let ready = false;
  const studio = {
    commands: { execute: async () => ({ ok: true }) },
    async loadFile(bytes: Uint8Array, name: string) {
      loaded.push(openHwpx(bytes, name));
      if (loaded.length === 1) await firstLoad;
      return { pageCount: 1 };
    },
    destroy: vi.fn(),
  };
  sdk.createStudio.mockResolvedValue(studio);
  const pending = createDocumentStudio(document.createElement('main'));
  void pending.then(() => { ready = true; });
  await vi.waitFor(() => expect(loaded).toHaveLength(1));
  expect(ready).toBe(false);
  expect(loaded[0].name).toBe('새 문서.hwpx');
  expect(loaded[0].content.content).toHaveLength(1);
  expect(loaded[0].content.content?.[0].content ?? []).toHaveLength(0);
  expect(loaded[0].content.attrs?.pageSettings.width).toBeCloseTo(210, 1);
  expect(loaded[0].content.attrs?.pageSettings.height).toBeCloseTo(297, 1);

  // App's queued Finder open awaits this same readiness promise. Startup must never replace it later.
  const externalOpen = pending.then(target => target.loadFile(new Uint8Array(readFileSync('samples/01-korean.hwpx')), 'Finder.hwpx'));
  finishLoad();
  expect(await pending).toBe(studio);
  await externalOpen;
  expect(loaded.map(doc => doc.name)).toEqual(['새 문서.hwpx', 'Finder.hwpx']);
  expect(JSON.stringify(loaded[1].content)).toContain('안녕하세요');
});

it('reports an initial document load failure and releases the unusable studio', async () => {
  const destroy = vi.fn();
  sdk.createStudio.mockResolvedValue({
    commands: { execute: async () => ({ ok: true }) },
    loadFile: async () => { throw new Error('document load failed'); },
    destroy,
  });
  await expect(createDocumentStudio(document.createElement('main'))).rejects.toThrow('document load failed');
  expect(destroy).toHaveBeenCalledOnce();
});

async function pendingWorkspace() {
  let finish!: (studio: unknown) => void, fail!: (error: Error) => void;
  sdk.createStudio.mockReturnValue(new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
  let command: (id: string) => void = () => {};
  const written: Uint8Array[] = [];
  window.hancraft = {
    platform: 'darwin', openFile: async () => null, exportPdf: async () => null, editAction: async () => {},
    saveFile: async (bytes, name) => { written.push(new Uint8Array(bytes)); return { path: '/tmp/saved.hwpx', name }; },
    onCommand: callback => { command = callback; return () => {}; },
  };
  render(createElement(App));
  const legacy = await screen.findByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
  legacy.editor.view.setProps({ handleScrollToSelection: () => true });
  const exported = new Uint8Array(readFileSync('samples/01-korean.hwpx'));
  const execute = vi.fn(async () => ({ ok: true }));
  const studio = {
    commands: { execute, context: async () => ({ isDirty: false, composing: false }) },
    loadFile: async () => ({ pageCount: 1 }),
    getDocumentState: async () => ({ documentEpoch: 1 }), exportHwpx: async () => exported,
    _request: async () => ({ clean: true }), destroy() {},
    hwpctrl: { call: async () => 1 }, getSelectionContext: async () => ({ page: 1 }),
  };
  return { legacy, written, exported, execute,
    run: (id: string) => act(async () => { command(id); }),
    finish: () => act(async () => { finish(studio); }),
    fail: () => act(async () => { fail(new Error('startup failed')); }),
  };
}

it('waits for the studio before applying commands instead of editing the hidden legacy document', async () => {
  const app = await pendingWorkspace();
  const before = app.legacy.editor.getJSON();
  await app.run('insert.pageBreak');
  expect(app.legacy.editor.getJSON()).toEqual(before);
  await app.finish();
  await waitFor(() => expect(app.execute).toHaveBeenCalledWith('page:break', undefined, { allowDialog: true }));
  expect(app.legacy.editor.getJSON()).toEqual(before);
});

it('waits for the studio before saving and writes the studio export instead of the hidden blank document', async () => {
  const app = await pendingWorkspace();
  await app.run('file.save');
  expect(app.written).toHaveLength(0);
  await app.finish();
  await waitFor(() => expect(app.written).toHaveLength(1));
  expect(app.written[0]).toEqual(app.exported);
});

it('refuses edit and save commands when studio startup has failed', async () => {
  const app = await pendingWorkspace();
  const before = app.legacy.editor.getJSON();
  await app.fail();
  await screen.findByRole('alert');
  await app.run('insert.pageBreak');
  await app.run('file.save');
  expect(app.legacy.editor.getJSON()).toEqual(before);
  expect(app.written).toHaveLength(0);
});
