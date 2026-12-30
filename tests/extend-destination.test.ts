// @vitest-environment node
import { mkdtempSync, promises as fs, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

function hwpx(word: string) {
  const files = unzipSync(readFileSync('samples/01-korean.hwpx'));
  const section = 'Contents/section0.xml';
  files[section] = strToU8(strFromU8(files[section]).replace('<hp:t>', '<hp:t>' + word));
  // Stored entries make equal-length edits independent of compression.
  return Buffer.from(zipSync(files, { level: 0 }));
}

const pdf = readFileSync('tests/fixtures/office/editable-korean.pdf');
const resized = Buffer.from(pdf.toString('latin1').replace('/MediaBox [ 0 0 595', '/MediaBox [ 0 0 500'), 'latin1');

describe.each([
  ['save', 'stage'], ['saveAs', 'stage'], ['pdf', 'stage'], ['pdf', 'render'],
  ['save', 'alias'], ['saveAs', 'alias'], ['pdf', 'alias'],
] as const)('%s during %s after choosing an existing destination', (mode, phase) => {
  it.each([true, false])('checks content even when size and mtime match (changed=%s)', async changed => {
    const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-same-stamp-'));
    try {
      const name = mode === 'pdf' ? '출력.pdf' : '사본.hwpx';
      const file = path.join(dir, name);
      const initial = mode === 'pdf' ? pdf : hwpx('기존');
      const external = mode === 'pdf' ? resized : hwpx('외부');
      const output = mode === 'pdf' ? Buffer.concat([pdf, Buffer.from('\n% exported\n')]) : hwpx('편집');
      expect(external.equals(initial)).toBe(false);
      expect(external.length).toBe(initial.length);
      const timestamp = new Date('2026-01-01T00:00:00Z');
      writeFileSync(file, initial);
      utimesSync(file, timestamp, timestamp);
      const before = statSync(file, { bigint: true });
      const sync = vi.fn(() => {
        writeFileSync(file, changed ? external : initial);
        utimesSync(file, timestamp, timestamp);
        const after = statSync(file, { bigint: true });
        expect([after.ino, after.size, after.mtimeNs]).toEqual([before.ino, before.size, before.mtimeNs]);
      });
      const choice = phase === 'alias' ? path.join(dir, '별칭' + path.extname(file)) : file;
      let options: Record<string, unknown> = { mode };
      let validating = false;
      if (phase === 'alias') {
        symlinkSync(file, choice);
        const resolve = fs.realpath.bind(fs);
        let checks = 0;
        vi.spyOn(fs, 'realpath').mockImplementation(async (target, opts) => {
          const result = await resolve(target, opts);
          if (validating && target === choice && ++checks === 2) sync();
          return result;
        });
      }
      const { handlers, electron, win, event } = desktopHarness();
      if (phase === 'alias' && mode === 'save') {
        electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [choice] });
        const { revision, targetKey } = await handlers.get('hancraft:open')!(event);
        options = { mode, path: choice, revision, targetKey };
      }
      electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: choice });
      win.webContents.printToPDF.mockImplementationOnce(async () => {
        if (phase === 'render') sync();
        return output;
      });
      if (phase === 'stage') {
        const write = fs.writeFile.bind(fs);
        vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (target, data, options) => {
          await write(target, data, options);
          sync();
        });
      }
      validating = true;
      const pending = mode === 'pdf' ? handlers.get('hancraft:pdf')!(event)
        : handlers.get('hancraft:save')!(event, Array.from(output), name, options);
      if (changed) await expect.soft(pending).rejects.toThrow(/변경|바뀌|다른 이름/);
      else await expect(pending).resolves.toEqual(mode === 'pdf' ? choice : expect.objectContaining({ path: choice }));
      expect(sync).toHaveBeenCalledOnce();
      expect(readFileSync(file).equals(changed ? external : output)).toBe(true);
      expect(readdirSync(dir).sort()).toEqual((choice === file ? [name] : [name, path.basename(choice)]).sort());
    } finally {
      vi.restoreAllMocks();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
