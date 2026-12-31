// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const CFB = require('cfb');

// A compound file whose allocation table sends the second sector of one
// stream back to its first, with a second stream that starts at that second
// sector. Reading it follows the loop forever.
function cyclicChain(): Uint8Array {
  const container = CFB.utils.cfb_new();
  CFB.utils.cfb_add(container, '/FileHeader', Buffer.alloc(256, 0));
  CFB.utils.cfb_add(container, '/A', Buffer.alloc(8192, 1));
  CFB.utils.cfb_add(container, '/B', Buffer.alloc(4096, 2));
  const bytes = Buffer.from(CFB.write(container, { type: 'buffer' }));
  const a = CFB.read(bytes, { type: 'buffer' }).FileIndex.find((entry: { name: string }) => entry.name === 'A');
  const fat = 512 + bytes.readInt32LE(76) * 512;
  const first = a.start, second = bytes.readInt32LE(fat + first * 4);
  bytes.writeInt32LE(first, fat + second * 4);
  for (let at = 512; at + 128 <= bytes.length; at += 128) {
    if (bytes.readUInt16LE(at + 64) === 4 && bytes.toString('utf16le', at, at + 2) === 'B' && bytes[at + 66] === 2) {
      bytes.writeInt32LE(second, at + 116);
    }
  }
  return new Uint8Array(bytes);
}

// Many sectors that each lead into one long chain. Every one of them makes
// the reader copy the whole chain again, so memory grows with the square of
// the file size.
function sharedChain(sectors: number): Uint8Array {
  const ssz = 512, fatSectors = Math.ceil(sectors / 128);
  const bytes = Buffer.alloc(512 + sectors * ssz);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(bytes, 0);
  bytes.writeUInt16LE(0x3e, 24); bytes.writeUInt16LE(3, 26); bytes.writeUInt16LE(0xfffe, 28);
  bytes.writeUInt16LE(9, 30); bytes.writeUInt16LE(6, 32);
  bytes.writeInt32LE(fatSectors, 44); bytes.writeInt32LE(sectors - 1, 48); bytes.writeUInt32LE(4096, 56);
  bytes.writeInt32LE(-2, 60); bytes.writeInt32LE(-2, 68);
  for (let j = 0; j < 109; j++) bytes.writeInt32LE(j < fatSectors ? j : -1, 76 + j * 4);
  const fat = (s: number, value: number) => bytes.writeInt32LE(value, 512 + Math.floor(s / 128) * ssz + (s % 128) * 4);
  const length = Math.floor((sectors - fatSectors - 1) / 2);
  for (let s = 0; s < fatSectors; s++) fat(s, -3);
  for (let s = fatSectors; s < fatSectors + length; s++) fat(s, s + 1 < fatSectors + length ? s + 1 : -2);
  for (let s = fatSectors + length; s < sectors - 1; s++) fat(s, fatSectors);
  fat(sectors - 1, -2);
  const root = 512 + (sectors - 1) * ssz;
  bytes.write('Root Entry', root, 'utf16le'); bytes.writeUInt16LE(22, root + 64); bytes[root + 66] = 5;
  bytes.writeInt32LE(-1, root + 68); bytes.writeInt32LE(-1, root + 72); bytes.writeInt32LE(-1, root + 76);
  bytes.writeInt32LE(-2, root + 116);
  return new Uint8Array(bytes);
}

// One long stream that every directory entry points to. The reader follows
// the chain once but copies the whole stream again for each entry.
function sharedStream(sectors: number): Uint8Array {
  const ssz = 512, fatSectors = Math.ceil(sectors / 128);
  const length = Math.floor((sectors - fatSectors) / 2), directory = fatSectors + length;
  const bytes = Buffer.alloc(512 + sectors * ssz);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(bytes, 0);
  bytes.writeUInt16LE(0x3e, 24); bytes.writeUInt16LE(3, 26); bytes.writeUInt16LE(0xfffe, 28);
  bytes.writeUInt16LE(9, 30); bytes.writeUInt16LE(6, 32);
  bytes.writeInt32LE(fatSectors, 44); bytes.writeInt32LE(directory, 48); bytes.writeUInt32LE(4096, 56);
  bytes.writeInt32LE(-2, 60); bytes.writeInt32LE(-2, 68);
  for (let j = 0; j < 109; j++) bytes.writeInt32LE(j < fatSectors ? j : -1, 76 + j * 4);
  for (let s = 0; s < sectors; s++) {
    const value = s < fatSectors ? -3 : s === directory - 1 || s === sectors - 1 ? -2 : s + 1;
    bytes.writeInt32LE(value, 512 + s * 4);
  }
  for (let at = 512 + directory * ssz, i = 0; at < bytes.length; at += 128, i++) {
    const name = i ? `S${i}` : 'Root Entry';
    bytes.write(name, at, 'utf16le'); bytes.writeUInt16LE(name.length * 2 + 2, at + 64); bytes[at + 66] = i ? 2 : 5;
    bytes.writeInt32LE(-1, at + 68); bytes.writeInt32LE(-1, at + 72); bytes.writeInt32LE(-1, at + 76);
    bytes.writeInt32LE(i ? fatSectors : -2, at + 116); bytes.writeInt32LE(i ? length * ssz : 0, at + 120);
  }
  return new Uint8Array(bytes);
}

// The check runs on the renderer's own thread when a document is loaded.
// Run it in a worker with a small heap so a regression fails instead of
// stalling the test run.
async function sourceFlagsInWorker(bytes: Uint8Array): Promise<{ flags: unknown; ms: number }> {
  const bundle = await build({ entryPoints: ['src/core/document-protection.ts'], bundle: true, platform: 'browser', format: 'cjs', write: false, logLevel: 'silent' });
  // The renderer has no Buffer, so the reader copies into plain arrays there.
  const code = `globalThis.Buffer = undefined;\n${bundle.outputFiles[0].text}
    const { parentPort, workerData } = require('node:worker_threads');
    const started = Date.now();
    const flags = module.exports.sourceFlags(new Uint8Array(workerData));
    parentPort.postMessage({ flags, ms: Date.now() - started });`;
  const worker = new Worker(`const module = { exports: {} }; const exports = module.exports;\n${code}`,
    { eval: true, workerData: bytes, resourceLimits: { maxOldGenerationSizeMb: 192 } });
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out')), 10_000);
      worker.once('message', value => { clearTimeout(timer); resolve(value); });
      worker.once('error', error => { clearTimeout(timer); reject(error); });
    });
  } finally { await worker.terminate(); }
}

it('reports a damaged chain in a compound file instead of following it without end', async () => {
  const bytes = cyclicChain();
  expect(bytes.length).toBeLessThan(16 * 1024);
  // Without a bound the loop only ends when an array reaches its maximum length.
  const { flags, ms } = await sourceFlagsInWorker(bytes);
  expect(flags).toEqual({ passwordMarked: true, tracked: false, distribution: false });
  expect(ms).toBeLessThan(1000);
}, 30_000);

it('bounds the work for sectors that share one chain', async () => {
  const bytes = sharedChain(4096);
  expect(bytes.length).toBeLessThan(2.1 * 1024 * 1024);
  const { flags, ms } = await sourceFlagsInWorker(bytes);
  expect(flags).toEqual({ passwordMarked: true, tracked: false, distribution: false });
  expect(ms).toBeLessThan(1000);
}, 30_000);

it('counts the copy made for every entry that shares one stream', async () => {
  const bytes = sharedStream(2048);
  expect(bytes.length).toBeLessThan(1.1 * 1024 * 1024);
  const { flags, ms } = await sourceFlagsInWorker(bytes);
  expect(flags).toEqual({ passwordMarked: true, tracked: false, distribution: false });
  expect(ms).toBeLessThan(1000);
}, 30_000);

it('reads the flags of ordinary HWP files as before', async () => {
  expect((await sourceFlagsInWorker(new Uint8Array(readFileSync('tests/fixtures/hwp/10-import.hwp')))).flags)
    .toEqual({ passwordMarked: false, tracked: false, distribution: false });
  expect((await sourceFlagsInWorker(new Uint8Array(readFileSync('tests/fixtures/hwp/12-encrypted.hwp')))).flags)
    .toMatchObject({ passwordMarked: true });
}, 30_000);
