import { mkdtempSync, promises as fs, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { expect, it, vi } from 'vitest';
import { createDocument, saveHwpx } from '../src/core/hwpx';
import { desktopHarness } from './fixtures/desktopHarness';

function hwpx(text: string) {
  const bytes = saveHwpx(createDocument(), {
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  });
  // Keep package lengths identical for equal-length text, even with different compression ratios.
  return Buffer.from(zipSync(unzipSync(bytes), { level: 0 }));
}

it.each(['after open', 'after cancelled reopen', 'after save', 'while writing the temporary file'])(
  'protects an external edit %s and accepts a save based on the newly opened version',
  async when => {
    const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-external-'));
    const name = '협업.hwpx';
    const file = path.join(dir, name);
    const original = hwpx('원본');
    const external = hwpx('외부');
    const local = hwpx('편집');
    const timestamp = new Date('2026-01-01T00:00:00Z');
    try {
      const { handlers, event, electron } = desktopHarness();
      electron.dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [file] });
      const open = () => handlers.get('hancraft:open')!(event);
      const save = (base: { path: string; revision?: string }, bytes: Buffer) =>
        handlers.get('hancraft:save')!(event, Array.from(bytes), name, {
          mode: 'save', path: base.path, revision: base.revision,
        });
      writeFileSync(file, original);
      utimesSync(file, timestamp, timestamp);
      let shown = await open();
      if (when === 'after save') shown = await save(shown, hwpx('저장'));
      const before = statSync(file);
      const change = () => {
        writeFileSync(file, external);
        utimesSync(file, before.atime, before.mtime);
      };
      expect(external.length).toBe(before.size);
      if (when === 'while writing the temporary file') {
        const write = fs.writeFile.bind(fs);
        vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (target, data, options) => {
          await write(target, data, options);
          change();
        });
      } else {
        change();
        if (when === 'after cancelled reopen') {
          // The renderer asks for confirmation only after reading. Keep the first document on cancel.
          expect((await open()).bytes).toEqual(Array.from(external));
        }
      }
      await expect.soft(save(shown, local)).rejects.toThrow(/변경|바뀌|다른 이름/);
      expect(readFileSync(file).equals(external)).toBe(true);
      expect(readdirSync(dir)).toHaveLength(1);
      const fresh = await open();
      const written = await save(fresh, local);
      expect(readFileSync(file).equals(local)).toBe(true);
      await save(written, original);
      expect(readFileSync(file).equals(original)).toBe(true);
    } finally {
      vi.restoreAllMocks();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
