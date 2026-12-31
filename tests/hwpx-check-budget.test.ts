// @vitest-environment node
import { createRequire } from 'node:module';
import zlib from 'node:zlib';
import { afterEach, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const checkPath = require.resolve('../electron/hwpx-check.cjs');
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;

interface Part { name: string; data: Buffer; packed: Buffer; method: 0 | 8; crc: number }

function part(name: string, data: Buffer, method: 0 | 8 = 8, packed?: Buffer): Part {
  return { name, data, method, crc: zlib.crc32(data), packed: method ? packed ?? zlib.deflateRawSync(data) : data };
}

// Several copies of one central directory, each followed by its own end
// record. Every earlier end record's comment covers the later copies, so each
// end record is a candidate that ends exactly at the end of the file.
function pack(parts: Part[], copies: number) {
  const locals: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const p of parts) {
    const name = Buffer.from(p.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(p.method, 8);
    local.writeUInt32LE(p.crc, 14); local.writeUInt32LE(p.packed.length, 18); local.writeUInt32LE(p.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(p.method, 10);
    dir.writeUInt32LE(p.crc, 16); dir.writeUInt32LE(p.packed.length, 20); dir.writeUInt32LE(p.data.length, 24);
    dir.writeUInt16LE(name.length, 28); dir.writeUInt32LE(offset, 42);
    locals.push(local, name, p.packed); central.push(dir, name);
    offset += 30 + name.length + p.packed.length;
  }
  const directory = Buffer.concat(central);
  const block = directory.length + 22;
  const tail: Buffer[] = [];
  for (let i = 0; i < copies; i++) {
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(parts.length, 8); end.writeUInt16LE(parts.length, 10);
    end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset + i * block, 16);
    end.writeUInt16LE((copies - 1 - i) * block, 20);
    tail.push(directory, end);
  }
  return Buffer.concat([...locals, ...tail]);
}

function packages(copies: number, declareMissingSection: boolean) {
  // Whitespace inside the root element is valid and inflates quickly.
  const section = Buffer.concat([Buffer.from('<sec>'), Buffer.alloc(60 * 1024 * 1024, ' '), Buffer.from('</sec>')]);
  const packed = zlib.deflateRawSync(section);
  const item = declareMissingSection ? '<item href="Contents/section9.xml" media-type="application/xml"/>' : '';
  return pack([
    part('mimetype', Buffer.from('application/hwp+zip'), 0),
    part('Contents/header.xml', Buffer.from('<head></head>')),
    part('Contents/content.hpf', Buffer.from(`<package><manifest>${item}</manifest></package>`)),
    ...[0, 1, 2, 3].map(i => part(`Contents/section${i}.xml`, section, 8, packed)),
  ], copies);
}

// Count the bytes the checker inflates. Stop the run once it exceeds the
// budget so a regression fails quickly instead of blocking for minutes.
function loadCountingChecker() {
  const original = zlib.inflateRawSync;
  const counter = { inflated: 0, exceeded: false };
  zlib.inflateRawSync = ((input: zlib.InputType, options?: zlib.ZlibOptions) => {
    if (counter.exceeded) throw new Error('budget exceeded');
    const out = original(input, options);
    counter.inflated += out.length;
    if (counter.inflated > MAX_TOTAL_BYTES) counter.exceeded = true;
    return out;
  }) as typeof zlib.inflateRawSync;
  delete require.cache[checkPath];
  const { inspectHwpx } = require(checkPath);
  zlib.inflateRawSync = original;
  return { inspectHwpx: inspectHwpx as (bytes: Uint8Array) => unknown, counter };
}

afterEach(() => { delete require.cache[checkPath]; });

it('keeps one decompression budget across every end-of-directory candidate', () => {
  const bytes = packages(3, true);
  expect(bytes.length).toBeLessThan(1024 * 1024);
  const { inspectHwpx, counter } = loadCountingChecker();
  expect(inspectHwpx(new Uint8Array(bytes))).toBe(false);
  expect(counter.exceeded).toBe(false);
  expect(counter.inflated).toBeLessThanOrEqual(MAX_TOTAL_BYTES);
}, 30_000);

it('still accepts a package that uses most of the budget in one directory', () => {
  const { inspectHwpx, counter } = loadCountingChecker();
  expect(inspectHwpx(new Uint8Array(packages(1, false)))).toEqual({ missingAttachments: false });
  expect(counter.exceeded).toBe(false);
}, 30_000);
