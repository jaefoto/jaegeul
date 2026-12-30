// @vitest-environment node
import { createHash } from 'node:crypto';
import { promises as fs, readFileSync, type Stats } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

// Simulate a provider's initial snapshot, not a real iCloud volume. A zero
// block count alone does not establish that a document is cloud-backed.
const stamp = new Date('2024-06-01T00:00:00Z');
const current = readFileSync('samples/03-table.hwpx');
const revision = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

it.each(['dialog', 'finder'])('rereads a materialized file before consuming the %s request', async route => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'jaegeul-cloud-open-'));
  try {
    const file = path.join(dir, '처음 열기.hwpx');
    await fs.writeFile(file, current);
    const io: { stat(p: string): Promise<Stats>; readFile(p: string): Promise<Buffer> } = fs;
    const initial = await io.stat(file);
    initial.blocks = 0;
    vi.spyOn(io, 'stat').mockResolvedValueOnce(initial);
    const read = vi.spyOn(io, 'readFile').mockImplementationOnce(async p => {
      const stale = Buffer.from(current);
      stale[100] ^= 1;
      await fs.utimes(p, stamp, stamp);
      return stale;
    });
    const { electron, handlers, event } = desktopHarness();
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
    const take = handlers.get('hancraft:takeOpenFile')!;
    const second = path.resolve('samples/01-korean.hwpx');
    if (route === 'finder') {
      const enqueue = electron.app.on.mock.calls.find(([name]) => name === 'open-file')![1];
      for (const p of [file, second]) enqueue({ preventDefault() {} }, p);
    }
    const item = await (route === 'finder' ? take(event) : handlers.get('hancraft:open')!(event));
    expect(item).toMatchObject({ path: file, revision: revision(current) });
    expect(Buffer.from(item.bytes).equals(current)).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
    if (route === 'finder') {
      await expect(take(event)).resolves.toMatchObject({ path: second });
      await expect(take(event)).resolves.toBeNull();
    }
  } finally {
    vi.restoreAllMocks();
    await fs.rm(dir, { force: true, recursive: true });
  }
});

it.each(['materialized', 'offline', 'offline-replaced', 'ordinary-timeout'])(
  'checks the chosen PDF destination before replacing it (%s)', async scenario => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'jaegeul-cloud-pdf-'));
    try {
      const file = path.join(dir, '출력.pdf');
      const pdf = readFileSync('tests/fixtures/office/editable-korean.pdf');
      const output = Buffer.concat([pdf, Buffer.from('\n%new')]);
      const original = Buffer.concat([pdf, Buffer.from('\n%old')]);
      await fs.writeFile(file, original);
      await fs.utimes(file, stamp, stamp);
      const io: { lstat(p: string): Promise<Stats>; open(p: string, flags: number): Promise<fs.FileHandle> } = fs;
      const lstat = io.lstat.bind(io), open = io.open.bind(io);
      let downloaded = false;
      vi.spyOn(io, 'lstat').mockImplementation(async p => {
        const stat = await lstat(p);
        if (p === file && !downloaded && scenario !== 'ordinary-timeout') stat.blocks = 0;
        return stat;
      });
      // Simulate the provider's response to the pre-render content check.
      vi.spyOn(io, 'open').mockImplementationOnce(async (p, flags) => {
        if (scenario !== 'materialized') throw Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' });
        downloaded = true;
        await fs.utimes(file, new Date(), new Date());
        return open(p, flags);
      });
      const { handlers, event, electron, win } = desktopHarness();
      electron.dialog.showSaveDialog.mockResolvedValueOnce({ filePath: file });
      win.webContents.printToPDF.mockImplementationOnce(async () => {
        if (scenario === 'offline-replaced') {
          const other = path.join(dir, 'incoming.pdf');
          await fs.writeFile(other, Buffer.concat([pdf, Buffer.from('\n%ext')]));
          await fs.utimes(other, stamp, stamp);
          await fs.rename(other, file);
        }
        return output;
      });
      const saving = handlers.get('hancraft:pdf')!(event);
      if (scenario === 'offline-replaced') {
        await expect(saving).rejects.toThrow(/변경|다른 이름|바뀌/);
        expect(readFileSync(file).subarray(-4).toString()).toBe('%ext');
      } else if (scenario === 'ordinary-timeout') {
        await expect(saving).rejects.toThrow();
        expect(readFileSync(file).equals(original)).toBe(true);
      } else {
        await expect(saving).resolves.toBe(file);
        expect(readFileSync(file).equals(output)).toBe(true);
      }
    } finally {
      vi.restoreAllMocks();
      await fs.rm(dir, { force: true, recursive: true });
    }
  },
);
