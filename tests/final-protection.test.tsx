import { readFileSync } from 'node:fs';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { sourceFlags } from '../src/core/document-protection';
import type { RecoveryBridge } from '../src/native';

const createStudio = vi.hoisted(() => vi.fn());
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(), rhwpMode: true, createDocumentStudio: createStudio,
}));
afterEach(() => { cleanup(); delete window.hancraft; vi.useRealTimers(); });

const protectedInput = new Uint8Array(readFileSync('tests/fixtures/hwp/12-encrypted.hwp'));
const plain = new Uint8Array(readFileSync('samples/01-korean.hwpx'));
const edited = new Uint8Array(readFileSync('samples/03-table.hwpx'));
const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(4800); });

// No protected bytes are decrypted. Only the open response, document epoch
// and unprotected Studio export are simulated.
it.each(['swap', 'no swap', 'late protected swap', 'cancel after timeout', 'two swaps and timeout'] as const)(
  'uses the protection of the document left on screen after failed initialization (%s)', async scenario => {
    expect(sourceFlags(protectedInput).passwordMarked).toBe(true);
    expect(sourceFlags(plain).passwordMarked).toBe(false);
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'] });
    let epoch = 1, dirty = false, revision = 0;
    const loadFile = vi.fn(async (_data: Uint8Array, name: string) => {
      if (name === '보호.hwp' && (scenario === 'late protected swap' || scenario === 'cancel after timeout' || scenario === 'two swaps and timeout')) throw new Error('Request timeout: loadFile');
      if (name === '일반.hwpx') {
        if (scenario === 'two swaps and timeout') {
          // The ordinary file loads first. The delayed protected file follows
          // before the second request itself times out.
          epoch += 2;
          throw new Error('Request timeout: loadFile');
        }
        if (scenario !== 'no swap') epoch++;
        throw new Error('화면 초기화 실패');
      }
      epoch++;
      return { pageCount: 1 };
    });
    createStudio.mockResolvedValueOnce({
      loadFile, destroy() {},
      commands: { context: async () => ({ isDirty: dirty, composing: false, recoveryRevision: revision }) },
      getSelectionContext: async () => ({ documentEpoch: epoch, page: 1 }),
      hwpctrl: { call: async () => '' },
      exportHwpx: async () => edited,
      async _request(method: string) {
        if (method === 'exportHwpx') return { bytes: edited, recoveryRevision: revision };
        if (method === 'notifySaved') { dirty = false; return { clean: true }; }
        return { page: 1, pages: 1 };
      },
    });
    let command!: (id: string) => void;
    const run = (id: string) => act(async () => { await command(id); });
    const saveFile = vi.fn<NonNullable<Window['hancraft']>['saveFile']>()
      .mockResolvedValue({ name: '사본.hwpx', path: '/docs/사본.hwpx', revision: 'b'.repeat(64) });
    const recoveryWrite = vi.fn<RecoveryBridge['recoveryWrite']>().mockResolvedValue(undefined);
    let name = '보호.hwp';
    window.hancraft = {
      platform: 'darwin', saveFile, exportPdf: async () => null, editAction: async () => {},
      openFile: async () => ({ name, path: '/docs/' + name, bytes: Array.from(name === '보호.hwp' ? protectedInput : plain) }),
      onCommand(callback) { command = callback; return () => {}; },
      recoveryList: async () => [], recoveryRead: async () => plain, recoveryWrite,
      recoveryUse: async () => {}, recoveryRemove: async () => {},
    };
    await act(async () => { render(<App />); });
    await run('file.open');
    if (scenario === 'late protected swap') {
      // Opening a plain file does not cancel an earlier password prompt.
      name = '중간.hwpx';
      await run('file.open');
      expect(document.title).toBe(name);
      epoch++;
      dirty = true;
      revision++;
      await advance();
      expect(recoveryWrite).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain('자동 복구본을 만들지 않습니다');
      await run('file.save');
      expect(saveFile.mock.calls[0]?.[2]).toMatchObject({ mode: 'saveAs', unprotectedCopy: true });
      expect(dirty).toBe(false);
    }
    // Cancellation after the SDK timeout has no second reply or epoch change.
    // The only swap in that case is the ordinary document below.
    name = '일반.hwpx';
    await run('file.open');
    expect(loadFile.mock.calls.at(-1)?.[1]).toBe(name);
    dirty = true;
    revision++;
    await advance();
    if (scenario === 'no swap' || scenario === 'two swaps and timeout') {
      expect(recoveryWrite.mock.calls.length).toBe(0);
      expect(document.body.textContent).toContain('자동 복구본을 만들지 않습니다');
    } else {
      expect.soft(document.body.textContent).not.toContain('자동 복구본을 만들지 않습니다');
      expect(recoveryWrite).toHaveBeenCalledOnce();
      expect(recoveryWrite.mock.calls[0][2]).toEqual(edited);
      expect(document.title).toBe('제목 없음.hwpx');
    }
  },
);
