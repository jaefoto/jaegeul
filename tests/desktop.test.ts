import { createRequire } from 'node:module';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

import { desktopHarness } from './fixtures/desktopHarness';

const require = createRequire(import.meta.url);
const { feedURL } = require('../updater/update-config.json');
const cpuFeedURL = new URL(`${process.arch === 'arm64' ? 'arm64' : 'x86_64'}/stable.json`, feedURL).href;
describe('packaged editor startup update wiring', () => {
  function startupFixture() {
    const keys = generateKeyPairSync('ed25519');
    const config = { feedURL,
      publicKey: Buffer.from(keys.publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64') };
    const payload = Buffer.from(JSON.stringify({ schema: 1, version: '0.7.8', minimumSystemVersion: '13.0',
      supportedVersions: ['0.7.7'],
      // 0.8.6+: the editor reads the feed of its own CPU type (electron/update-check.cjs channelConfig).
      artifact: { url: new URL('0.7.8/payload.zip', cpuFeedURL).href, size: 10, sha256: 'a'.repeat(64) },
      history: [{ version: '0.7.8', notes: ['시작 업데이트 알림'] }] }));
    const body = JSON.stringify({ payload: payload.toString('base64'), signature: sign(null, payload, keys.privateKey).toString('base64') });
    const fetchImpl = vi.fn(async (_url: string, options: any) => {
      // The editor's private HTTPS handler otherwise blocks external origins.
      return options.bypassCustomProtocolHandlers ? new Response(body) : new Response('blocked', { status: 403 });
    });
    const harness = desktopHarness(true, '', '새 문서.hwpx', false, { config, currentVersion: '0.7.7', fetchImpl });
    const { win, event, handlers } = harness;
    // Stands in for UpdateDialog: takes the question from main and sends the answer back.
    const view = vi.fn(async (_update: any) => ({ response: 1 }));
    const take = () => {
      const update = handlers.get('hancraft:takeUpdatePrompt')!(event);
      if (update) void view(update).then(({ response }) => handlers.get('hancraft:answerUpdate')!(event, update.id, response === 0));
    };
    win.webContents.send.mockImplementation((channel: string) => { if (channel === 'hancraft:updateAvailable') take(); });
    return { ...harness, view, take };
  }
  it('ignores a late update approval from a closed window after another one opens', async () => {
    const { win, electron, view } = startupFixture();
    let finish!: (result: { response: number }) => void;
    view.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const menu = electron.Menu.setApplicationMenu.mock.calls[0][0][0].submenu;
    const pending = menu.find((item: any) => item.id === 'help.checkUpdates').click();
    await vi.waitFor(() => expect(view).toHaveBeenCalledOnce());
    win.on.mock.calls.find(call => call[0] === 'closed')![1]();
    Object.assign(electron.BrowserWindow, { getAllWindows: () => [] });
    electron.app.on.mock.calls.find(call => call[0] === 'activate')![1]();
    expect(win.loadURL).toHaveBeenCalledTimes(2);
    finish({ response: 0 });
    await pending;
    expect(electron.app.quit).not.toHaveBeenCalled();
    expect(view).toHaveBeenCalledOnce();
  });

  it('keeps a manual check in the replacement window separate from an old dialog', async () => {
    const { win, electron, view } = startupFixture();
    let finish!: (result: { response: number }) => void;
    view.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const menu = electron.Menu.setApplicationMenu.mock.calls[0][0][0].submenu;
    const check = menu.find((item: any) => item.id === 'help.checkUpdates').click;
    const pending = check();
    await vi.waitFor(() => expect(view).toHaveBeenCalledOnce());
    win.on.mock.calls.find(call => call[0] === 'closed')![1]();
    Object.assign(electron.BrowserWindow, { getAllWindows: () => [] });
    electron.app.on.mock.calls.find(call => call[0] === 'activate')![1]();
    // The harness reuses the mock object, but Electron assigns a new BrowserWindow id.
    Object.assign(win, { id: 2 });
    const again = [check(), check()];
    finish({ response: 0 });
    await Promise.all([pending, ...again]);
    expect(electron.app.quit).not.toHaveBeenCalled();
    expect(view).toHaveBeenCalledTimes(2);
  });

  it('keeps one prompt when only the renderer reloads and still waits for ordinary Quit', async () => {
    const { win, electron, view } = startupFixture();
    let finish!: (result: { response: number }) => void;
    view.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const menu = electron.Menu.setApplicationMenu.mock.calls[0][0][0].submenu;
    const check = menu.find((item: any) => item.id === 'help.checkUpdates').click;
    const pending = check();
    await vi.waitFor(() => expect(view).toHaveBeenCalledOnce());
    win.webContents.on.mock.calls.find(call => call[0] === 'render-process-gone')![1]({}, { reason: 'crashed' });
    const again = check();
    finish({ response: 0 });
    await Promise.all([pending, again]);
    expect(view).toHaveBeenCalledOnce();
    expect(electron.app.quit).toHaveBeenCalledOnce();
    expect(electron.app.relaunch).not.toHaveBeenCalled();
  });

  it('checks after the document window is visible and bypasses only the main-process private protocol handler', async () => {
    const { win, electron, view } = startupFixture();
    expect(electron.net.fetch).not.toHaveBeenCalled();
    const ready = win.once.mock.calls.find(call => call[0] === 'ready-to-show')![1] as () => void;
    ready();
    await vi.waitFor(() => expect(view).toHaveBeenCalledTimes(1));
    expect(win.showInactive).toHaveBeenCalledOnce();
    expect(electron.net.fetch.mock.calls[0][1]).toMatchObject({ bypassCustomProtocolHandlers: true, redirect: 'error', credentials: 'omit' });
    expect(electron.net.fetch.mock.calls[0][0]).toBe(cpuFeedURL);
    expect(electron.app.quit).not.toHaveBeenCalled();
    expect(electron.shell.openPath).not.toHaveBeenCalled();
  });
  it('schedules the bundled updater only after ordinary Quit succeeds and preserves cancel/save choices', async () => {
    const { win, electron, view } = startupFixture();
    view.mockResolvedValue({ response: 0 });
    const ready = win.once.mock.calls.find(call => call[0] === 'ready-to-show')![1] as () => void;
    ready();
    await vi.waitFor(() => expect(electron.app.quit).toHaveBeenCalledOnce());
    expect(electron.shell.openPath).not.toHaveBeenCalled();
    expect(electron.app.relaunch).not.toHaveBeenCalled();
    const beforeQuit = electron.app.on.mock.calls.find(call => call[0] === 'before-quit')![1] as () => void;
    const beforeUnload = win.webContents.on.mock.calls.find(call => call[0] === 'will-prevent-unload')![1] as (event: any) => void;
    const event = { preventDefault: vi.fn() };
    beforeQuit();
    electron.dialog.showMessageBoxSync.mockReturnValue(2);
    beforeUnload(event);
    const willQuit = electron.app.on.mock.calls.find(call => call[0] === 'will-quit')![1] as () => void;
    willQuit();
    expect(electron.app.relaunch).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(win.close).not.toHaveBeenCalled();
    beforeQuit();
    electron.dialog.showMessageBoxSync.mockReturnValue(0);
    beforeUnload(event);
    expect(win.webContents.send).toHaveBeenLastCalledWith('hancraft:command', 'file.saveAndQuit');
  });
  it('relaunches into the updater on confirmed exit without opening it while the editor is running', async () => {
    const { win, electron, view } = startupFixture();
    view.mockResolvedValue({ response: 0 });
    win.once.mock.calls.find(call => call[0] === 'ready-to-show')![1]();
    await vi.waitFor(() => expect(electron.app.quit).toHaveBeenCalledOnce());
    electron.app.on.mock.calls.find(call => call[0] === 'will-quit')![1]();
    expect(electron.app.relaunch).toHaveBeenCalledExactlyOnceWith({ execPath: '/usr/bin/open', args: ['-a', '/unit-only/Resources/JaegeulUpdater.app'] });
  });
  it('clears the original update intent before an asynchronous save and requires a new trusted update-after-save request', async () => {
    const { win, electron, event, handlers, view } = startupFixture();
    view.mockResolvedValue({ response: 0 });
    win.once.mock.calls.find(call => call[0] === 'ready-to-show')![1]();
    await vi.waitFor(() => expect(electron.app.quit).toHaveBeenCalledOnce());
    electron.app.on.mock.calls.find(call => call[0] === 'before-quit')![1]();
    electron.dialog.showMessageBoxSync.mockReturnValue(0);
    win.webContents.on.mock.calls.find(call => call[0] === 'will-prevent-unload')![1]({ preventDefault: vi.fn() });
    expect(win.webContents.send).toHaveBeenLastCalledWith('hancraft:command', 'file.saveAndUpdate');
    electron.app.on.mock.calls.find(call => call[0] === 'will-quit')![1]();
    expect(electron.app.relaunch).not.toHaveBeenCalled();
    await expect(handlers.get('hancraft:quitForUpdate')!({ ...event, senderFrame: {} })).rejects.toThrow(/문서 창/);
    await handlers.get('hancraft:quitForUpdate')!(event);
    electron.app.on.mock.calls.find(call => call[0] === 'will-quit')![1]();
    expect(electron.app.relaunch).toHaveBeenCalledOnce();
  });
  it('drops an update-after-save request if the renderer crashes during updater preparation', async () => {
    const { win, electron, event, handlers } = startupFixture();
    const preparing = handlers.get('hancraft:quitForUpdate')!(event);
    // The executable check is asynchronous. Lose the original renderer before it completes.
    win.webContents.on.mock.calls.find(call => call[0] === 'render-process-gone')![1]({}, { reason: 'crashed' });
    await Promise.allSettled([preparing]);
    expect(win.loadURL).toHaveBeenCalledTimes(2);
    expect(electron.app.quit).not.toHaveBeenCalled();
    // A later normal quit must not revive the cancelled handoff either.
    electron.app.on.mock.calls.find(call => call[0] === 'will-quit')![1]();
    expect(electron.app.relaunch).not.toHaveBeenCalled();
  });
  it('checks again every 90 minutes while running, only when online', async () => {
    vi.useFakeTimers();
    try {
      const { electron } = startupFixture();
      (electron.net as any).isOnline = vi.fn(() => false);
      await vi.advanceTimersByTimeAsync(90 * 60 * 1000);
      expect(electron.net.fetch).not.toHaveBeenCalled();
      (electron.net as any).isOnline.mockReturnValue(true);
      await vi.advanceTimersByTimeAsync(90 * 60 * 1000);
      expect(electron.net.fetch).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
  it('remembers 나중에 in the user data folder', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'hancraft-postponed-'));
    try {
      const { win, electron } = startupFixture();
      electron.app.getPath.mockReturnValue(directory);
      win.once.mock.calls.find(call => call[0] === 'ready-to-show')![1]();
      await vi.waitFor(() => expect(JSON.parse(readFileSync(path.join(directory, 'update-postponed.json'), 'utf8'))).toEqual({ version: '0.7.8' }));
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
  it('handles the native update menu in main before the renderer and license gate, including repeated checks', async () => {
    const { win, electron, license, view } = startupFixture();
    license.allows.mockReturnValue(false);
    const appMenu = (electron.Menu.setApplicationMenu.mock.calls[0][0] as any[])[0].submenu;
    const aboutIndex = appMenu.findIndex((item: any) => item.id === 'help.about');
    const checkUpdates = appMenu[aboutIndex + 1];
    expect(checkUpdates).toMatchObject({ id: 'help.checkUpdates', label: '업데이트 확인…' });
    expect(appMenu[aboutIndex + 2]).toMatchObject({ id: 'help.feedback', label: '피드백 보내기…' });
    await checkUpdates.click();
    await checkUpdates.click();
    expect(electron.net.fetch).toHaveBeenCalledTimes(2);
    expect(view).toHaveBeenCalledTimes(2);
    expect(win.webContents.send).not.toHaveBeenCalledWith('hancraft:command', 'help.checkUpdates');
    expect(license.allows).not.toHaveBeenCalledWith('help.checkUpdates');
  });
  it('gives the document window the structured notes and leaves the native alert unused', async () => {
    const { win, electron, view } = startupFixture();
    win.once.mock.calls.find(call => call[0] === 'ready-to-show')![1]();
    await vi.waitFor(() => expect(view).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ version: '0.7.8', currentVersion: '0.7.7',
      entries: [expect.objectContaining({ version: '0.7.8', notes: ['시작 업데이트 알림'] })] })));
    expect(electron.dialog.showMessageBox).not.toHaveBeenCalled();
  });
  it('still accepts the open question after a cancelled Quit', async () => {
    const { win, electron, view } = startupFixture();
    let finish!: (result: { response: number }) => void;
    view.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    win.once.mock.calls.find(call => call[0] === 'ready-to-show')![1]();
    await vi.waitFor(() => expect(view).toHaveBeenCalledOnce());
    electron.app.on.mock.calls.find(call => call[0] === 'before-quit')![1]();
    electron.dialog.showMessageBoxSync.mockReturnValue(2);
    win.webContents.on.mock.calls.find(call => call[0] === 'will-prevent-unload')![1]({ preventDefault: vi.fn() });
    finish({ response: 0 });
    await vi.waitFor(() => expect(electron.app.quit).toHaveBeenCalledOnce());
  });
  it('gives the document frame its focused field back when focus returns from a dialog', () => {
    const { win } = startupFixture();
    const executeJavaScript = vi.fn(async (_script: string) => {});
    Object.assign(win.webContents.mainFrame, { frames: [{ url: 'https://studio.jaegeul.local/?chrome=embed', executeJavaScript }] });
    const loaded = win.webContents.on.mock.calls.find((call: unknown[]) => call[0] === 'did-frame-finish-load')![1];
    loaded({}, true);
    expect(executeJavaScript).not.toHaveBeenCalled();
    loaded({}, false);
    document.body.innerHTML = '<textarea></textarea><input>';
    const [field, other] = document.querySelectorAll<HTMLElement>('textarea,input');
    new Function(executeJavaScript.mock.calls[0][0])();
    const back = () => { window.dispatchEvent(new Event('focus')); return document.activeElement; };
    expect(back()).toBe(document.body);
    field.focus(); field.blur();
    expect(back()).toBe(field);
    other.focus();
    expect(back()).toBe(other);
    other.blur(); other.remove();
    expect(back()).toBe(document.body);
    document.body.innerHTML = '';
  });
  it('accepts answers only from the document frame and only for the current question', async () => {
    const { win, electron, event, handlers, view } = startupFixture();
    view.mockImplementationOnce(() => new Promise(() => {}));
    win.once.mock.calls.find(call => call[0] === 'ready-to-show')![1]();
    await vi.waitFor(() => expect(view).toHaveBeenCalledOnce());
    const { id } = view.mock.calls[0][0];
    for (const channel of ['hancraft:takeUpdatePrompt', 'hancraft:answerUpdate']) {
      expect(() => handlers.get(channel)!({ ...event, senderFrame: {} }, id, true)).toThrow(/문서 창/);
    }
    handlers.get('hancraft:answerUpdate')!(event, id + 1, true);
    expect(handlers.get('hancraft:takeUpdatePrompt')!(event)).toMatchObject({ id });
    expect(electron.app.quit).not.toHaveBeenCalled();
  });
  it.each(['never mounts', 'crashes'])('falls back to the native alert when the view %s', async failure => {
    vi.useFakeTimers();
    try {
      const { win, electron, view } = startupFixture();
      if (failure === 'never mounts') win.webContents.send.mockImplementation(() => {});
      else view.mockImplementation(() => new Promise(() => {}));
      win.once.mock.calls.find(call => call[0] === 'ready-to-show')![1]();
      await vi.waitFor(() => expect(win.webContents.send).toHaveBeenCalledWith('hancraft:updateAvailable'));
      if (failure === 'crashes') {
        // A mounted view may take any time to answer; only its loss starts the wait again.
        await vi.advanceTimersByTimeAsync(60000);
        win.webContents.on.mock.calls.find(call => call[0] === 'render-process-gone')![1]({}, { reason: 'crashed' });
      }
      await vi.advanceTimersByTimeAsync(4900);
      expect(electron.dialog.showMessageBox).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(100);
      expect(electron.dialog.showMessageBox).toHaveBeenCalledOnce();
      const options = electron.dialog.showMessageBox.mock.calls[0][1];
      expect(options).toMatchObject({ message: '재글 0.7.8 업데이트가 있습니다.', buttons: ['업데이트', '나중에'] });
      expect(options).not.toHaveProperty('update');
    } finally { vi.useRealTimers(); }
  });
  it.each([false, true])('keeps an unavailable notice with its own window (packaged: %s)', async packaged => {
    const { win, electron } = desktopHarness(true, '', '새 문서.hwpx', false, packaged ? { config: {} } : undefined);
    const menu = electron.Menu.setApplicationMenu.mock.calls[0][0][0].submenu;
    const check = menu.find((item: any) => item.id === 'help.checkUpdates').click;
    const dismiss: Array<(value: { response: number }) => void> = [];
    const show = electron.dialog.showMessageBox;
    show.mockImplementation(() => new Promise(resolve => { dismiss.push(resolve); }));
    Object.assign(win, { id: 1 });
    const previous = check();
    expect(show.mock.calls[0][1]).toMatchObject({ type: 'warning', buttons: ['확인'] });
    win.on.mock.calls.find(call => call[0] === 'closed')![1]();
    Object.assign(electron.BrowserWindow, { getAllWindows: () => [] });
    electron.app.on.mock.calls.find(call => call[0] === 'activate')![1]();
    Object.assign(win, { id: 2 });
    const current = [check(), check()];
    expect(show).toHaveBeenCalledTimes(2);
    dismiss[0]({ response: 0 });
    await previous;
    current.push(check());
    expect(show).toHaveBeenCalledTimes(2);
    dismiss[1]({ response: 0 });
    await Promise.all(current);
    const next = check();
    expect(show).toHaveBeenCalledTimes(3);
    dismiss[2]({ response: 0 });
    await next;
    expect(electron.net.fetch).not.toHaveBeenCalled();
  });

  it('explains an unavailable checker and coalesces repeated clicks without renderer routing', async () => {
    const { win, electron } = desktopHarness();
    let dismiss!: (result: { response: number }) => void;
    electron.dialog.showMessageBox.mockImplementation(() => new Promise(resolve => { dismiss = resolve; }));
    const appMenu = (electron.Menu.setApplicationMenu.mock.calls[0][0] as any[])[0].submenu;
    const checkUpdates = appMenu.find((item: any) => item.id === 'help.checkUpdates');
    expect(checkUpdates).toBeDefined();
    const first = checkUpdates.click();
    const second = checkUpdates.click();
    expect(electron.dialog.showMessageBox).toHaveBeenCalledTimes(1);
    expect(electron.dialog.showMessageBox.mock.calls[0][1]).toMatchObject({ type: 'warning', buttons: ['확인'] });
    dismiss({ response: 0 });
    await Promise.all([first, second]);
    expect(win.webContents.send).not.toHaveBeenCalledWith('hancraft:command', 'help.checkUpdates');
  });
});

describe('unsaved close choices and installed-font IPC', () => {
  it('offers save, discard and cancel, allowing unload only for discard', () => {
    const { win, electron } = desktopHarness();
    const beforeUnload = win.webContents.on.mock.calls.find(call => call[0] === 'will-prevent-unload')![1] as (event: any) => void;
    for (const choice of [2, 1, 0]) {
      electron.dialog.showMessageBoxSync.mockReturnValue(choice);
      const event = { preventDefault: vi.fn() };
      beforeUnload(event);
      expect(event.preventDefault).toHaveBeenCalledTimes(choice === 1 ? 1 : 0);
    }
    const options = electron.dialog.showMessageBoxSync.mock.calls[0][1];
    expect(options).toMatchObject({ message: '새 문서.hwpx을 저장할까요?', buttons: ['저장', '저장 안 함', '취소'], defaultId: 0, cancelId: 2 });
    expect(win.webContents.send).toHaveBeenCalledExactlyOnceWith('hancraft:command', 'file.saveAndClose');
    expect(win.close).not.toHaveBeenCalled();
  });

  it.each(['회의록.hwpx', '2026 보고서 & 검토.hwpx'])('identifies the current document in the localized save question: %s', name => {
    const { win, electron } = desktopHarness(true, '', name);
    const beforeUnload = win.webContents.on.mock.calls.find(call => call[0] === 'will-prevent-unload')![1] as (event: any) => void;
    beforeUnload({ preventDefault: vi.fn() });
    const options = electron.dialog.showMessageBoxSync.mock.calls[0][1];
    expect(options.message).toBe(`${name}을 저장할까요?`);
    expect(options.detail).toBeUndefined();
  });

  it('retries window closure only through a trusted closeAfterSave IPC', async () => {
    const { win, event, handlers } = desktopHarness();
    const close = handlers.get('hancraft:closeAfterSave')!;
    await expect(close({ ...event, senderFrame: { url: 'https://example.com' } })).rejects.toThrow(/문서 창/);
    expect(win.close).not.toHaveBeenCalled();
    await close(event);
    expect(win.close).toHaveBeenCalledTimes(1);
  });

  it('preserves app Quit as saveAndQuit and immediately clears intent even if saving is canceled or fails', () => {
    const { win, electron } = desktopHarness();
    const beforeQuit = electron.app.on.mock.calls.find(call => call[0] === 'before-quit')?.[1] as (() => void) | undefined;
    const beforeUnload = win.webContents.on.mock.calls.find(call => call[0] === 'will-prevent-unload')![1] as (event: any) => void;
    expect(beforeQuit).toBeTypeOf('function');
    electron.dialog.showMessageBoxSync.mockReturnValue(0);
    beforeQuit!();
    const event = { preventDefault: vi.fn() };
    beforeUnload(event);
    expect(win.webContents.send).toHaveBeenLastCalledWith('hancraft:command', 'file.saveAndQuit');
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(electron.app.quit).not.toHaveBeenCalled();
    // No successful-save IPC follows. A later ordinary close must stay a window close.
    beforeUnload(event);
    expect(win.webContents.send).toHaveBeenLastCalledWith('hancraft:command', 'file.saveAndClose');
  });

  it('clears Quit intent after canceling the close choice', () => {
    const { win, electron } = desktopHarness();
    const beforeQuit = electron.app.on.mock.calls.find(call => call[0] === 'before-quit')?.[1] as (() => void) | undefined;
    const beforeUnload = win.webContents.on.mock.calls.find(call => call[0] === 'will-prevent-unload')![1] as (event: any) => void;
    expect(beforeQuit).toBeTypeOf('function');
    beforeQuit!();
    electron.dialog.showMessageBoxSync.mockReturnValue(2);
    beforeUnload({ preventDefault: vi.fn() });
    expect(win.webContents.send).not.toHaveBeenCalled();
    electron.dialog.showMessageBoxSync.mockReturnValue(0);
    beforeUnload({ preventDefault: vi.fn() });
    expect(win.webContents.send).toHaveBeenCalledExactlyOnceWith('hancraft:command', 'file.saveAndClose');
  });

  it('quits the application only through trusted quitAfterSave while ordinary close remains separate', async () => {
    const { win, electron, event, handlers } = desktopHarness();
    const quit = handlers.get('hancraft:quitAfterSave')!;
    await expect(quit({ ...event, senderFrame: {} })).rejects.toThrow(/문서 창/);
    expect(electron.app.quit).not.toHaveBeenCalled();
    await quit(event);
    expect(electron.app.quit).toHaveBeenCalledTimes(1);
    expect(win.close).not.toHaveBeenCalled();
    await handlers.get('hancraft:closeAfterSave')!(event);
    expect(win.close).toHaveBeenCalledTimes(1);
    expect(electron.app.quit).toHaveBeenCalledTimes(1);
  });

  it('enumerates fonts for trusted frames and propagates native discovery failures', async () => {
    const { event, handlers, getInstalledFonts } = desktopHarness();
    const fonts = handlers.get('hancraft:fonts')!;
    await expect(fonts({ ...event, senderFrame: {} })).rejects.toThrow(/문서 창/);
    expect(getInstalledFonts).not.toHaveBeenCalled();
    await expect(fonts(event)).resolves.toEqual(['함초롬바탕', '함초롬돋움']);
    getInstalledFonts.mockRejectedValueOnce(new Error('native catalog unavailable'));
    await expect(fonts(event)).rejects.toThrow('native catalog unavailable');
  });

  it('exposes closeAfterSave, quitAfterSave and listFonts without renderer-selected IPC or shell arguments', async () => {
    let bridge: any;
    const invoke = vi.fn(async () => undefined);
    runInNewContext(readFileSync(require.resolve('../electron/preload.cjs'), 'utf8'), {
      require: () => ({ contextBridge: { exposeInMainWorld: (_name: string, value: any) => { bridge = value; } }, ipcRenderer: { invoke } }),
      process: { platform: 'darwin' },
    });
    await bridge.closeAfterSave(); await bridge.quitAfterSave(); await bridge.listFonts();
    expect(invoke.mock.calls).toEqual([['hancraft:closeAfterSave'], ['hancraft:quitAfterSave'], ['hancraft:fonts']]);
  });
});

describe('native window size and interactive printing', () => {
  it('refreshes the rhwp dirty snapshot before continuing a native close or quit', async () => {
    const {win,electron}=desktopHarness();
    const close=win.on.mock.calls.find(call=>call[0]==='close')?.[1] as ((event:any)=>void)|undefined;
    expect(close).toBeTypeOf('function');
    let resolve!:(value:boolean)=>void;
    win.webContents.executeJavaScript.mockImplementation(()=>new Promise<boolean>(done=>{resolve=done}));
    const event={preventDefault:vi.fn()};close!(event);
    expect(event.preventDefault).toHaveBeenCalled();expect(win.close).not.toHaveBeenCalled();
    resolve(true);await Promise.resolve();await Promise.resolve();
    expect(win.close).toHaveBeenCalledTimes(1);expect(electron.app.quit).not.toHaveBeenCalled();
  });
  it('serves the packaged document shell from the private HTTPS origin required by rhwp', () => {
    const {win}=desktopHarness();
    expect(win.loadURL).toHaveBeenCalledWith('https://jaegeul.local/index.html');
  });
  it('allows half-screen sizes while retaining the full product window and internal app identity', () => {
    const { options, electron, win, installWindowControls } = desktopHarness();
    const product = require('../product.json');
    expect([options.minWidth, options.minHeight]).toEqual([480, 320]);
    expect(options.title).toBe(product.name);
    expect(options.trafficLightPosition).toBeUndefined();
    expect(installWindowControls).toHaveBeenCalledExactlyOnceWith(win);
    expect(electron.app.setName).toHaveBeenCalledWith(product.name);
  });

  it('waits for document fonts before showing interactive print without a PDF save dialog', async () => {
    const { win, electron, event, handlers } = desktopHarness();
    let ready!: () => void;
    win.webContents.executeJavaScript.mockImplementation(() => new Promise<boolean>(resolve => { ready = () => resolve(true); }));
    const printing = handlers.get('hancraft:print')!(event);
    expect(win.webContents.print).not.toHaveBeenCalled();
    ready();
    await expect(printing).resolves.toEqual({ canceled: false });
    expect(win.webContents.print.mock.calls[0][0]).toEqual({ silent: false, printBackground: true });
    expect(electron.dialog.showSaveDialog).not.toHaveBeenCalled();
    expect(win.webContents.printToPDF).not.toHaveBeenCalled();
  });

  it('returns cancellation only for Electron print cancellation and rejects printer failures', async () => {
    const canceled = desktopHarness(false, 'Print job canceled');
    await expect(canceled.handlers.get('hancraft:print')!(canceled.event)).resolves.toEqual({ canceled: true });
    for (const reason of ['Invalid printer settings', 'Print job failed', '']) {
      const failed = desktopHarness(false, reason);
      await expect(failed.handlers.get('hancraft:print')!(failed.event)).rejects.toThrow(/인쇄/);
    }
  });

  it('rejects untrusted print frames before loading fonts or opening print UI', async () => {
    const { win, event, handlers } = desktopHarness();
    await expect(handlers.get('hancraft:print')!({ ...event, senderFrame: { url: 'file:///etc/passwd' } })).rejects.toThrow(/문서 창/);
    expect(win.webContents.executeJavaScript).not.toHaveBeenCalled();
    expect(win.webContents.print).not.toHaveBeenCalled();
  });

  it('exposes the narrow printDocument preload method through its dedicated IPC', async () => {
    let bridge: any;
    const invoke = vi.fn(async () => ({ canceled: true }));
    runInNewContext(readFileSync(require.resolve('../electron/preload.cjs'), 'utf8'), {
      require: () => ({ contextBridge: { exposeInMainWorld: (_name: string, value: any) => { bridge = value; } }, ipcRenderer: { invoke } }),
      process: { platform: 'darwin' },
    });
    await expect(bridge.printDocument()).resolves.toEqual({ canceled: true });
    expect(invoke).toHaveBeenCalledWith('hancraft:print');
  });
});
// Dropping any of these guards would let renderer data reach privileged I/O.
describe('desktop trust boundary', () => {
  it('accepts bytes without changing the binary document', () => {
    const { validateBytes } = require('../electron/security.cjs');
    expect([...validateBytes([0, 80, 75, 255])]).toEqual([0, 80, 75, 255]);
  });

  it.each([null, {}, 'PK', [], [256], [-1], [1.5], [NaN], [undefined]])('rejects malformed document bytes %j', (value) => {
    const { validateBytes } = require('../electron/security.cjs');
    expect(() => validateBytes(value)).toThrow();
  });

  it('rejects a document beyond the supported size', () => {
    const { validateBytes } = require('../electron/security.cjs');
    expect(() => validateBytes(new Array(32 * 1024 * 1024 + 1))).toThrow(/32/);
  });

  it.each([
    ['보고서.hwpx', '보고서.hwpx'],
    ['../../secret.hwpx', 'secret.hwpx'],
    ['C:\\folder\\문서.hwpx', '문서.hwpx'],
    ['', '새 문서.hwpx'],
    ['보고서', '보고서.hwpx'],
    ['보고서.hwp', '보고서.hwp.hwpx'],
  ])('limits save suggestions to a document name: %s', (input, expected) => {
    const { safeSuggestedName } = require('../electron/security.cjs');
    expect(safeSuggestedName(input)).toBe(expected);
  });

  it('trusts only the app document, including hash navigation', () => {
    const { isTrustedUrl } = require('../electron/security.cjs');
    const entry = 'file:///Applications/HANCRAFT.app/Contents/Resources/app/dist/index.html';
    expect(isTrustedUrl(entry + '#page-2', entry)).toBe(true);
    expect(isTrustedUrl('file:///etc/passwd', entry)).toBe(false);
    expect(isTrustedUrl('https://example.com', entry)).toBe(false);
    expect(isTrustedUrl('http://127.0.0.1:5173.evil.test', 'http://127.0.0.1:5173/')).toBe(false);
    expect(isTrustedUrl('http://127.0.0.1:5173/', 'http://127.0.0.1:5173/')).toBe(true);
  });

  it('allows only clipboard edit actions and rejects arbitrary methods', () => {
    const { validateEditAction } = require('../electron/security.cjs');
    for (const action of ['cut', 'copy', 'paste']) expect(validateEditAction(action)).toBe(action);
    for (const action of ['executeJavaScript', 'loadURL', '__proto__', null, {}]) {
      expect(() => validateEditAction(action)).toThrow();
    }
  });
});

describe('save destination authorization', () => {
  const chosen = '/chosen/report.hwpx';
  it('writes an ordinary save to the exact path previously chosen in an OS dialog', () => {
    const { resolveSaveTarget } = require('../electron/security.cjs');
    expect(resolveSaveTarget({ mode: 'save', path: chosen }, new Set([chosen]))).toBe(chosen);
  });

  it('asks for a path for a new document, save-as, and older bridge calls', () => {
    const { resolveSaveTarget } = require('../electron/security.cjs');
    for (const options of [undefined, { mode: 'save' }, { mode: 'saveAs', path: chosen }]) {
      expect(resolveSaveTarget(options, new Set([chosen]))).toBeNull();
    }
  });

  it.each([
    null, 'save', {}, { mode: 'delete' }, { mode: 'save', path: 42 },
    { mode: 'save', path: '/private/never-selected.hwpx' }, { mode: 'save', path: '' },
  ])('rejects an invalid mode or renderer-invented destination %j', options => {
    const { resolveSaveTarget } = require('../electron/security.cjs');
    expect(() => resolveSaveTarget(options, new Set([chosen]))).toThrow(/저장|경로/);
  });
});

describe('DOCX/PDF native import source protection', () => {
  it.each(['docx', 'pdf'])('opens %s without granting overwrite permission, and requires HWPX for Save As', async extension => {
    const folder = mkdtempSync(path.join(tmpdir(), 'jaegeul-import-'));
    try {
      const original = path.join(folder, `source.${extension}`);
      const source = Buffer.from('synthetic original document bytes');
      const exported = readFileSync('samples/01-korean.hwpx');
      writeFileSync(original, source);
      const { event, handlers, electron } = desktopHarness();
      electron.dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [original] });
      expect(await handlers.get('hancraft:open')!(event)).toMatchObject({ path: original, name: `source.${extension}`, bytes: Array.from(source) });
      expect(electron.dialog.showOpenDialog.mock.calls[0][1].filters[0].extensions).toEqual(['hwpx', 'hwp', 'docx', 'pdf']);
      const save = handlers.get('hancraft:save')!;
      await expect(save(event, [...exported], 'converted.hwpx', { mode: 'save', path: original })).rejects.toThrow(/경로/);
      electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: original });
      await expect(save(event, [...exported], 'converted.hwpx', { mode: 'saveAs' })).rejects.toThrow(/HWPX/);
      expect(readFileSync(original)).toEqual(source);
      const converted = path.join(folder, 'converted.hwpx');
      electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: converted });
      expect(await save(event, [...exported], 'converted.hwpx', { mode: 'saveAs' })).toEqual({
        path: converted, name: 'converted.hwpx', revision: expect.stringMatching(/^[a-f0-9]{64}$/), targetKey: expect.any(String),
      });
      expect(readFileSync(converted)).toEqual(exported);
      expect(readFileSync(original)).toEqual(source);
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });
});

describe('installed Mac menu contract', () => {
  const items = (menu: any[]): any[] => menu.flatMap(item => [item, ...items(item.submenu ?? [])]);

  it('routes original Mac dialog shortcuts to the agreed shared command IDs once', () => {
    const { buildMenuTemplate } = require('../electron/menu.cjs');
    const sent: string[] = [];
    const all = items(buildMenuTemplate('darwin', (id: string) => sent.push(id)));
    for (const [id, accelerator] of [
      ['edit.replace', 'CmdOrCtrl+Shift+H'], ['format.font', 'CmdOrCtrl+L'],
      ['format.paragraph', 'CmdOrCtrl+T'], ['page.setup', 'F7'],
      ['edit.findNext', 'CmdOrCtrl+G'], ['edit.findPrevious', 'CmdOrCtrl+Shift+G'],
    ]) {
      const item = all.find(item => item.id === id);
      expect(item?.accelerator).toBe(accelerator);
      item.click();
      expect(sent.at(-1)).toBe(id);
    }
    expect(sent).toHaveLength(6);
  });

  it('keeps the observed Mac top-level and file menu order with unsupported items disabled', () => {
    const { buildMenuTemplate } = require('../electron/menu.cjs');
    const menu = buildMenuTemplate('darwin', () => {});
    const product = require('../product.json');
    expect(menu.map((item: any) => item.label)).toEqual([product.editor, '파일', '편집', '보기', '입력', '서식', '쪽', '보안', '도구', '표', '창', '도움말']);
    const file = menu.find((item: any) => item.label === '파일').submenu;
    expect(file.filter((item: any) => item.type !== 'separator').map((item: any) => item.label)).toEqual([
      '새 문서', '문서마당...', '불러오기...', '저장하기', '다른 이름으로 저장하기...',
      '블록 저장...', 'PDF로 저장하기...', '편집 용지...', '인쇄...', '문서 정보…',
      'CCL 넣기...', '최근 사용 문서', '문서 닫기',
    ]);
    expect(file.find((item: any) => item.label === '문서마당...').enabled).toBe(false);
    expect(menu.find((item: any) => item.label === '보안').enabled).toBe(false);
  });

  it('separates interactive printing from PDF export without duplicating accelerators', () => {
    const { buildMenuTemplate } = require('../electron/menu.cjs');
    const sent: string[] = [];
    const all = items(buildMenuTemplate('darwin', (id: string) => sent.push(id)));
    const print = all.find(item => item.label === '인쇄...');
    expect(print.id).toBe('file.print');
    expect(print.sublabel).toBeUndefined();
    expect(print.accelerator).toBe('CmdOrCtrl+P');
    print.click();
    all.find(item => item.label === 'PDF로 저장하기...').click();
    expect(sent).toEqual(['file.print', 'file.exportPdf']);
    const accelerators = all.map(item => item.accelerator).filter(Boolean);
    const duplicated = accelerators.filter((value, i) => accelerators.indexOf(value) !== i);
    expect(duplicated).toEqual(['F7']);
    expect(all.filter(item => item.accelerator === 'F7').map(item => item.id)).toEqual(['page.setup', 'page.setup']);
  });

  it('routes paragraph marks and page fitting through the common view commands', () => {
    const { buildMenuTemplate } = require('../electron/menu.cjs');
    const sent: string[] = [];
    const all = items(buildMenuTemplate('darwin', (id: string) => sent.push(id)));
    for (const id of ['view.paragraphMarks', 'view.fitWidth', 'view.fitPage']) {
      const item = all.find(item => item.id === id);
      expect(item).toBeDefined();
      item.click();
    }
    expect(sent).toEqual(['view.paragraphMarks', 'view.fitWidth', 'view.fitPage']);
  });

  it('enables the existing page-break menu position and dispatches one shared command with Control+Return and retains hidden Cmd+Return compatibility', () => {
    const { buildMenuTemplate } = require('../electron/menu.cjs');
    const sent: string[] = [];
    const menu = buildMenuTemplate('darwin', (id: string) => sent.push(id));
    const page = menu.find((item: any) => item.label === '쪽').submenu;
    const item = page.find((item: any) => item.label === '쪽 나누기');
    expect(item?.enabled).not.toBe(false);
    expect(item?.id).toBe('insert.pageBreak');
    expect(item?.accelerator).toBe('Control+Return');
    expect(page[page.indexOf(item) + 1].label).toBe('단 나누기');
    item.click();
    expect(sent).toEqual(['insert.pageBreak']);
    const compatibility = items(menu).filter(item => item.accelerator === 'CmdOrCtrl+Return');
    expect(compatibility).toHaveLength(1);
    expect(compatibility[0].visible).toBe(false);
    expect(compatibility[0].acceleratorWorksWhenHidden).toBe(true);
    compatibility[0].click();
    expect(sent).toEqual(['insert.pageBreak', 'insert.pageBreak']);
  });

  it('registers the official Mac size accelerators once without changing visible reference menu rows', () => {
    const { buildMenuTemplate } = require('../electron/menu.cjs');
    const sent: string[] = [];
    const menu = buildMenuTemplate('darwin', (id: string) => sent.push(id));
    for (const [id, accelerator] of [['format.fontSizeIncrease', 'CmdOrCtrl+Shift+E'], ['format.fontSizeDecrease', 'CmdOrCtrl+Shift+R']]) {
      const matching = items(menu).filter(item => item.accelerator === accelerator);
      expect(matching).toHaveLength(1);
      expect(matching[0].id).toBe(id);
      expect(matching[0].visible).toBe(false);
      expect(matching[0].acceleratorWorksWhenHidden).toBe(true);
      matching[0].click();
    }
    expect(sent).toEqual(['format.fontSizeIncrease', 'format.fontSizeDecrease']);
  });

});


describe('native license enforcement', () => {
  it('blocks open, save, PDF, print and clipboard IPC before any privileged side effect', async () => {
    const { event, handlers, license, electron, win } = desktopHarness();
    license.allows.mockReturnValue(false);
    for (const channel of ['hancraft:open', 'hancraft:save', 'hancraft:pdf', 'hancraft:print', 'hancraft:edit']) {
      await expect(Promise.resolve().then(() => handlers.get(channel)!(event, channel === 'hancraft:edit' ? 'paste' : [80], 'unit.hwpx'))).rejects.toThrow(/승인/);
    }
    expect(electron.dialog.showSaveDialog).not.toHaveBeenCalled();
    expect(win.webContents.executeJavaScript).not.toHaveBeenCalled();
    expect(win.webContents.print).not.toHaveBeenCalled();
  });
  it('filters native menu commands but retains save commands for a previously approved session', async () => {
    const { win, electron, license } = desktopHarness();
    license.allows.mockImplementation((id: string) => ['file.save', 'file.saveAs', 'file.saveAndClose', 'file.saveAndQuit'].includes(id));
    const menu = electron.Menu.setApplicationMenu.mock.calls[0][0] as any[];
    const all = (items: any[]): any[] => items.flatMap(item => [item, ...all(item.submenu ?? [])]);
    win.webContents.executeJavaScript.mockResolvedValue(false);
    for (const id of ['file.open', 'file.print', 'file.exportPdf', 'edit.paste', 'file.save', 'file.saveAs']) await all(menu).find(item => item.id === id).click();
    expect(win.webContents.send.mock.calls).toEqual([['hancraft:command', 'file.save'], ['hancraft:command', 'file.saveAs']]);
  });
});


describe('reference menu differences', () => {
  const items = (menu: any[]): any[] => menu.flatMap(item => [item, ...items(item.submenu ?? [])]);
  it('restores observed shortcuts on unsupported visible rows without enabling the actions', () => {
    const { buildMenuTemplate } = require('../electron/menu.cjs');
    const all = items(buildMenuTemplate('darwin', () => {}));
    for (const [label, accelerator] of [
      ['문서마당...', 'Control+Alt+N'], ['모양 복사...', 'Alt+C'], ['골라 붙이기...', 'Alt+CmdOrCtrl+V'],
      ['붙여넣고 스타일 적용', 'Shift+Alt+CmdOrCtrl+V'], ['지우기', 'CmdOrCtrl+E'], ['문자표...', 'CmdOrCtrl+F10'],
      ['스타일...', 'F6'], ['맞춤법...', 'F8'], ['단 나누기', 'Control+Shift+Return'],
      ['다단 설정 나누기', 'Control+Alt+Return'], ['구역 나누기', 'Alt+Shift+Return'],
      ['한 수준 증가', 'Control+-'], ['한 수준 감소', 'Control+Plus'], ['글머리표 적용/해제', 'Control+Shift+Backspace'],
    ]) {
      const item = all.find(item => item.label === label);
      expect(item?.accelerator, label).toBe(accelerator);
      expect(item?.enabled, label).toBe(false);
      expect(item?.click, label).toBeUndefined();
    }
    expect(all.filter(item => item.label === '편집 용지' || item.label === '편집 용지...').map(item => item.accelerator)).toEqual(['F7', 'F7']);
  });
  it('keeps help unaccelerated and uses independent suite information, preserving hidden F1 compatibility', () => {
    const { buildMenuTemplate } = require('../electron/menu.cjs');
    const product = require('../product.json'); const sent: string[] = [];
    const menu = buildMenuTemplate('darwin', (id: string) => sent.push(id));
    const help = menu.find((item: any) => item.label === '도움말').submenu;
    expect(help.filter((item: any) => item.visible !== false).map((item: any) => item.type === 'separator' ? '' : item.label)).toEqual(['도움말', '', `${product.editor} 정보`]);
    expect(help[0].accelerator).toBeUndefined(); help[0].click();
    const compatibility = items(menu).filter(item => item.accelerator === 'F1');
    expect(compatibility).toHaveLength(1); expect(compatibility[0].visible).toBe(false);
    expect(compatibility[0].acceleratorWorksWhenHidden).toBe(true); compatibility[0].click();
    expect(sent).toEqual(['help.shortcuts', 'help.shortcuts']);
    expect(help.some((item: any) => /한글과컴퓨터|한컴/.test(item.label ?? ''))).toBe(false);
  });
});


describe('app information IPC', () => {
  it('submits feedback only from the trusted main frame and exposes only a fixed preload operation', async () => {
    const { event, handlers, license } = desktopHarness();
    const value = { requestId: 'a'.repeat(32), message: '앱 내 피드백' };
    const operation = handlers.get('hancraft:sendFeedback')!;
    await expect(operation({ ...event, senderFrame: {} }, value)).rejects.toThrow(/문서 창/);
    expect(license.sendFeedback).not.toHaveBeenCalled();
    await expect(operation(event, value)).resolves.toEqual({ status: 'accepted', feedbackId: value.requestId });
    expect(license.sendFeedback).toHaveBeenCalledExactlyOnceWith(value);
    let bridge: any;
    const invoke = vi.fn();
    runInNewContext(readFileSync(require.resolve('../electron/preload.cjs'), 'utf8'), {
      require: () => ({ contextBridge: { exposeInMainWorld: (_name: string, exposed: any) => { bridge = exposed; } }, ipcRenderer: { invoke } }), process: { platform: 'darwin' },
    });
    bridge.sendFeedback(value);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('hancraft:sendFeedback', value);
    expect(bridge.token).toBeUndefined();
  });
  it('returns product info only for the trusted app frame', async () => {
    const { event, handlers } = desktopHarness();
    await expect(handlers.get('hancraft:productInfo')!({ ...event, senderFrame: {} })).rejects.toThrow(/문서 창/);
    await expect(handlers.get('hancraft:productInfo')!(event)).resolves.toEqual({ version: '0.6.1', copyright: 'jaefoto' });
  });
  it('exposes a product-info operation without arbitrary channel or key writing', async () => {
    let bridge: any;
    const invoke = vi.fn(async () => ({ version: '0.6.1', copyright: 'jaefoto' }));
    runInNewContext(readFileSync(require.resolve('../electron/preload.cjs'), 'utf8'), {
      require: () => ({ contextBridge: { exposeInMainWorld: (_name: string, value: any) => { bridge = value; } }, ipcRenderer: { invoke } }), process: { platform: 'darwin' },
    });
    expect(bridge.productInfo).toBeTypeOf('function');
    await bridge.productInfo();
    expect(invoke.mock.calls).toEqual([['hancraft:productInfo']]);
  });
});


describe('macOS document-open requests', () => {
  it('retries the retained Finder request after a periodic approval check becomes active', async () => {
    const { electron, win, handlers, event, license, onLicenseState } = desktopHarness();
    electron.app.isReady = () => true;
    license.allows.mockReturnValue(false);
    onLicenseState({ status: 'checking' });
    const open = electron.app.on.mock.calls.find(call => call[0] === 'open-file')![1];
    open({ preventDefault() {} }, path.resolve('samples/03-table.hwpx'));
    await expect(handlers.get('hancraft:takeOpenFile')!(event)).rejects.toThrow('승인');
    win.webContents.send.mockClear();
    onLicenseState({ status: 'revoked' });
    expect(win.webContents.send).not.toHaveBeenCalledWith('hancraft:openFileAvailable');
    license.allows.mockReturnValue(true);
    onLicenseState({ status: 'active' });
    expect(win.webContents.send).toHaveBeenCalledWith('hancraft:openFileAvailable');
    expect((await handlers.get('hancraft:takeOpenFile')!(event)).name).toBe('03-table.hwpx');
    win.webContents.send.mockClear();
    onLicenseState({ status: 'active' });
    expect(win.webContents.send).not.toHaveBeenCalledWith('hancraft:openFileAvailable');
  });
  it('retains the Finder request if a periodic approval check starts during file reading', async () => {
    const { electron, win, handlers, event, license, onLicenseState } = desktopHarness();
    electron.app.isReady = () => true;
    electron.app.on.mock.calls.find(call => call[0] === 'open-file')![1]({ preventDefault() {} }, path.resolve('samples/01-korean.hwpx'));
    license.allows.mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValue(false);
    await expect(handlers.get('hancraft:takeOpenFile')!(event)).rejects.toThrow('승인');
    license.allows.mockReturnValue(true);
    win.webContents.send.mockClear();
    onLicenseState({ status: 'active' });
    expect(win.webContents.send).toHaveBeenCalledWith('hancraft:openFileAvailable');
    expect((await handlers.get('hancraft:takeOpenFile')!(event)).name).toBe('01-korean.hwpx');
    expect(await handlers.get('hancraft:takeOpenFile')!(event)).toBeNull();
  });
  it('recreates a closing window when an authorized OS document is still queued', async () => {
    const { electron, win, handlers, event } = desktopHarness();
    electron.app.isReady = () => true;
    electron.app.on.mock.calls.find(call => call[0] === 'open-file')![1]({ preventDefault() {} }, path.resolve('samples/01-korean.hwpx'));
    win.on.mock.calls.find(call => call[0] === 'closed')![1]();
    expect(win.loadURL).toHaveBeenCalledTimes(2);
    expect((await handlers.get('hancraft:takeOpenFile')!(event)).name).toBe('01-korean.hwpx');
  });
  it.each(['quitting', 'unapproved'])('does not recreate a window for queued documents while %s', mode => {
    const { electron, win, license } = desktopHarness();
    electron.app.isReady = () => true;
    electron.app.on.mock.calls.find(call => call[0] === 'open-file')![1]({ preventDefault() {} }, path.resolve('samples/01-korean.hwpx'));
    if (mode === 'quitting') electron.app.on.mock.calls.find(call => call[0] === 'before-quit')![1]();
    else license.allows.mockReturnValue(false);
    win.on.mock.calls.find(call => call[0] === 'closed')![1]();
    expect(win.loadURL).toHaveBeenCalledOnce();
  });
  it('does not reopen a queued document after confirming discard during Quit', () => {
    const { electron, win } = desktopHarness();
    electron.app.isReady = () => true;
    electron.app.on.mock.calls.find(call => call[0] === 'open-file')![1]({ preventDefault() {} }, path.resolve('samples/01-korean.hwpx'));
    electron.app.on.mock.calls.find(call => call[0] === 'before-quit')![1]();
    electron.dialog.showMessageBoxSync.mockReturnValue(1);
    const beforeUnload = win.webContents.on.mock.calls.find(call => call[0] === 'will-prevent-unload')![1];
    const event = { preventDefault: vi.fn() };
    beforeUnload(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    win.on.mock.calls.find(call => call[0] === 'closed')![1]();
    expect(win.loadURL).toHaveBeenCalledOnce();
  });
  it('opens the retained request after checking finishes even if its window closed meanwhile', async () => {
    const { electron, win, license, onLicenseState, handlers, event } = desktopHarness();
    electron.app.isReady = () => true;
    license.allows.mockReturnValue(false);
    electron.app.on.mock.calls.find(call => call[0] === 'open-file')![1]({ preventDefault() {} }, path.resolve('samples/01-korean.hwpx'));
    win.on.mock.calls.find(call => call[0] === 'closed')![1]();
    expect(win.loadURL).toHaveBeenCalledOnce();
    license.allows.mockReturnValue(true);
    onLicenseState({ status: 'active' });
    expect(win.loadURL).toHaveBeenCalledTimes(2);
    expect((await handlers.get('hancraft:takeOpenFile')!(event)).name).toBe('01-korean.hwpx');
  });
  it('queues an open-file delivered during ready before license initialization without creating a duplicate window', async () => {
    const { electron, win, ready, handlers, event } = desktopHarness(true, '', '새 문서.hwpx', true);
    electron.app.isReady = () => true;
    const listener = electron.app.on.mock.calls.find(call => call[0] === 'open-file')![1];
    listener({ preventDefault() {} }, path.resolve('samples/01-korean.hwpx'));
    expect(win.loadURL).not.toHaveBeenCalled();
    ready();
    expect(win.loadURL).toHaveBeenCalledOnce();
    expect((await handlers.get('hancraft:takeOpenFile')!(event)).name).toBe('01-korean.hwpx');
  });
  it('registers the file-open listener before readiness and keeps a cold-start file until the editor requests it', async () => {
    const { electron, handlers, event } = desktopHarness();
    const listener = electron.app.on.mock.calls.find(call => call[0] === 'open-file')?.[1];
    expect(listener).toBeTypeOf('function');
    const osEvent = { preventDefault: vi.fn() };
    listener!(osEvent, path.resolve('samples/01-korean.hwpx'));
    expect(osEvent.preventDefault).toHaveBeenCalledOnce();
    const file = await handlers.get('hancraft:takeOpenFile')!(event);
    expect(file.name).toBe('01-korean.hwpx');
    expect(Buffer.from(file.bytes)).toEqual(readFileSync('samples/01-korean.hwpx'));
    expect(await handlers.get('hancraft:takeOpenFile')!(event)).toBeNull();
    expect(electron.dialog.showOpenDialog).not.toHaveBeenCalled();
  });

  it('does not consume the pending OS document before activation succeeds', async () => {
    const { electron, handlers, event, license } = desktopHarness();
    const listener = electron.app.on.mock.calls.find(call => call[0] === 'open-file')?.[1];
    expect(listener).toBeTypeOf('function');
    listener!({ preventDefault() {} }, path.resolve('samples/03-table.hwpx'));
    license.allows.mockReturnValue(false);
    await expect(handlers.get('hancraft:takeOpenFile')!(event)).rejects.toThrow('승인');
    license.allows.mockReturnValue(true);
    expect((await handlers.get('hancraft:takeOpenFile')!(event)).name).toBe('03-table.hwpx');
  });
});


describe('licensed studio clipboard routing', () => {
  it('reports a lost focus instead of silently claiming paste succeeded', async () => {
    const { win, event, handlers } = desktopHarness();
    const frame = { url: 'https://studio.jaegeul.local/', executeJavaScript: async () => ({ ok: true, nativePaste: true }) };
    Object.assign(win.webContents.mainFrame, { frames: [frame] });
    Object.assign(win.webContents, { focusedFrame: win.webContents.mainFrame });
    expect(await handlers.get('hancraft:studioEdit')!(event, 'paste')).toMatchObject({ ok: false });
    expect(win.webContents.paste).not.toHaveBeenCalled();
  });
  it.each([false, true])('uses native paste only when the studio did not dispatch a paste event (%s)', async dispatched => {
    const { win, event, handlers } = desktopHarness();
    let onPaste: (() => void) | undefined;
    const execute = vi.fn(async () => { if (dispatched) onPaste?.(); return { ok: true }; });
    const frame = { url: 'https://studio.jaegeul.local/', executeJavaScript: async (code: string) => runInNewContext(code, {
      window: { focus() {}, rhwpStudio: { automation: { execute } } },
      document: { activeElement: null, addEventListener: (_name: string, listener: () => void) => { onPaste = listener; }, removeEventListener() {} },
      HTMLInputElement: class {}, HTMLTextAreaElement: class {},
    }) };
    Object.assign(win.webContents.mainFrame, { frames: [frame] });
    Object.assign(win.webContents, { focusedFrame: frame });
    expect(await handlers.get('hancraft:studioEdit')!(event, 'paste')).toMatchObject({ ok: true });
    expect(win.webContents.paste).toHaveBeenCalledTimes(dispatched ? 0 : 1);
  });
  it.each(['copy', 'cut', 'paste', 'selectAll', 'undo', 'redo'] as const)('runs %s in the trusted studio with native user activation', async action => {
    const { win, event, handlers } = desktopHarness();
    class Input {}
    class Textarea { getAttribute() { return '문서 편집 입력'; } }
    const execute = vi.fn(async (_command: string) => ({ ok: true }));
    const execCommand = vi.fn();
    const frame = { url: 'https://studio.jaegeul.local/?chrome=embed&hostFonts=1', executeJavaScript: vi.fn(async (code: string, _gesture: boolean) => runInNewContext(code, {
      window: { focus() {}, rhwpStudio: { automation: { execute } } },
      document: { activeElement: new Textarea(), execCommand, addEventListener() {}, removeEventListener() {} }, HTMLInputElement: Input, HTMLTextAreaElement: Textarea,
    })) };
    Object.assign(win.webContents.mainFrame, { frames: [frame] });
    Object.assign(win.webContents, { focusedFrame: frame });
    const edit = handlers.get('hancraft:studioEdit');
    expect(edit).toBeTypeOf('function');
    await expect(edit!(event, action)).resolves.toEqual({ ok: true });
    // 붙이기는 네이티브 명령 직전에 조합과 문서를 한 번 더 확인합니다.
    expect(frame.executeJavaScript).toHaveBeenCalledTimes(action === 'paste' ? 2 : 1);
    expect(frame.executeJavaScript.mock.calls[0][1]).toBe(true);
    expect(execute).toHaveBeenCalledExactlyOnceWith(action === 'selectAll' ? 'edit:select-all' : `edit:${action}`);
    expect(execCommand).not.toHaveBeenCalled();
    expect(win.webContents[action]).toHaveBeenCalledTimes(action === 'paste' ? 1 : 0);
  });
  it.each(['undo', 'redo'])('protects an active studio composition from native %s', async action => {
    const { win, event, handlers } = desktopHarness();
    let composing = true;
    const execute = vi.fn(async () => ({ ok: true }));
    class Textarea { getAttribute() { return '문서 편집 입력'; } }
    const frame = { url: 'https://studio.jaegeul.local/', executeJavaScript: async (code: string) => runInNewContext(code, {
      window: { focus() {}, rhwpStudio: { automation: { execute, getContext: () => ({ composing }) } } },
      document: { activeElement: new Textarea() }, HTMLInputElement: class {}, HTMLTextAreaElement: Textarea,
    }) };
    Object.assign(win.webContents.mainFrame, { frames: [frame] });
    const edit = handlers.get('hancraft:studioEdit')!;
    await edit(event, action);
    expect(execute).not.toHaveBeenCalled();
    composing = false;
    await edit(event, action);
    expect(execute).toHaveBeenCalledExactlyOnceWith('edit:' + action);
  });
  it('edits the focused studio dialog field without copying the document selection', async () => {
    const { win, event, handlers } = desktopHarness();
    const select = vi.fn();
    class Input { getAttribute() { return '찾을 내용'; } select = select; }
    const execute = vi.fn();
    const execCommand = vi.fn(() => true);
    const frame = { url: 'https://studio.jaegeul.local/', executeJavaScript: async (code: string) => runInNewContext(code, {
      window: { focus() {}, rhwpStudio: { automation: { execute } } },
      document: { activeElement: new Input(), execCommand }, HTMLInputElement: Input, HTMLTextAreaElement: class {},
    }) };
    Object.assign(win.webContents.mainFrame, { frames: [frame] });
    expect(await handlers.get('hancraft:studioEdit')!(event, 'paste')).toMatchObject({ ok: true });
    expect(execCommand).toHaveBeenCalledExactlyOnceWith('paste');
    expect(await handlers.get('hancraft:studioEdit')!(event, 'selectAll')).toMatchObject({ ok: true });
    expect(select).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
    execCommand.mockReturnValue(false);
    Object.assign(win.webContents, { focusedFrame: frame });
    expect(await handlers.get('hancraft:studioEdit')!(event, 'paste')).toMatchObject({ ok: true });
    expect(win.webContents.paste).toHaveBeenCalledOnce();
  });
  it('rejects unlicensed callers, untrusted frames and arbitrary methods before studio execution', async () => {
    const { win, event, handlers, license } = desktopHarness();
    const frame = { url: 'https://studio.jaegeul.local/', executeJavaScript: vi.fn() };
    Object.assign(win.webContents.mainFrame, { frames: [frame] });
    const edit = handlers.get('hancraft:studioEdit');
    expect(edit).toBeTypeOf('function');
    await expect(edit!({ ...event, senderFrame: {} }, 'copy')).rejects.toThrow(/문서 창/);
    await expect(edit!(event, 'openDevTools')).rejects.toThrow(/허용되지/);
    license.allows.mockReturnValue(false);
    await expect(edit!(event, 'paste')).rejects.toThrow(/승인/);
    expect(frame.executeJavaScript).not.toHaveBeenCalled();
    license.allows.mockReturnValue(true);
    frame.url = 'https://evil.test/';
    await expect(edit!(event, 'paste')).rejects.toThrow(/문서 화면/);
    expect(frame.executeJavaScript).not.toHaveBeenCalled();
  });
});

it('dispatches the enabled page-number item to the renderer', () => {
 const { buildMenuTemplate } = require('../electron/menu.cjs');
 const sent:string[]=[];
 const page = buildMenuTemplate('darwin',(id:string)=>sent.push(id)).find((item:any)=>item.label==='쪽');
 const numbering=page.submenu.find((item:any)=>item.label==='쪽 번호 매기기...');
 expect(numbering.enabled).not.toBe(false);
 numbering.click();
 expect(sent).toEqual(['page.number']);
});

it('rejects a Finder file emptied after stat without authorizing an overwrite', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jaegeul-empty-read-'));
  const file = path.join(directory, '읽는 중.hwpx');
  const fs = require('node:fs/promises');
  const read = fs.readFile.bind(fs);
  const spy = vi.spyOn(fs, 'readFile').mockImplementationOnce(async (target: unknown) => {
    expect(target).toBe(file);
    writeFileSync(file, '');
    return read(target);
  });
  try {
    writeFileSync(file, 'pending');
    const { electron, handlers, event } = desktopHarness();
    const enqueue = electron.app.on.mock.calls.find(call => call[0] === 'open-file')![1];
    enqueue({ preventDefault() {} }, file);
    const result = await handlers.get('hancraft:takeOpenFile')!(event);
    expect(spy).toHaveBeenCalledWith(file);
    expect.soft(result.error).toMatch(/0바이트/);
    await expect(handlers.get('hancraft:save')!(event, [1], '읽는 중.hwpx', { mode: 'save', path: file })).rejects.toThrow(/경로/);
    expect(readFileSync(file)).toHaveLength(0);
  } finally {
    spy.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});
