// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

const { createRecoveryStore } = createRequire(import.meta.url)('../electron/recovery-store.cjs');
const manifest = 'Contents/content.hpf';
const section = 'Contents/section0.xml';
const image = 'BinData/image1.png';

// The package references two sections and one embedded image. Unlike a
// truncated ZIP, the damaged export has valid checksums for all its entries.
function documentParts() {
  const parts = unzipSync(readFileSync('samples/08-two-sections.hwpx'));
  parts[image] = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  parts[manifest] = strToU8(strFromU8(parts[manifest]).replace('</opf:manifest>',
    '<opf:item id="image1" href="BinData/image1.png" media-type="image/png" isEmbeded="1"/></opf:manifest>'));
  parts[section] = strToU8(strFromU8(parts[section]).replace('</hp:run>',
    '<hp:pic><hp:curSz width="1000" height="1000"/><hc:img binaryItemIDRef="image1"/><hp:sz width="1000" height="1000"/><hp:pos treatAsChar="1"/></hp:pic></hp:run>'));
  return parts;
}

it.each(['Contents/section1.xml', image])('retains both the original and the last recovery copy if export loses %s', async missing => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-parts-'));
  try {
    const parts = documentParts();
    const previous = Buffer.from(zipSync(parts));
    const id = randomUUID(), name = '두 구역.hwpx';
    const file = path.join(dir, name);
    writeFileSync(file, previous);
    const { handlers, event, electron } = desktopHarness();
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] });
    const { revision } = await handlers.get('hancraft:open')!(event);
    const save = (bytes: Uint8Array) => handlers.get('hancraft:save')!(event, [...bytes], name, { mode: 'save', path: file, revision });
    const store = createRecoveryStore(dir);
    store.use(id);
    await store.write(id, name, previous);

    expect(parts[missing].length).toBeGreaterThan(0);
    expect(strFromU8(parts[manifest])).toContain('href="' + missing + '"');
    const retry = zipSync(parts, { level: 0 });
    delete parts[missing];
    const damaged = zipSync(parts);
    await expect.soft(save(damaged)).rejects.toThrow(/HWPX|저장/);
    await expect.soft(store.write(id, name, damaged)).rejects.toThrow(/복구본/);
    expect.soft(readFileSync(file).equals(previous)).toBe(true);
    expect.soft(Buffer.from(await createRecoveryStore(dir).read(id)).equals(previous)).toBe(true);

    await save(retry);
    await store.write(id, name, retry);
    expect(readFileSync(file).equals(retry)).toBe(true);
    expect(Buffer.from(await createRecoveryStore(dir).read(id)).equals(retry)).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('ignores external references and comments when checking for missing package parts', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-parts-'));
  try {
    const parts = documentParts();
    parts[manifest] = strToU8(strFromU8(parts[manifest]).replace('</opf:manifest>',
      '<!-- <opf:item href="Contents/section9.xml"/> -->' +
      '<opf:item id="outside" href="https://example.invalid/external.png" isEmbeded="0" media-type="image/png"/></opf:manifest>'));
    const id = randomUUID(), store = createRecoveryStore(dir);
    store.use(id);
    const bytes = zipSync(parts);
    await store.write(id, '외부 링크.hwpx', bytes);
    expect(Buffer.from(await createRecoveryStore(dir).read(id)).equals(bytes)).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
