// @vitest-environment-options {"url":"https://jaegeul.local/"}
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, openHwpx, saveHwpx } from '../src/core/hwpx';

const sdk = vi.hoisted(() => ({ createStudio: vi.fn() }));
vi.mock('https://jaegeul.local/rhwp-sdk/index.js', () => sdk);
afterEach(() => { cleanup(); delete window.hancraft; vi.resetAllMocks(); });

it('warns about edits made after Studio marked clean but before its save reply, even on a second Cmd+S', async () => {
  const blank = createDocument();
  const body = (text: string) => saveHwpx(blank, {
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  });
  let current = body('첫 입력');
  let dirty = true;
  let release!: () => void;
  const reply = new Promise<void>(resolve => { release = resolve; });
  sdk.createStudio.mockResolvedValue({
    commands: { execute: async () => ({ ok: true }), context: async () => ({ isDirty: dirty, composing: false }) },
    loadFile: async () => ({ pageCount: 1 }),
    getDocumentState: async () => ({ documentEpoch: 1 }),
    exportHwpx: async () => current.slice(),
    async _request(method: string, params: { expectedHwpx: Uint8Array }) {
      if (method !== 'notifySaved') return { page: 1, pages: 1 };
      // completeHostSave marks clean before awaiting discardCurrentDraft and the IPC reply.
      const clean = current.length === params.expectedHwpx.length &&
        current.every((byte, index) => byte === params.expectedHwpx[index]);
      if (clean) dirty = false;
      await reply;
      return { clean };
    },
    hwpctrl: { call: async () => '' }, destroy() {},
  });
  const writes: string[] = [];
  let command!: (id: string) => void;
  window.hancraft = {
    platform: 'darwin', openFile: async () => null, exportPdf: async () => null, editAction: async () => {},
    saveFile: async (bytes, name) => {
      writes.push(JSON.stringify(openHwpx(new Uint8Array(bytes)).content));
      return { path: '/saved/문서.hwpx', name };
    },
    onCommand: callback => { command = callback; return () => {}; },
  };
  render(<App />);
  await screen.findByRole('textbox', { name: '문서 편집 영역' });
  await act(async () => { command('file.save'); });
  expect(dirty).toBe(false);
  expect(writes[0]).toContain('첫 입력');
  current = body('첫 입력과 나중 입력');
  dirty = true;
  await act(async () => { command('file.save'); release(); });
  expect(writes).toHaveLength(1);
  expect(writes[0]).not.toContain('나중 입력');
  expect(screen.getByTestId('save-status').textContent).toContain('변경사항 있음');
  expect(screen.getByText(/아직 저장되지 않았습니다/)).toBeDefined();
  await act(async () => { command('file.save'); });
  expect(writes[1]).toContain('나중 입력');
  expect(screen.getByTestId('save-status').textContent).toContain('변경사항 없음');
});
