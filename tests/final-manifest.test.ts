// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { sourceFlags } from '../src/core/document-protection';

const source = readFileSync('samples/01-korean.hwpx');
const { isCompleteHwpx } = createRequire(import.meta.url)('../electron/hwpx-check.cjs');
const name = 'META-INF/manifest.xml';
const plain = unzipSync(source)[name];
const marked = strToU8('<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0">' +
  '<odf:file-entry odf:full-path="Contents/section0.xml"><odf:encryption-data/></odf:file-entry></odf:manifest>');

function duplicateManifest(first: Uint8Array, second: Uint8Array) {
  // ZIP writers keyed by filename cannot create duplicates. Replace an equal-length
  // alias in both directory records. The payloads and checksums are unchanged.
  const alias = 'META-INF/manifes2.xml';
  const archive = Buffer.from(zipSync({ ...unzipSync(source), [name]: first, [alias]: second }));
  const local = archive.indexOf(alias), central = archive.lastIndexOf(alias);
  expect(local).toBeGreaterThan(0);
  expect(central).toBeGreaterThan(local);
  archive.write(name, local);
  archive.write(name, central);
  return archive;
}

it.each([
  ['ordinary', plain, plain, false],
  ['marked first', marked, plain, true],
  ['marked last', plain, marked, true],
] as const)('reads both protection manifests (%s)', (_, first, second, passwordMarked) => {
  const bytes = duplicateManifest(first, second);
  expect(sourceFlags(bytes).passwordMarked).toBe(passwordMarked);
  expect(isCompleteHwpx(bytes)).toBe(!passwordMarked);
});
