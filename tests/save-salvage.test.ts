// @vitest-environment node
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { openHwpx, saveHwpx } from '../src/core/hwpx';
import { desktopHarness } from './fixtures/desktopHarness';
import { makePackage } from './fixtures/savePackages';

it('salvages edited text from a missing attachment only at a new destination', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'jaegeul-salvage-'));
  try {
    const original = path.join(root, '원본.hwpx'), copy = path.join(root, '사본.hwpx');
    const source = makePackage('missing');
    writeFileSync(original, source);
    const { handlers, event, electron } = desktopHarness();
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [original] });
    const opened = await handlers.get('hancraft:open')!(event);
    expect(opened.revision).toBeUndefined();
    const doc = openHwpx(Uint8Array.from(opened.bytes), opened.name);
    const content = structuredClone(doc.content);
    const run = content.content![0].content!.find(node => node.type === 'text')!;
    run.text += ' 본문 복구';
    const edited = saveHwpx(doc, content);
    const save = (filePath: string, bytes: Uint8Array) => {
      electron.dialog.showSaveDialog.mockResolvedValue({ filePath });
      return handlers.get('hancraft:save')!(event, [...bytes], opened.name, { mode: 'saveAs' });
    };
    await expect(save(original, edited)).rejects.toThrow(/원본/);
    const parts = unzipSync(edited);
    const section = 'Contents/section0.xml';
    parts[section] = parts[section].subarray(0, -12);
    await expect(save(copy, zipSync(parts))).rejects.toThrow(/HWPX/);
    const absent = unzipSync(edited);
    const manifest = 'Contents/content.hpf';
    absent[manifest] = strToU8(strFromU8(absent[manifest]).replace('</opf:manifest>',
      '<opf:item href="Contents/section1.xml"/></opf:manifest>'));
    await expect(save(copy, zipSync(absent))).rejects.toThrow(/HWPX/);
    expect(readdirSync(root)).toHaveLength(1);
    const good = path.join(root, '기존.hwpx');
    const intact = makePackage('empty manifest');
    writeFileSync(good, intact);
    await expect(save(good, edited)).rejects.toThrow(/원본/);
    expect(readFileSync(good).equals(intact)).toBe(true);
    const first = await save(copy, edited);
    expect(first.path).toBe(copy);
    // App only passes the last path to Save when a reusable revision was issued.
    const next = path.join(root, '사본 2.hwpx');
    electron.dialog.showSaveDialog.mockResolvedValue({ filePath: next });
    const options = first.revision ? { mode: 'save', path: first.path, revision: first.revision } : { mode: 'save' };
    const second = await handlers.get('hancraft:save')!(event, [...edited], first.name, options);
    expect(second.path).toBe(next);
    expect(second.revision).toBeUndefined();
    expect(readFileSync(next).equals(edited)).toBe(true);
    expect(readFileSync(original).equals(source)).toBe(true);
    expect(readFileSync(copy).equals(edited)).toBe(true);
    expect(JSON.stringify(openHwpx(readFileSync(copy)).content)).toContain('본문 복구');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
