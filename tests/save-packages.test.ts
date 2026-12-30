// @vitest-environment node
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { openHwpx } from '../src/core/hwpx';
import { makePackage, variants } from './fixtures/savePackages';

const { isCompleteHwpx } = createRequire(import.meta.url)('../electron/hwpx-check.cjs');

it.each(variants)('accepts an intact HWPX with %s and rejects truncation', kind => {
  const zip = makePackage(kind);
  expect(isCompleteHwpx(zip)).toBe(true);
  expect(isCompleteHwpx(zip.subarray(0, -1))).toBe(false);
});

it('distinguishes an unreadable XML reference from an ambiguous attachment path', () => {
  const invalid = makePackage('unknown reference');
  expect(() => openHwpx(invalid)).toThrow(/content\.hpf.*문자 참조/);
  expect(isCompleteHwpx(invalid)).toBe(false);
  expect(isCompleteHwpx(invalid.subarray(0, -1))).toBe(false);
  expect(() => openHwpx(makePackage('ambiguous percent escape'))).not.toThrow();
});

it.each(['missing after >', 'broken comment'])('detects %s despite a complete ZIP', kind => {
  expect(isCompleteHwpx(makePackage(kind))).toBe(false);
});

it('reads ZIP64 attachment sizes from extra fields and rejects a mismatched length', async () => {
  const { unzipSync, zipSync } = await import('fflate');
  const parts = unzipSync(makePackage('quoted >'));
  const name = 'BinData/opaque.bin';
  const sizes = Buffer.alloc(16);
  sizes.writeBigUInt64LE(BigInt(parts[name].length), 0);
  sizes.writeBigUInt64LE(BigInt(parts[name].length), 8);
  const zip = Buffer.from(zipSync({ ...parts, [name]: [parts[name], { level: 0, extra: { 1: sizes } }] }));
  const local = zip.indexOf(name) - 30;
  const central = zip.lastIndexOf(name) - 46;
  expect(zip.readUInt32LE(local)).toBe(0x04034b50);
  expect(zip.readUInt32LE(central)).toBe(0x02014b50);
  zip.fill(0xff, local + 18, local + 26);
  zip.fill(0xff, central + 20, central + 28);
  expect(isCompleteHwpx(zip)).toBe(true);
  zip[central + 46 + name.length + 4] ^= 1;
  expect(isCompleteHwpx(zip)).toBe(false);
});

it('checks disk and entry counts in ZIP64 when the ordinary end record has placeholders', () => {
  const zip = Buffer.from(makePackage('quoted >'));
  const end = zip.subarray(-22);
  const offset = zip.length - end.length;
  const record = Buffer.alloc(56);
  record.writeUInt32LE(0x06064b50);
  record.writeBigUInt64LE(44n, 4);
  record.writeUInt16LE(45, 12);
  record.writeUInt16LE(45, 14);
  for (const pos of [24, 32]) record.writeBigUInt64LE(BigInt(end.readUInt16LE(10)), pos);
  record.writeBigUInt64LE(BigInt(end.readUInt32LE(12)), 40);
  record.writeBigUInt64LE(BigInt(end.readUInt32LE(16)), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50);
  locator.writeBigUInt64LE(BigInt(offset), 8);
  locator.writeUInt32LE(1, 16);
  const complete = () => isCompleteHwpx(Buffer.concat([zip.subarray(0, offset), record, locator, end]));

  end.fill(0xff, 4, 20);
  expect(isCompleteHwpx(zip)).toBe(false);
  expect(complete()).toBe(true);
  end.writeUInt16LE(0, 6);
  expect(complete()).toBe(true);
  end.writeUInt32LE(0, 4);
  for (const pos of [16, 20, 24]) {
    record[pos] ^= 1;
    expect(complete()).toBe(false);
    record[pos] ^= 1;
  }
  locator.writeUInt32LE(2, 16);
  expect(complete()).toBe(false);
});
