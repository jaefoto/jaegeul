import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, saveHwpx } from '../src/core/hwpx';
import type { RecoveryItem } from '../src/native';

const studio = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  rhwpMode: true, createDocumentStudio: studio.create,
}));

const dialog = HTMLDialogElement.prototype;
const methods = Object.getOwnPropertyDescriptors(dialog);
afterEach(() => {
  cleanup();
  delete window.hancraft;
  for (const key of ['showModal', 'close'] as const) {
    if (methods[key]) Object.defineProperty(dialog, key, methods[key]);
    else Reflect.deleteProperty(dialog, key);
  }
});

async function start(names: string[]) {
  dialog.showModal = function () { this.open = true; };
  dialog.close = function () { this.open = false; };
  const time = Date.now();
  const items = names.map(name => ({ name, id: crypto.randomUUID(), time, broken: false }));
  let show!: (items: RecoveryItem[]) => void;
  const list = new Promise<RecoveryItem[]>(resolve => { show = resolve; });
  let finish!: () => void;
  const load = new Promise<{ pageCount: number }>(resolve => { finish = () => resolve({ pageCount: 1 }); });
  const loadFile = vi.fn(() => load);
  const bytes = (text: string) => saveHwpx(createDocument(), {
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  });
  const edited = bytes('목록을 기다리며 입력한 문장');
  const draft = bytes('이전 작업의 복구본');
  let dirty = false;
  studio.create.mockResolvedValue({
    loadFile, exportHwpx: async () => edited.slice(),
    getDocumentState: async () => ({ documentEpoch: 1 }),
    commands: { context: async () => ({ isDirty: dirty, composing: false }) },
    _request: async (method: string) => {
      if (method === 'notifySaved') dirty = false;
      return { clean: !dirty };
    },
    destroy() {},
  });
  const saveFile = vi.fn<NonNullable<Window['hancraft']>['saveFile']>()
    .mockResolvedValue({ name: '새 작업.hwpx', path: '/docs/새 작업.hwpx' });
  const recoveryRemove = vi.fn(async (_id: string) => {});
  const recoveryUse = vi.fn(async (_id: string | null) => {});
  window.hancraft = {
    platform: 'darwin', openFile: async () => null, saveFile, exportPdf: async () => null, editAction: async () => {},
    recoveryList: () => list, recoveryRead: async () => draft,
    recoveryUse, recoveryWrite: async () => {}, recoveryRemove, onCommand: () => () => {},
  };
  await act(async () => { render(<App />); });
  dirty = true;
  await act(async () => { show(items); });
  return { items, edited, draft, saveFile, loadFile, finish, recoveryRemove, recoveryUse };
}

async function click(name: string) {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
}

it('does not offer a deleted draft again when a late recovery prompt is cancelled', async () => {
  const { items, recoveryRemove, loadFile, saveFile } = await start(['지운 문서.hwpx', '남은 문서.hwpx']);
  await click('복구본 버리기');
  await click('복구본 버리기');
  expect(recoveryRemove).toHaveBeenCalledWith(items[0].id);
  expect(screen.queryByText(items[0].name)).toBeNull();
  await click('복구본 열기');
  await click('계속 편집');
  expect(loadFile).not.toHaveBeenCalled();
  expect(saveFile).not.toHaveBeenCalled();
  expect(screen.getByTestId('save-status').title).toBe('변경사항 있음');
  expect(screen.queryByText(items[0].name)).toBeNull();
});

it('does not allow deleting the draft being restored after Save and Continue', async () => {
  const { items, edited, draft, saveFile, loadFile, finish, recoveryRemove, recoveryUse } = await start(['남은 문서.hwpx']);
  await click('복구본 열기');
  await click('저장 후 계속');
  expect(saveFile.mock.calls[0][0]).toEqual(Array.from(edited));
  expect(loadFile).toHaveBeenCalledWith(draft, '남은 문서 (복구본).hwpx', expect.objectContaining({ suppressDialogs: true }));
  // The original recovery request is still waiting for Studio. A hidden or disabled
  // discard button is safe, but a fresh dialog would let the user confirm deletion.
  for (let step = 0; step < 2; step++) {
    const discard = screen.queryByRole<HTMLButtonElement>('button', { name: '복구본 버리기' });
    if (!discard || discard.disabled) break;
    await act(async () => { fireEvent.click(discard); });
  }
  await act(async () => { finish(); });
  expect(recoveryUse).toHaveBeenCalledWith(items[0].id);
  expect(recoveryRemove).not.toHaveBeenCalled();
});

it('keeps duplicate choices distinct during confirmation and after removing the first one', async () => {
  const name = '공동 문서.hwpx';
  const { items, recoveryRemove } = await start([name, name.normalize('NFD'), '다른 문서.hwpx']);
  const labels = () => Array.from(document.querySelectorAll('.recovery-list button'), row => row.textContent!.normalize());
  const before = labels();
  expect(before[0]).not.toBe(before[1]);
  await click('복구본 버리기');
  expect(labels()).toEqual([before[0]]);
  await click('취소');
  expect(labels()).toEqual(before);
  await click('복구본 버리기');
  await click('복구본 버리기');
  expect(recoveryRemove).toHaveBeenCalledExactlyOnceWith(items[0].id);
  expect(labels()).toEqual(before.slice(1));
});
