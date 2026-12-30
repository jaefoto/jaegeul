// @vitest-environment node
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

it.each(['hwpx', 'pdf'])('only one first save can publish a new .%s at the same location', async ext => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'jaegeul-first-')));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const file = path.join(dir, 'first.' + ext);
    const pdf = await fs.readFile('tests/fixtures/office/editable-korean.pdf');
    const outputs = ext === 'pdf' ? [pdf, Buffer.concat([pdf, Buffer.from('\n% second\n')])]
      : await Promise.all(['03-table', '08-two-sections'].map(name => fs.readFile('samples/' + name + '.hwpx')));
    const windows = [desktopHarness(), desktopHarness()];
    function save(i: number, target: string): Promise<unknown> {
      const { handlers, electron, event, win } = windows[i];
      electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target });
      if (ext === 'pdf') {
        win.webContents.printToPDF.mockResolvedValueOnce(outputs[i]);
        return handlers.get('hancraft:pdf')!(event);
      }
      return handlers.get('hancraft:save')!(event, [...outputs[i]], path.basename(target), { mode: 'save' });
    }

    // Both dialogs choose a missing file. Hold the first publication until
    // the other writer finishes, with a bounded wait for serialized writers.
    let release!: () => void;
    const paused = new Promise<void>(resolve => { release = resolve; });
    let first = true;
    for (const operation of ['rename', 'link'] as const) {
      const publish = fs[operation].bind(fs);
      vi.spyOn(fs, operation).mockImplementation(async (from, to) => {
        if (to === file && first) {
          first = false;
          timer = setTimeout(release, 1000);
          await paused;
        }
        await publish(from, to);
      });
    }
    const results = await Promise.allSettled(windows.map((_, i) => save(i, file).finally(release)));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const winner = results.findIndex(r => r.status === 'fulfilled');
    const loser = 1 - winner;
    expect(results[loser]).toMatchObject({ status: 'rejected', reason: {
      message: expect.stringMatching(/변경|바뀌|충돌|다른 이름|저장 중|이미/),
    } });
    expect((await fs.readFile(file)).equals(outputs[winner])).toBe(true);

    const retry = path.join(dir, 'retry.' + ext);
    await save(loser, retry);
    expect((await fs.readFile(retry)).equals(outputs[loser])).toBe(true);
    expect((await fs.readFile(file)).equals(outputs[winner])).toBe(true);
    expect((await fs.readdir(dir)).sort()).toEqual([path.basename(file), path.basename(retry)]);
  } finally {
    clearTimeout(timer);
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it.each(['concurrent create', 'no links', 'concurrent create without links'])(
  'preserves the first file when publishing on a shared volume (%s)', async scenario => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'jaegeul-first-volume-'));
    try {
      const file = path.join(dir, '작업.hwpx');
      const bytes = await fs.readFile('samples/07-merged-table.hwpx');
      const external = await fs.readFile('samples/03-table.hwpx');
      const { handlers, electron, event } = desktopHarness();
      electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: file });
      const publish = fs.link.bind(fs);
      const link = vi.spyOn(fs, 'link').mockImplementationOnce(async (from, to) => {
        if (scenario !== 'no links') await fs.writeFile(file, external, { flag: 'wx' });
        if (scenario !== 'concurrent create') throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' });
        return publish(from, to);
      });
      const saved = handlers.get('hancraft:save')!(event, [...bytes], '작업.hwpx', { mode: 'save' });
      if (scenario === 'no links') await expect(saved).resolves.toMatchObject({ path: file });
      else await expect(saved).rejects.toThrow(/다른 이름|이미/);
      expect(link).toHaveBeenCalledOnce();
      expect((await fs.readFile(file)).equals(scenario === 'no links' ? bytes : external)).toBe(true);
      expect(await fs.readdir(dir)).toEqual(['작업.hwpx']);
    } finally {
      vi.restoreAllMocks();
      await fs.rm(dir, { recursive: true, force: true });
    }
  },
);
