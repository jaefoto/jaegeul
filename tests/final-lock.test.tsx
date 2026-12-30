import { execFileSync } from 'node:child_process';
import { constants, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { openHwpx } from '../src/core/hwpx';
import { desktopHarness } from './fixtures/desktopHarness';

// sys/fcntl.h: Darwin's shared flock acquired atomically with open(2).
const shared = constants.O_RDONLY | constants.O_NONBLOCK | 0x10;
const original = await fs.readFile('samples/01-korean.hwpx');
const edited = await fs.readFile('samples/03-table.hwpx');
const name = '공유.hwpx';
const denied = (code: string) => Object.assign(new Error(code), { code });

describe.skipIf(process.platform !== 'darwin')('document locks', () => {
  let dir: string, file: string;
  let desktop: ReturnType<typeof desktopHarness>;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(tmpdir(), 'jaegeul-lock-retry-'));
    file = path.join(dir, name);
    await fs.writeFile(file, original);
    desktop = desktopHarness();
    desktop.electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
  });
  afterEach(async () => {
    cleanup();
    delete window.hancraft;
    vi.restoreAllMocks();
    await fs.rm(dir, { force: true, recursive: true });
  });

  async function prepare() {
    const { handlers, event } = desktop;
    const { revision } = await handlers.get('hancraft:open')!(event);
    return () => handlers.get('hancraft:save')!(event, [...edited], name, { mode: 'save', path: file, revision });
  }

  it('finishes a single Save after a short shared read lock', async () => {
    const save = await prepare();
    const reader = await fs.open(file, shared);
    const open = fs.open.bind(fs);
    let blocked = false;
    // Release the real shared lock after the first exclusive attempt, without
    // assuming how long the staging copy takes on this machine.
    vi.spyOn(fs, 'open').mockImplementationOnce(async (...args) => {
      try { return await open(...args); }
      catch (error) { blocked = true; throw error; }
      finally { await reader.close(); }
    });
    try {
      await save();
      expect(blocked).toBe(true);
      expect((await fs.readFile(file)).equals(edited)).toBe(true);
    } finally { await reader.close(); }
  });

  it('retains the original path and version for Cmd+S after a longer shared lock', async () => {
    const { handlers, event, electron } = desktop;
    let command!: (id: string) => void;
    const saveFile = vi.fn<NonNullable<Window['hancraft']>['saveFile']>(async (...args) => {
      try { return await handlers.get('hancraft:save')!(event, ...args); }
      catch (error) { throw new Error(String(error)); }
    });
    electron.dialog.showSaveDialog.mockResolvedValue({ canceled: true });
    window.hancraft = {
      platform: 'darwin', openFile: () => handlers.get('hancraft:open')!(event), saveFile,
      exportPdf: async () => null, editAction: async () => {},
      onCommand(callback) { command = callback; return () => {}; },
    };
    render(<App />);
    const root = await screen.findByRole('textbox', { name: '문서 편집 영역' }) as HTMLElement & { editor: Editor };
    const run = async (id: string) => { await act(async () => { await command(id); }); };
    await run('file.open');
    const view = root.editor.view;
    act(() => { view.dispatch(view.state.tr.insertText('잠금 후 재시도', 1)); });
    const reader = await fs.open(file, shared);
    try {
      await run('file.save');
      expect((await fs.readFile(file)).equals(original)).toBe(true);
      expect(await fs.readdir(dir)).toEqual([name]);
      expect.soft(screen.getByRole('alert').textContent).toMatch(/잠금|사용 중|저장 중|잠겨/);
    } finally { await reader.close(); }
    await run('file.save');
    expect(saveFile.mock.calls[0][2]).toMatchObject({ path: file, revision: expect.any(String) });
    expect(saveFile.mock.calls[1][2]).toEqual(saveFile.mock.calls[0][2]);
    expect(electron.dialog.showSaveDialog).not.toHaveBeenCalled();
    expect(JSON.stringify(openHwpx(new Uint8Array(await fs.readFile(file))).content)).toContain('잠금 후 재시도');
  });

  it.each(['ENOLCK', 'EPERM'])('still validates the original if exclusive open alone returns %s', async code => {
    const save = await prepare();
    const lock = vi.spyOn(fs, 'open').mockRejectedValueOnce(denied(code));
    await fs.writeFile(file, edited);
    await expect(save()).rejects.toThrow(/변경|이동/);
    expect((await fs.readFile(file)).equals(edited)).toBe(true);
    await fs.writeFile(file, original);
    lock.mockRejectedValueOnce(denied(code));
    await save();
    expect((await fs.readFile(file)).equals(edited)).toBe(true);
  });

  it.each(['ENOENT', 'ELOOP'])('reports a path conflict while acquiring the lock (%s)', async code => {
    const save = await prepare();
    vi.spyOn(fs, 'open').mockRejectedValueOnce(denied(code));
    await expect(save()).rejects.toThrow(/변경|이동|연결/);
    expect((await fs.readFile(file)).equals(original)).toBe(true);
  });

  it('explains a Finder-locked file and allows retry after unlocking', async () => {
    const save = await prepare();
    execFileSync('/usr/bin/chflags', ['uchg', file]);
    try {
      await expect(save()).rejects.toThrow(/잠금|권한|잠겨/);
      expect((await fs.readFile(file)).equals(original)).toBe(true);
      expect(await fs.readdir(dir)).toEqual([name]);
    } finally {
      for (const entry of await fs.readdir(dir)) execFileSync('/usr/bin/chflags', ['nouchg', path.join(dir, entry)]);
    }
    await save();
    expect((await fs.readFile(file)).equals(edited)).toBe(true);
  });

  it.each(['EBUSY', 'EACCES', 'EPERM'])('explains a denied share rename and allows retry (%s)', async code => {
    const save = await prepare();
    const rename = vi.spyOn(fs, 'rename').mockRejectedValue(denied(code));
    await expect(save()).rejects.toThrow(/잠금|권한|사용 중|잠겨/);
    expect((await fs.readFile(file)).equals(original)).toBe(true);
    expect(await fs.readdir(dir)).toEqual([name]);
    rename.mockRestore();
    await save();
    expect((await fs.readFile(file)).equals(edited)).toBe(true);
  });
});
