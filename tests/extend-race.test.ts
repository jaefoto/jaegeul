// @vitest-environment node
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

function editor(file: string) {
  const { handlers, event, electron } = desktopHarness();
  electron.dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [file] });
  return {
    open: () => handlers.get('hancraft:open')!(event),
    save: (revision: string, bytes: Buffer) => handlers.get('hancraft:save')!(event,
      [...bytes], path.basename(file), { mode: 'save', path: file, revision }),
  };
}

it.each(['same path', 'symbolic link'])('accepts only one concurrent overwrite of the same revision (%s)', async access => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'jaegeul-race-')));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const file = path.join(dir, '공동 문서.hwpx');
    const alias = access === 'same path' ? file : path.join(dir, '바로가기.hwpx');
    await fs.copyFile('samples/04-multiple-paragraphs.hwpx', file);
    if (alias !== file) await fs.symlink(path.basename(file), alias);
    const entries = (await fs.readdir(dir)).sort();
    const edits = await Promise.all(['05-opaque-preservation', '08-two-sections'].map(
      name => fs.readFile('samples/' + name + '.hwpx')));
    const windows = [editor(file), editor(alias)];
    const opened = await Promise.all(windows.map(win => win.open()));
    expect(opened[0].revision).toMatch(/^[a-f0-9]{64}$/);
    expect(opened[1].revision).toBe(opened[0].revision);

    // Hold the first publication after validation until the competing write
    // finishes. A serialized writer needs a bounded release to make progress.
    const rename = fs.rename.bind(fs);
    let release!: () => void;
    const paused = new Promise<void>(resolve => { release = resolve; });
    let first = true;
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (to === file && first) {
        first = false;
        timer = setTimeout(release, 1000);
        await paused;
      }
      await rename(from, to);
    });
    const results = await Promise.allSettled(windows.map((win, i) =>
      win.save(opened[i].revision, edits[i]).finally(release)));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const winner = results.findIndex(result => result.status === 'fulfilled');
    const loser = 1 - winner;
    expect(results[loser]).toMatchObject({ status: 'rejected', reason: {
      message: expect.stringMatching(/변경|바뀌|충돌|다른 이름|저장 중/),
    } });
    expect((await fs.readFile(file)).equals(edits[winner])).toBe(true);
    if (alias !== file) expect(await fs.readlink(alias)).toBe(path.basename(file));
    expect((await fs.readdir(dir)).sort()).toEqual(entries);

    // A fresh read in the losing window must allow a normal retry.
    const current = await windows[loser].open();
    expect(current.revision).not.toBe(opened[loser].revision);
    await windows[loser].save(current.revision, edits[loser]);
    expect((await fs.readFile(file)).equals(edits[loser])).toBe(true);
    expect((await fs.readdir(dir)).sort()).toEqual(entries);
  } finally {
    clearTimeout(timer);
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
