// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';

const { isCompleteHwpx } = createRequire(import.meta.url)('../electron/hwpx-check.cjs');
const manifest = 'Contents/content.hpf';

// Preserve the original fixture payload. Only the package name and its
// manifest spelling differ. Repacking keeps all remaining CRCs valid.
it.each([
  ['BinData/A&amp;B.bin', 'BinData/A&B.bin', '1'],
  ['BinData/&#xD45C;&#49;.bin', 'BinData/표1.bin', 'true'],
  ['BinData/%ED%91%9C%201.bin', 'BinData/표 1.bin', '1'],
  ['BinData/A&amp;B%201.bin', 'BinData/A&B 1.bin', '1'],
  ['BinData/opaque.bin', 'BinData/opaque.bin', '&#49;'],
  ['BinData/100%20.bin', 'BinData/100%20.bin', '1'],
  ['BinData/20%30%20구간.png', 'BinData/20%30 구간.png', '1'],
  ['BinData/20%30 구간.png', 'BinData/20%30%20구간.png', '1'],
  ['BinData/%2530%20원.bin', 'BinData/%30 원.bin', '1'],
  ['BinData/100%.bin', 'BinData/100%.bin', '1'],
])('checks embedded attachment %s against its ZIP entry %s', (href, entry, flag) => {
  const parts = unzipSync(readFileSync('samples/05-opaque-preservation.hwpx'));
  const source = 'BinData/opaque.bin';
  const attachment = parts[source];
  delete parts[source];
  parts[entry] = attachment;
  parts[manifest] = strToU8(strFromU8(parts[manifest]).replace(
    'href="BinData/opaque.bin"', `isEmbeded="${flag}" href="${href}"`,
  ));
  expect(strFromU8(parts[manifest])).toContain(`isEmbeded="${flag}"`);
  expect(isCompleteHwpx(zipSync(parts))).toBe(true);
  delete parts[entry];
  expect(isCompleteHwpx(zipSync(parts))).toBe(false);
});

it('checks the second section even when its manifest name contains a character reference', () => {
  const parts = unzipSync(readFileSync('samples/08-two-sections.hwpx'));
  const section = 'Contents/section1.xml';
  parts[manifest] = strToU8(strFromU8(parts[manifest]).replace(section, 'Contents/section&#x31;.xml'));
  expect(isCompleteHwpx(zipSync(parts))).toBe(true);
  delete parts[section];
  expect(isCompleteHwpx(zipSync(parts))).toBe(false);
});
