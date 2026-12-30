// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdtempSync, promises as fs, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

function session() {
  const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-frame-'));
  const { handlers, event, win, electron, ready } = desktopHarness(true, '', '새 문서.hwpx', true);
  electron.app.getPath.mockReturnValue(dir);
  ready();
  const invoke = (command: string, ...args: unknown[]) => handlers.get('hancraft:' + command)!(event, ...args);
  // Reload reuses the same window, webContents and frame in the harness.
  const crash = () => win.webContents.on.mock.calls.find(call => call[0] === 'render-process-gone')![1]({}, { reason: 'crashed' });
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  return { dir, invoke, win, electron, crash, cleanup };
}

it('keeps the original when the renderer crashes immediately after staging an ordinary save', async () => {
  const { dir, invoke, electron, crash, cleanup } = session();
  try {
    const name = '기존.hwpx';
    const file = path.join(dir, name);
    const original = readFileSync('samples/01-korean.hwpx');
    writeFileSync(file, original);
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] });
    const { revision } = await invoke('open');
    const write = fs.writeFile.bind(fs);
    vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (target, data, options) => {
      await write(target, data, options);
      crash();
    });
    const saving = invoke('save', [...readFileSync('samples/03-table.hwpx')], name, { mode: 'save', path: file, revision });
    await expect.soft(saving).rejects.toThrow(/창|화면/);
    expect(readFileSync(file).equals(original)).toBe(true);
    expect(readdirSync(dir).filter(item => item.startsWith('.hancraft-'))).toEqual([]);
  } finally {
    vi.restoreAllMocks();
    cleanup();
  }
});

it('does not print the reloaded page if the renderer crashes while waiting for fonts', async () => {
  const { invoke, win, crash, cleanup } = session();
  try {
    win.webContents.executeJavaScript.mockImplementationOnce(async () => {
      crash();
      return true;
    });
    await expect.soft(invoke('print')).rejects.toThrow(/창|화면/);
    expect(win.webContents.print).not.toHaveBeenCalled();
  } finally { cleanup(); }
});

it.each(['recoveryList', 'recoveryRead'])('rejects stale %s responses while keeping the draft readable', async command => {
  const { invoke, crash, cleanup } = session();
  try {
    const id = randomUUID();
    const bytes = readFileSync('samples/01-korean.hwpx');
    await invoke('recoveryUse', id);
    await invoke('recoveryWrite', id, '복구.hwpx', bytes);
    const pending = command === 'recoveryList' ? invoke(command) : invoke(command, id);
    crash();
    await expect.soft(pending).rejects.toThrow(/창|화면/);
    expect(Buffer.from(await invoke('recoveryRead', id)).equals(bytes)).toBe(true);
  } finally { cleanup(); }
});
