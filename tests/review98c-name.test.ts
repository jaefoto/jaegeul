// @vitest-environment node
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

const bytes = [...readFileSync('samples/01-korean.hwpx')];
it.each(['', ' (복구본)', ' (보정 사본)', ' (암호 없는 사본)', ' (HWP 변환)', ' (DOCX 가져오기)', ' (PDF 가져오기)'])(
  'keeps a single extension and the copy label for a long Korean name "%s"', async suffix => {
    const stem = '한'.repeat(175) + '📄';
    const { electron, handlers, event } = desktopHarness();
    const choose = electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true });
    await handlers.get('hancraft:save')!(event, bytes, stem + suffix + '.hwpx',
      { mode: 'saveAs', unprotectedCopy: suffix === ' (암호 없는 사본)' });
    const suggested = choose.mock.calls[0][1].defaultPath;
    expect(suggested).toBe(stem.slice(0, 180 - suffix.length) + suffix + '.hwpx');
  });

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each(['save', 'saveAs'])(
  'keeps a long Korean file in a non-writable folder and retries %s after access returns', async mode => {
    const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-no-write-'));
    try {
      const name = '보고서'.repeat(19) + 'a'.repeat(72) + '📄.hwpx';
      const file = path.join(dir, name);
      const original = readFileSync('samples/03-table.hwpx');
      writeFileSync(file, original);
      const { electron, handlers, event } = desktopHarness();
      electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
      electron.dialog.showSaveDialog.mockResolvedValue({ filePath: file });
      chmodSync(dir, 0o555);
      const opened = await handlers.get('hancraft:open')!(event);
      expect(opened.name).toBe(name);
      const save = () => handlers.get('hancraft:save')!(event, bytes, name, mode === 'save'
        ? { mode, path: file, revision: opened.revision, targetKey: opened.targetKey } : { mode });
      await expect(save()).rejects.toMatchObject({ code: expect.stringMatching(/EACCES|EPERM/) });
      expect(readFileSync(file).equals(original)).toBe(true);
      expect(readdirSync(dir)).toHaveLength(1);
      chmodSync(dir, 0o700);
      await expect(save()).resolves.toMatchObject({ path: file });
      expect(readFileSync(file).equals(Buffer.from(bytes))).toBe(true);
      expect(readdirSync(dir)).toHaveLength(1);
    } finally {
      chmodSync(dir, 0o700);
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
