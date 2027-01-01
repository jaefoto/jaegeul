// @vitest-environment node
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const fs = require('node:fs/promises');
const modulePath = require.resolve('../electron/hancom-fonts.cjs');
const directory = path.resolve(path.dirname(modulePath), '../dist/fonts/hamchorom');
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

// One SFNT name record. This test also runs in clean checkouts without licensed font files.
const name = Buffer.from('TestFont', 'utf16le').swap16();
const font = Buffer.alloc(28 + 18 + name.length);
font.writeUInt32BE(0x10000);
font.writeUInt16BE(1, 4);
font.write('name', 12);
font.writeUInt32BE(28, 20);
font.writeUInt32BE(18 + name.length, 24);
[0, 1, 18, 3, 1, 0x409, 1, name.length, 0].forEach((n, i) => font.writeUInt16BE(n, 28 + i * 2));
name.copy(font, 46);
const file = 'HCRBatang.ttf';
const manifest = { file, bytes: font.length, sha256: sha(font), postScriptName: 'TestFont' };
const face = { family: 'TestFont', fullName: 'TestFont', postscriptName: 'TestFont', style: 'Regular', weight: 400, slant: 'normal', aliases: [] };
const index = { [file]: { sha256: manifest.sha256, face } };

function mockPackage(metadata?: string, readRules?: () => Promise<Buffer>) {
  const reads: string[] = [];
  vi.spyOn(fs, 'readdir').mockImplementation(async (dir: unknown) => dir === directory ? [file + '.zst', ...(metadata ? ['catalog-v1.json'] : [])] : []);
  vi.spyOn(fs, 'readFile').mockImplementation(async (target: unknown) => {
    if (readRules && path.basename(String(target)) === 'fontinfo.dat') return readRules();
    if (target === path.join(directory, 'manifest.json')) return JSON.stringify({ files: [manifest] });
    if (target === path.join(directory, 'catalog-v1.json') && metadata) return metadata;
    if (target === path.join(directory, file + '.zst')) {
      reads.push(file);
      return zstdCompressSync(font);
    }
    throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  });
  return { ...require(modulePath), reads };
}
afterEach(() => { vi.restoreAllMocks(); delete require.cache[modulePath]; });

const id = sha(path.join(directory, file) + '#0').slice(0, 24);
const revision = sha(path.join(directory, file) + '\0' + font.length + '\0' + '0\n').slice(0, 24);
const catalog = { revision, faces: [{ id, ...face, bundled: true }], substitution: null };


it('builds the same catalog without reading compressed font bodies until the face is requested', async () => {
  const api = mockPackage(JSON.stringify(index));
  expect(await api.hancomFontCatalog()).toEqual(catalog);
  expect(api.reads).toEqual([]);
  await expect(api.readHancomFace(id, 'stale')).rejects.toThrow('stale');
  expect(api.reads).toEqual([]);
  const result = await api.readHancomFace(id, revision);
  expect(result.faceIndex).toBe(0);
  expect(result.bytes.equals(font)).toBe(true);
  expect(api.reads).toEqual([file]);
});

it.each([undefined, '{', JSON.stringify({ [file]: { sha256: 'stale', face } }),
  JSON.stringify({ [file]: { sha256: manifest.sha256, face: { ...face, id: 'invalid' } } }),
  JSON.stringify({ [file]: { sha256: manifest.sha256, face: { ...face, aliases: null } } })])(
  'falls back to the original bytes for a missing, corrupt or outdated index (%#)', async metadata => {
    const api = mockPackage(metadata);
    expect(await api.hancomFontCatalog()).toEqual(catalog);
    expect(api.reads).toEqual([file]);
  });

it('indexes the actual packaged name records and rejects mismatched manifest entries', async () => {
  const { bundledFontEntry } = require(modulePath);
  expect(await bundledFontEntry(manifest, font)).toEqual(index[file]);
  await expect(bundledFontEntry({ ...manifest, sha256: 'stale' }, font)).rejects.toThrow('official file');
  await expect(bundledFontEntry({ ...manifest, postScriptName: 'wrong' }, font)).rejects.toThrow('Unexpected');
});
