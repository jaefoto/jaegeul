import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';

// Mac 앱 메뉴(⌘Z, ⌘B, 표 지우기 등)는 화면의 키보드 처리기를 거치지 않고 onCommand로 바로 들어온다.
// 저장 여부를 묻는 창이나 정보 창이 떠 있을 때 뒤 문서가 바뀌면, 사용자가 보지 못한 상태로 저장되거나 버려진다.
const state = vi.hoisted(() => ({ dirty: true, execute: vi.fn(async () => ({ ok: true })) }));
vi.mock('../src/rhwp/studio', async importOriginal => ({
  ...await importOriginal<typeof import('../src/rhwp/studio')>(), rhwpMode: true,
  createDocumentStudio: async () => ({
    commands: { execute: state.execute, context: async () => ({ isDirty: state.dirty, composing: false, hasSelection: true, canUndo: true, canRedo: true, recoveryRevision: 1 }) },
    hwpctrl: { call: async () => '' }, getSelectionContext: async () => ({ page: 1, documentEpoch: 1 }),
    getDocumentState: async () => ({ documentEpoch: 1 }), exportHwpx: async () => new Uint8Array(), destroy() {},
  }),
}));
afterEach(() => { state.dirty = true; cleanup(); delete window.hancraft; vi.clearAllMocks(); });

async function setup() {
  let nativeCommand: (id: string) => unknown = () => {};
  const studioEditAction = vi.fn(async (_action: string) => ({ ok: true }));
  window.hancraft = {
    platform: 'darwin', openFile: async () => null, saveFile: vi.fn(async () => null), exportPdf: async () => null,
    editAction: vi.fn(async () => {}), studioEditAction,
    onCommand(callback) { nativeCommand = callback; return () => {}; },
  };
  render(createElement(App));
  await screen.findByRole('textbox', { name: '문서 편집 영역' });
  // The 300 ms poll marks the studio document dirty.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)); });
  return { studioEditAction, native: async (id: string) => { await act(async () => { await nativeCommand(id); }); },
    // Commands that wait for the save prompt to be answered.
    start: async (id: string) => { await act(async () => { void nativeCommand(id); await new Promise(resolve => setTimeout(resolve, 50)); }); } };
}

it('저장 여부를 묻는 동안 앱 메뉴의 되돌리기와 서식 명령이 뒤 문서를 바꾸지 않습니다', async () => {
  const app = await setup();
  await app.start('file.new');
  expect(await screen.findByRole('dialog', { name: '저장하지 않은 변경사항' })).toBeTruthy();
  await act(async () => { fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', ctrlKey: true }); });
  await app.native('edit.undo');
  await app.native('format.bold');
  await app.native('table.delete');
  expect(app.studioEditAction).not.toHaveBeenCalled();
  expect(state.execute).not.toHaveBeenCalled();
  // After the prompt is answered, the same menu command reaches the document again.
  fireEvent.click(screen.getByRole('button', { name: '계속 편집' }));
  await app.native('edit.undo');
  expect(app.studioEditAction).toHaveBeenCalledExactlyOnceWith('undo');
});

it('정보 창이 떠 있는 동안 앱 메뉴의 되돌리기가 뒤 문서를 바꾸지 않습니다', async () => {
  const app = await setup();
  await app.native('help.about');
  expect(screen.getByRole('dialog', { name: /정보/ })).toBeTruthy();
  await app.native('edit.undo');
  expect(app.studioEditAction).not.toHaveBeenCalled();
  // Help menu items still switch between the app's own windows as before.
  await app.native('help.feedback');
  expect(screen.getByLabelText('피드백 내용')).toBeTruthy();
});

it('피드백 창의 입력란에서는 앱 메뉴의 붙이기와 되돌리기를 그대로 씁니다', async () => {
  const app = await setup();
  await app.native('help.feedback');
  const input = screen.getByLabelText('피드백 내용');
  expect(document.activeElement).toBe(input);
  await app.native('edit.paste');
  expect(window.hancraft!.editAction).toHaveBeenCalledExactlyOnceWith('paste');
  expect(app.studioEditAction).not.toHaveBeenCalled();
});

it('도움말 창이 떠 있는 동안 Ctrl 단축키와 앱 메뉴가 뒤 문서를 바꾸지 않고, Esc로 창을 닫습니다', async () => {
  const app = await setup();
  await app.native('help.shortcuts');
  expect(screen.getByRole('dialog', { name: /안내/ })).toBeTruthy();
  await act(async () => { fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', ctrlKey: true }); });
  await app.native('edit.undo');
  expect(app.studioEditAction).not.toHaveBeenCalled();
  await act(async () => { fireEvent.keyDown(document.body, { key: 'Escape' }); });
  expect(screen.queryByRole('dialog', { name: /안내/ })).toBeNull();
  await act(async () => { fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', ctrlKey: true }); });
  expect(app.studioEditAction).toHaveBeenCalledExactlyOnceWith('undo');
});

it.each(['file.new', 'help.shortcuts'])('%s 창을 열어도 저장과 다른 이름으로 저장 단축키를 유지합니다', async id => {
  const app = await setup();
  await app.start(id);
  const dialog = screen.getByRole('dialog');
  for (const shiftKey of [false, true]) {
    await act(async () => { fireEvent.keyDown(dialog, { key: 's', code: 'KeyS', ctrlKey: true, shiftKey }); });
    expect(window.hancraft!.saveFile).toHaveBeenLastCalledWith(expect.any(Array), expect.any(String), { mode: shiftKey ? 'saveAs' : 'save' });
  }
});
