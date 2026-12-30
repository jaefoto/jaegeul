// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { afterEach, beforeEach, expect, it } from 'vitest';

const { createRecoveryStore } = createRequire(import.meta.url)('../electron/recovery-store.cjs');
const previous = readFileSync('samples/01-korean.hwpx');
const next = readFileSync('samples/03-table.hwpx');
const section = 'Contents/section0.xml';
const id = randomUUID();
let root: string;
const restart = () => createRecoveryStore(root);
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'jaegeul-zip-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

// Each damaged snapshot still has a complete ZIP end record.
function damaged(kind: string) {
  const files = unzipSync(next);
  if (kind === 'missing section') delete files[section];
  if (kind === 'empty section') files[section] = new Uint8Array();
  const zip = Buffer.from(zipSync(files, { level: 0 }));
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end)).toBe(0x06054b50);
  if (kind === 'missing directory') {
    return Buffer.concat([zip.subarray(0, zip.readUInt32LE(end + 16)), zip.subarray(end)]);
  }
  if (kind === 'corrupt section') {
    // Damage the payload before the store computes its own record digest.
    const start = zip.indexOf(files[section]);
    expect(start).toBeGreaterThan(0);
    zip[start] ^= 1;
  }
  return zip;
}

it.each(['missing directory', 'missing section', 'empty section', 'corrupt section'])(
  'preserves the last draft and permits retry after an incomplete HWPX (%s)', async kind => {
    const writer = restart();
    writer.use(id);
    await writer.write(id, '원본.hwpx', previous);
    await expect.soft(writer.write(id, '잘못된 사본.hwpx', damaged(kind))).rejects.toThrow();
    const reader = restart();
    expect.soft(await reader.list()).toMatchObject([{ id, name: '원본.hwpx', broken: false }]);
    expect.soft(Buffer.from(await reader.read(id)).equals(previous)).toBe(true);
    await writer.write(id, '다시 저장.hwpx', next);
    expect(Buffer.from(await restart().read(id)).equals(next)).toBe(true);
  },
);

it.each([0, 6] as const)('recovers intact HWPX with section compression level %i', async level => {
  const writer = restart();
  writer.use(id);
  const files = unzipSync(next);
  const zip = Buffer.from(zipSync({ ...files, mimetype: [files.mimetype, { level: 0 }] }, { level }));
  await writer.write(id, '정상.hwpx', zip);
  expect(Buffer.from(await restart().read(id)).equals(zip)).toBe(true);
});

it('accepts the unedited HWPX packages from the public input list', () => {
  const { JAEGEUL_CORPUS_LIST: list, JAEGEUL_SAMPLES: samples } = process.env;
  const { isCompleteHwpx } = require('../electron/hwpx-check.cjs');
  if (!list) {
    for (const input of [previous, next]) expect(isCompleteHwpx(input)).toBe(true);
    return;
  }
  const folder = path.resolve(samples!);
  const rejected: string[] = [];
  let checked = 0;
  for (const line of readFileSync(list, 'utf8').trim().split(/\r?\n/)) {
    const row = JSON.parse(line);
    const file = path.resolve(folder, row.path);
    expect(file.startsWith(folder + path.sep)).toBe(true);
    const data = readFileSync(file);
    if (data.readUInt32LE(0) !== 0x04034b50) continue;
    expect(createHash('sha256').update(data).digest('hex')).toBe(row.src);
    if (!isCompleteHwpx(data)) rejected.push(row.id);
    checked++;
  }
  console.log({ checked, rejected });
  expect(checked).toBeGreaterThan(0);
  expect(rejected).toEqual([]);
}, 120000);
