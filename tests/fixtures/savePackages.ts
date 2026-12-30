import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

const original = readFileSync('samples/05-opaque-preservation.hwpx');
const manifest = 'Contents/content.hpf';
const attachment = 'BinData/opaque.bin';

function zip64(zip: Buffer) {
  const offset = zip.length - 22;
  const end = zip.subarray(offset);
  const extra = Buffer.alloc(56 + 20);
  extra.writeUInt32LE(0x06064b50);
  extra.writeBigUInt64LE(44n, 4);
  extra.writeUInt16LE(45, 12);
  extra.writeUInt16LE(45, 14);
  extra.writeBigUInt64LE(BigInt(end.readUInt16LE(8)), 24);
  extra.writeBigUInt64LE(BigInt(end.readUInt16LE(10)), 32);
  extra.writeBigUInt64LE(BigInt(end.readUInt32LE(12)), 40);
  extra.writeBigUInt64LE(BigInt(end.readUInt32LE(16)), 48);
  extra.writeUInt32LE(0x07064b50, 56);
  extra.writeBigUInt64LE(BigInt(offset), 64);
  extra.writeUInt32LE(1, 72);
  end.fill(0xff, 8, 20);
  return Buffer.concat([zip.subarray(0, offset), extra, end]);
}

export const variants = ['empty manifest', 'empty attachment', '65 MiB attachment', 'mixed percent',
  'ZIP64', 'local UTF-8 flag', 'no mimetype', 'quoted >', 'ambiguous percent escape'];

export function makePackage(kind: string) {
  const files = unzipSync(original);
  let href = attachment;
  if (kind === 'empty manifest') files['META-INF/manifest.xml'] = new Uint8Array();
  if (kind === 'empty attachment') files[attachment] = new Uint8Array();
  if (kind === '65 MiB attachment') files[attachment] = new Uint8Array(65 * 1024 * 1024);
  if (kind === 'mixed percent') {
    href = 'BinData/50%%20할인.bin';
    files['BinData/50% 할인.bin'] = files[attachment];
    delete files[attachment];
  }
  if (kind === 'no mimetype') delete files.mimetype;
  if (kind === 'unknown reference') href = 'BinData/&#x110000;.bin';
  if (kind === 'ambiguous percent escape') href = 'BinData/%FF.bin';
  if (kind === 'missing after >' || kind === 'missing') delete files[attachment];
  const extra = kind.includes('>') ? 'title="a > b" ' : '';
  files[manifest] = strToU8(strFromU8(files[manifest]).replace('href="' + attachment + '"',
    extra + 'isEmbeded="1" href="' + href + '"'));
  const section = 'Contents/section0.xml';
  if (kind === 'broken comment') files[section] = strToU8(strFromU8(files[section]) + '<!-->');
  const zip = Buffer.from(zipSync(files, { level: 1 }));
  if (kind === 'local UTF-8 flag') zip[7] ^= 8;
  return kind === 'ZIP64' ? zip64(zip) : zip;
}
