// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { sourceFlags } from '../src/core/document-protection';
import { desktopHarness } from './fixtures/desktopHarness';

const source = readFileSync('samples/01-korean.hwpx');
const output = readFileSync('samples/03-table.hwpx');
const name = 'META-INF/manifest.xml';
const marked = strToU8('<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0">' +
  '<odf:file-entry odf:full-path="Contents/section0.xml"><odf:encryption-data/></odf:file-entry></odf:manifest>');

function encryptedFixture() {
  const { initSync, HwpDocument } = createRequire(import.meta.url)(
    '../public/rhwp-studio/rhwp.js',
  ) as typeof import('../public/rhwp-studio/rhwp.js');
  initSync({ module: readFileSync('public/rhwp-studio/rhwp_bg.wasm') });
  const doc = new HwpDocument(source);
  try { return doc.exportHwpxWithPassword(randomUUID().slice(0, 12)); }
  finally { doc.free(); }
}

it.each(['encrypted', 'marker only', 'unrelated destination'])(
  'preserves a protected source after saving a plain copy (%s)', async kind => {
    const dir = await mkdtemp(path.join(tmpdir(), 'jaegeul-protected-origin-'));
    try {
      const original = path.join(dir, '보호 문서.hwpx');
      const moved = path.join(dir, '이동한 원본.hwpx');
      const alias = path.join(dir, '바로가기.hwpx');
      const copy = path.join(dir, '사본.hwpx');
      // The marker-only package exercises source classification independently
      // of the structural check for unreadable section XML.
      const bytes = kind === 'encrypted' ? encryptedFixture() : zipSync({ ...unzipSync(source), [name]: marked });
      expect(sourceFlags(bytes).passwordMarked).toBe(true);
      await writeFile(original, bytes);
      if (kind === 'unrelated destination') await writeFile(copy, source);
      const { electron, handlers, event } = desktopHarness();
      electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [original] });
      const opened = await handlers.get('hancraft:open')!(event);
      expect(Buffer.from(opened.bytes).equals(bytes)).toBe(true);
      const save = (unprotectedCopy: boolean) => handlers.get('hancraft:save')!(event, [...output], '사본.hwpx',
        { mode: 'saveAs', unprotectedCopy });
      electron.dialog.showSaveDialog.mockResolvedValueOnce({ filePath: copy });
      await save(true);
      expect((await readFile(copy)).equals(output)).toBe(true);
      expect((await readFile(original)).equals(bytes)).toBe(true);
      await rename(original, moved);
      await symlink(path.basename(moved), alias);
      // After the first successful copy App clears protectedSource. The next
      // ordinary Save As still must not replace the original through an alias.
      electron.dialog.showSaveDialog.mockResolvedValueOnce({ filePath: alias });
      await expect.soft(save(false)).rejects.toThrow(/원본|사본|다른 이름|암호/);
      expect((await readFile(moved)).equals(bytes)).toBe(true);
    } finally { await rm(dir, { recursive: true, force: true }); }
  },
);
