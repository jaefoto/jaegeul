// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

const { createRecoveryStore } = createRequire(import.meta.url)('../electron/recovery-store.cjs');
const { isCompleteHwpx } = createRequire(import.meta.url)('../electron/hwpx-check.cjs');
const section = 'Contents/section0.xml';
const binary = 'BinData/opaque.bin';
const image = 'BinData/image1.png';

function packages(entry: string, level: 0 | 6) {
  const parts = unzipSync(readFileSync('samples/05-opaque-preservation.hwpx'));
  const manifest = 'Contents/content.hpf';
  parts[image] = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  parts[manifest] = strToU8(strFromU8(parts[manifest]).replace('</opf:manifest>',
    '<opf:item id="image1" href="BinData/image1.png" media-type="image/png" isEmbeded="1"/></opf:manifest>'));
  const pack = () => Buffer.from(zipSync({ ...parts, mimetype: [parts.mimetype, { level: 0 }] }, { level }));
  const intact = pack();
  const checksum = crc32(parts[entry]);
  parts[entry][parts[entry].length >> 1] ^= 1;
  // Keep a valid deflate stream. Both ZIP headers still describe the original
  // payload so only checking the actual inflated bytes can catch this change.
  const damaged = pack();
  let dir = damaged.readUInt32LE(damaged.length - 6);
  while (damaged.readUInt32LE(dir) === 0x02014b50) {
    const length = damaged.readUInt16LE(dir + 28);
    if (damaged.toString('utf8', dir + 46, dir + 46 + length) === entry) {
      const local = damaged.readUInt32LE(dir + 42);
      expect(damaged.readUInt16LE(dir + 10)).toBe(level ? 8 : 0);
      damaged.writeUInt32LE(checksum, local + 14);
      damaged.writeUInt32LE(checksum, dir + 16);
      if (entry !== section) {
        // A payload-only change is invisible to the attachment listing.
        // A different local size, however, is observable without inflating it.
        expect(isCompleteHwpx(damaged)).toBe(true);
        damaged.writeUInt32LE(damaged.readUInt32LE(local + 18) + 1, local + 18);
      }
      return { intact, damaged };
    }
    dir += 46 + length + damaged.readUInt16LE(dir + 30) + damaged.readUInt16LE(dir + 32);
  }
  throw new Error('첨부 항목이 없습니다.');
}

it.each([[section, 0], [section, 6], [binary, 0], [binary, 6], [image, 0], [image, 6]] as const)(
  'protects the document and draft from an inconsistent %s entry (compression %i)', async (entry, level) => {
    const { intact, damaged } = packages(entry, level);
    const root = mkdtempSync(path.join(tmpdir(), 'jaegeul-crc-'));
    try {
      const name = '첨부 자료.hwpx', file = path.join(root, name), id = randomUUID();
      writeFileSync(file, intact);
      const { handlers, event, electron } = desktopHarness();
      electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
      const { revision } = await handlers.get('hancraft:open')!(event);
      const save = (data: Buffer) => handlers.get('hancraft:save')!(event, [...data], name, { mode: 'save', path: file, revision });
      const store = createRecoveryStore(root);
      store.use(id);
      await store.write(id, name, intact);
      await expect.soft(save(damaged)).rejects.toThrow(/저장|HWPX/);
      await expect.soft(store.write(id, name, damaged)).rejects.toThrow(/복구본/);
      expect.soft(readFileSync(file).equals(intact)).toBe(true);
      expect.soft(Buffer.from(await createRecoveryStore(root).read(id)).equals(intact)).toBe(true);
      const retry = packages(entry, level ? 0 : 6).intact;
      await save(retry);
      await store.write(id, name, retry);
      expect(readFileSync(file).equals(retry)).toBe(true);
      expect(Buffer.from(await createRecoveryStore(root).read(id)).equals(retry)).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
);
