// @vitest-environment node
import { unzipSync, zipSync } from 'fflate';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { openHwpx, saveHwpx } from '../src/core/hwpx';
import { desktopHarness } from './fixtures/desktopHarness';

const { isCompleteHwpx } = createRequire(import.meta.url)('../electron/hwpx-check.cjs');
const binary = 'BinData/opaque.bin';

it.each([binary, 'Contents/section0.xml'])('keeps the damaged input when editing regenerates ZIP metadata for %s', async part => {
  const entries = unzipSync(readFileSync('samples/05-opaque-preservation.hwpx'));
  const source = Buffer.from(zipSync(entries, { level: 0 }));
  const start = source.indexOf(entries[part]);
  expect(start).toBeGreaterThan(0);
  if (part === binary) {
    source[start + 128] ^= 1;
    // Attachment checks use metadata only. Repacking also repairs this
    // inconsistent local length, which the original reader can ignore.
    const local = source.indexOf(binary) - 30;
    expect(source.readUInt32LE(local)).toBe(0x04034b50);
    source.writeUInt32LE(entries[part].length + 1, local + 18);
  } else {
    const offset = source.indexOf('이 문서는', start);
    expect(offset).toBeGreaterThan(start);
    Buffer.from('의').copy(source, offset);
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-repack-'));
  try {
    const file = path.join(dir, '원본.hwpx'), copy = path.join(dir, '편집 사본.hwpx');
    writeFileSync(file, source);
    const { handlers, event, electron } = desktopHarness();
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
    const opened = await handlers.get('hancraft:open')!(event);
    expect(Buffer.from(opened.bytes).equals(source)).toBe(true);
    const doc = openHwpx(Uint8Array.from(opened.bytes), opened.name);
    const edited = structuredClone(doc.content);
    const run = edited.content![0].content!.find(node => node.type === 'text')!;
    run.text += ' 다시 저장';
    const output = saveHwpx(doc, edited);
    // Repacking keeps the corrupted data but regenerates its ZIP checksum.
    expect(isCompleteHwpx(output)).toBe(true);
    expect(unzipSync(output)[binary]).toEqual(unzipSync(source)[binary]);
    expect(JSON.stringify(openHwpx(output).content)).toContain(run.text);

    // App.writeFile authorizes direct Save only when open provided a revision.
    const save = (options: object) => handlers.get('hancraft:save')!(event, [...output], opened.name, options);
    electron.dialog.showSaveDialog.mockResolvedValue({ filePath: file });
    const error = await save(opened.revision
      ? { mode: 'save', path: file, revision: opened.revision } : { mode: 'save' })
      .then(() => null, (e: Error) => e);
    expect.soft(error?.message).toMatch(/원본|사본|다른 이름/);
    expect.soft(readFileSync(file).equals(source)).toBe(true);
    electron.dialog.showSaveDialog.mockResolvedValue({ filePath: copy });
    await save({ mode: 'saveAs' });
    expect(readFileSync(copy).equals(output)).toBe(true);
    expect(readFileSync(file).equals(source)).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
