import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { EditorView } from '@tiptap/pm/view';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createDocument, openHwpx, saveHwpx } from '../src/core/hwpx';
import type { RecoveryItem } from '../src/native';

const studio = vi.hoisted(() => ({ enabled: true, create: vi.fn() }));
vi.mock('../src/rhwp/studio', async original => ({
  ...await original<typeof import('../src/rhwp/studio')>(),
  get rhwpMode() { return studio.enabled; },
  createDocumentStudio: studio.create,
}));

const dialog = HTMLDialogElement.prototype;
const methods = Object.getOwnPropertyDescriptors(dialog);
afterEach(() => {
  cleanup();
  delete window.hancraft;
  studio.enabled = true;
  studio.create.mockReset();
  for (const key of ['showModal', 'close'] as const) {
    if (methods[key]) Object.defineProperty(dialog, key, methods[key]);
    else Reflect.deleteProperty(dialog, key);
  }
});

function recoveryDialog() {
  return screen.getByRole('dialog', { name: '저장하지 못한 내용을 복구할까요?' });
}

async function click(name: string) {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
}

async function start() {
  dialog.showModal = function () { this.open = true; };
  dialog.close = function () { this.open = false; };
  let command!: (id: string) => void;
  let show!: (items: RecoveryItem[]) => void;
  const list = new Promise<RecoveryItem[]>(resolve => { show = resolve; });
  const items = ['첫 복구본.hwpx', '둘째 복구본.hwpx'].map(name => ({
    name, id: crypto.randomUUID(), time: Date.now(), broken: false,
  }));
  const bytes = (text: string) => saveHwpx(createDocument(), {
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  });
  const edited = bytes('목록을 기다리며 입력한 문장');
  let dirty = false;
  const loadFile = vi.fn(async () => ({ pageCount: 1 }));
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
  const recoveryRead = vi.fn(async (_id: string) => bytes('이전 작업'));
  const recoveryRemove = vi.fn(async (_id: string) => {});
  const openFile = vi.fn(async () => null);
  const exits: string[] = [];
  window.hancraft = {
    platform: 'darwin', openFile, saveFile, exportPdf: async () => null, editAction: async () => {},
    recoveryList: () => list, recoveryRead, recoveryRemove, recoveryUse: async () => {}, recoveryWrite: async () => {},
    onCommand: listener => { command = listener; return () => {}; },
    closeAfterSave: async () => { exits.push('close'); },
    quitAfterSave: async () => { exits.push('quit'); },
    quitForUpdate: async () => { exits.push('update'); },
  };
  await act(async () => { render(<App />); });
  dirty = true;
  await act(async () => { show(items); });
  if (studio.enabled) expect(recoveryDialog().hasAttribute('open')).toBe(true);
  return { command, items, edited, saveFile, loadFile, openFile, recoveryRead, recoveryRemove, exits };
}

it.each([
  ['file.save', 'save', []],
  ['file.saveAs', 'saveAs', []],
  ['file.saveAndClose', 'save', ['close']],
  ['file.saveAndQuit', 'save', ['quit']],
  ['file.saveAndUpdate', 'save', ['update']],
] as const)('honours %s while the recovery dialog is open without consuming a draft', async (id, mode, expected) => {
  const { command, saveFile, edited, exits, recoveryRead, recoveryRemove, items } = await start();
  await act(async () => { command(id); });
  expect(saveFile).toHaveBeenCalledOnce();
  expect(saveFile.mock.calls[0][0]).toEqual(Array.from(edited));
  expect(saveFile.mock.calls[0][2]?.mode).toBe(mode);
  expect(exits).toEqual(expected);
  expect(recoveryRead).not.toHaveBeenCalled();
  for (const item of items) expect(recoveryRemove).not.toHaveBeenCalledWith(item.id);
});

it('keeps file.open blocked and does not quit on cancelled save while recovery is visible', async () => {
  const { command, saveFile, openFile, exits } = await start();
  saveFile.mockResolvedValueOnce(null);
  await act(async () => { command('file.open'); });
  expect(openFile).not.toHaveBeenCalled();
  await act(async () => { command('file.saveAndQuit'); });
  expect(saveFile).toHaveBeenCalledOnce();
  expect(exits).toEqual([]);
  expect(recoveryDialog()).toBeTruthy();
});

it('allows save and close from an authorised fallback editor with the font dialog open', async () => {
  studio.enabled = false;
  const { command, saveFile, exits } = await start();
  const canvas = screen.getByRole('textbox', { name: '문서 편집 영역' });
  const view = (canvas as unknown as { editor: { view: EditorView } }).editor.view;
  act(() => view.dispatch(view.state.tr.insertText('서식 창을 열기 전 입력한 문장', 1)));
  await act(async () => { command('format.font'); });
  expect(screen.getByRole('dialog', { name: '글자 모양' })).toBeTruthy();
  await act(async () => { command('file.saveAndClose'); });
  expect(saveFile).toHaveBeenCalledOnce();
  expect(JSON.stringify(openHwpx(new Uint8Array(saveFile.mock.calls[0][0])).content)).toContain('서식 창을 열기 전 입력한 문장');
  expect(exits).toEqual(['close']);
});

it('does not report a failed restore when the user chooses to keep editing', async () => {
  const { items, loadFile, saveFile, recoveryRemove } = await start();
  await click('복구본 열기');
  await click('계속 편집');
  expect(within(recoveryDialog()).queryByRole('alert')).toBeNull();
  expect(screen.getByText(items[0].name)).toBeTruthy();
  expect(screen.getByTestId('save-status').title).toBe('변경사항 있음');
  expect(loadFile).not.toHaveBeenCalled();
  expect(saveFile).not.toHaveBeenCalled();
  expect(recoveryRemove).not.toHaveBeenCalled();
});

it('still warns and retains the draft when Studio rejects the restore', async () => {
  const { loadFile, recoveryRemove } = await start();
  loadFile.mockRejectedValueOnce(new Error('읽기 실패'));
  await click('복구본 열기');
  await click('저장하지 않고 계속');
  expect(loadFile).toHaveBeenCalledOnce();
  expect(within(recoveryDialog()).getByRole('alert').textContent).toContain('복구본');
  expect(recoveryRemove).not.toHaveBeenCalled();
});

