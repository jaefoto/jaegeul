// @vitest-environment node
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

function studio() {
  const { win, handlers, event, electron } = desktopHarness();
  const wasm = { documentGeneration: 1 };
  const execute = vi.fn(() => ({ ok: true }));
  // The production automation object has no public events property. Its
  // dispatcher shares the same WASM bridge as the document loader.
  const context = { composing: false };
  const automation = { options: { dispatcher: { services: { wasm } } }, execute, getContext: () => context };
  const scope = {
    window: { focus() {}, rhwpStudio: { automation } },
    document: { activeElement: null, addEventListener() {}, removeEventListener() {} },
    HTMLInputElement: class {}, HTMLTextAreaElement: class {},
  };
  const run = async (code: string) => runInNewContext(code, scope);
  const frame = { url: 'https://studio.jaegeul.local/', executeJavaScript: vi.fn(run) };
  Object.assign(win.webContents.mainFrame, { frames: [frame] });
  Object.assign(win.webContents, { focusedFrame: frame });
  const edit = async (action: string) => {
    try { return await handlers.get('hancraft:studioEdit')!(event, action); }
    catch (error) { return { ok: false, message: (error as Error).message }; }
  };
  return { win, electron, frame, execute, wasm, run, edit, context };
}

it('rejects an edit before dispatch after choosing to close without saving', async () => {
  const { win, electron, edit, execute } = studio();
  electron.dialog.showMessageBoxSync.mockReturnValueOnce(1);
  const discard = win.webContents.on.mock.calls.find(([name]) => name === 'will-prevent-unload')![1];
  discard({ preventDefault() {} });
  expect(await edit('cut')).toMatchObject({ ok: false, message: expect.stringMatching(/닫/) });
  expect(execute).not.toHaveBeenCalled();
});

it('blocks a new edit during the dirty check and allows retry after closing is cancelled', async () => {
  const { win, edit, execute } = studio();
  let resume!: (ready: boolean) => void;
  const check = new Promise<boolean>(resolve => { resume = resolve; });
  win.webContents.executeJavaScript.mockReturnValueOnce(check);
  const close = win.on.mock.calls.find(([name]) => name === 'close')![1];
  close({ preventDefault() {} });
  try {
    expect(await edit('cut')).toMatchObject({ ok: false, message: expect.stringMatching(/닫/) });
    expect(execute).not.toHaveBeenCalled();
  } finally { resume(false); await check; }
  expect(await edit('cut')).toMatchObject({ ok: true });
  expect(execute).toHaveBeenCalledExactlyOnceWith('edit:cut');
});

it('reports a lost Studio response without leaking a destructuring error', async () => {
  const { frame, win, edit } = studio();
  frame.executeJavaScript.mockResolvedValueOnce(undefined);
  expect(await edit('paste')).toMatchObject({ ok: false, message: expect.stringMatching(/화면|문서|편집/) });
  expect(win.webContents.paste).not.toHaveBeenCalled();
});

it.each([false, true])('pastes only into the same document after IPC (swapped: %s)', async swapped => {
  const { frame, run, wasm, win, edit } = studio();
  frame.executeJavaScript.mockImplementationOnce(async code => {
    const reply = await run(code);
    // Focus, frame identity and renderer generation are all unchanged.
    if (swapped) wasm.documentGeneration++;
    return reply;
  });
  expect(await edit('paste')).toMatchObject({ ok: !swapped });
  expect(win.webContents.paste).toHaveBeenCalledTimes(swapped ? 0 : 1);
});

it.each(['cut', 'paste', 'selectAll'])('조합 중 본문에서 Electron의 %s 명령을 실행하지 않습니다', async action => {
  const { edit, execute, context, win } = studio();
  context.composing = true;
  const result = await edit(action);
  expect.soft(execute).not.toHaveBeenCalled();
  expect.soft(win.webContents.paste).not.toHaveBeenCalled();
  expect(result).toMatchObject({ ok: false, reason: 'disabled' });
  context.composing = false;
  expect(await edit(action)).toMatchObject({ ok: true });
  expect(execute).toHaveBeenCalledExactlyOnceWith(action === 'selectAll' ? 'edit:select-all' : 'edit:' + action);
});

it('붙이기 재시도 직전의 확인에 답이 없으면 붙이지 않고 까닭을 알립니다', async () => {
  const { edit, frame, run, win } = studio();
  frame.executeJavaScript.mockImplementationOnce(run).mockResolvedValueOnce(undefined);
  await expect(edit('paste')).resolves.toMatchObject({ ok: false, reason: 'clipboard-unavailable' });
  expect(win.webContents.paste).not.toHaveBeenCalled();
});

it('붙이기 요청 뒤 Electron의 재시도 전에 조합이 시작되면 중단합니다', async () => {
  const { edit, frame, run, context, win } = studio();
  frame.executeJavaScript.mockImplementationOnce(async code => {
    const result = await run(code);
    context.composing = true;
    return result;
  });
  const result = await edit('paste');
  expect(win.webContents.paste).not.toHaveBeenCalled();
  expect(result).toMatchObject({ ok: false });
});
