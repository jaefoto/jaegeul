import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';

const state = vi.hoisted(() => ({ composing: false, execute: vi.fn(async () => ({ ok: true })) }));
vi.mock('../src/rhwp/studio', async importOriginal => ({
  ...await importOriginal<typeof import('../src/rhwp/studio')>(), rhwpMode: true,
  createDocumentStudio: async () => ({
    commands: { execute: state.execute, context: async () => ({ composing: state.composing, hasSelection: true, canUndo: true, canRedo: true }) },
    hwpctrl: { call: async () => '' }, getSelectionContext: async () => ({ page: 1 }), destroy() {},
  }),
}));
afterEach(() => { state.composing = false; cleanup(); delete window.hancraft; vi.clearAllMocks(); });

async function setup() {
  let nativeCommand: (id: string) => void = () => {};
  const studioEditAction = vi.fn(async (_action: string) => ({ ok: true }));
  window.hancraft = {
    platform: 'darwin', openFile: async () => null, saveFile: async () => null, exportPdf: async () => null,
    editAction: async () => {}, studioEditAction,
    onCommand(callback) { nativeCommand = callback; return () => {}; },
  };
  render(createElement(App));
  await screen.findByRole('textbox', { name: '문서 편집 영역' });
  await act(async () => {});
  return { studioEditAction, native: async (id: string) => { await act(async () => nativeCommand(id)); } };
}

it('uses the same native studio path for the menu, ribbon and Control shortcuts', async () => {
  const app = await setup();
  for (const action of ['copy', 'cut', 'paste', 'selectAll', 'undo', 'redo']) {
    await app.native(`edit.${action}`);
    expect(app.studioEditAction).toHaveBeenLastCalledWith(action);
  }
  app.studioEditAction.mockClear();
  fireEvent.click(screen.getByRole('button', { name: '붙이기' }));
  await waitFor(() => expect(app.studioEditAction).toHaveBeenCalledExactlyOnceWith('paste'));
  app.studioEditAction.mockClear();
  fireEvent.keyDown(window, { key: 'v', ctrlKey: true });
  await waitFor(() => expect(app.studioEditAction).toHaveBeenCalledExactlyOnceWith('paste'));
  expect(state.execute).not.toHaveBeenCalled();
});

it('leaves Command shortcuts to the native menu without running a duplicate paste', async () => {
  const app = await setup();
  fireEvent.keyDown(window, { key: 'v', metaKey: true });
  expect(app.studioEditAction).not.toHaveBeenCalled();
  await app.native('edit.paste');
  expect(app.studioEditAction).toHaveBeenCalledExactlyOnceWith('paste');
});

it('shows a native clipboard failure instead of silently ignoring it', async () => {
  const app = await setup();
  app.studioEditAction.mockRejectedValueOnce(new Error('클립보드에 접근하지 못했습니다.'));
  await app.native('edit.paste');
  expect((await screen.findByRole('alert')).textContent).toContain('클립보드에 접근하지 못했습니다.');
});

it.each(['undo', 'redo'])('protects an active studio composition from SDK %s', async action => {
  const app = await setup();
  delete window.hancraft;
  state.composing = true;
  await app.native('edit.' + action);
  expect(state.execute).not.toHaveBeenCalled();
  state.composing = false;
  await app.native('edit.' + action);
  expect(state.execute).toHaveBeenCalledExactlyOnceWith('edit:' + action, undefined, { allowDialog: true });
});

it.each([
  ['insert.pageBreak', 'page:break'], ['format.fontSizeIncrease', 'format:font-size-increase'],
  ['edit.selectAll', 'edit:select-all'], ['edit.cut', 'edit:cut'], ['edit.paste', 'edit:paste'],
])('조합이 끝나야 메뉴의 %s 명령을 SDK에 전달합니다', async (id, mapped) => {
  const app = await setup();
  delete window.hancraft!.studioEditAction;
  state.composing = true;
  await app.native(id);
  expect(state.execute).not.toHaveBeenCalled();
  state.composing = false;
  await app.native(id);
  expect(state.execute).toHaveBeenCalledExactlyOnceWith(mapped, undefined, { allowDialog: true });
});

it.each(['edit.findNext', 'edit.findPrevious'])('조합이 끝나야 메뉴의 %s 명령으로 선택을 옮깁니다', async id => {
  const app = await setup();
  state.composing = true;
  await app.native(id);
  expect(state.execute).not.toHaveBeenCalled();
  state.composing = false;
  await app.native(id);
  expect(state.execute).toHaveBeenCalledExactlyOnceWith('edit:find-again', expect.anything(), { allowDialog: true });
});
