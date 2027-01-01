'use strict';
// 함께 넣은 함초롬 글꼴과 macOS의 Wingdings를 문서 영역에 제공한다. 다른 앱에 든 글꼴은 읽지 않는다.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Redistributable fonts that 재글 itself ships (함초롬바탕·돋움, official free terms; public/fonts/hamchorom):
// served the same way so the document area needs no network, but only when an app above lacks the face.
const BUNDLED_FONT_DIR = path.join(__dirname, '../dist/fonts/hamchorom');
const FONT_FILE = /\.(ttf|otf|ttc)$/i;
const { promisify } = require('node:util');
const zstdDecompress = promisify(require('node:zlib').zstdDecompress);

// Packaged apps (0.8.6+) store the bundled fonts as NAME.ttf.zst to save ~73 MB of disk. The decompressed
// bytes are the original official files (scripts/package.mjs checks SHA-256 before packaging).
async function readAppFile(file) {
  try { return await fs.readFile(file); }
  catch (error) {
    if (error.code !== 'ENOENT' || !FONT_FILE.test(file)) throw error;
    return zstdDecompress(await fs.readFile(file + '.zst'));
  }
}

async function readAt(handle, offset, length) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, offset);
  return buffer.subarray(0, bytesRead);
}

function decodeName(platformId, encodingId, bytes) {
  if (platformId === 0 || platformId === 3) return new TextDecoder('utf-16be').decode(bytes);
  if (platformId === 1 && encodingId === 3) return new TextDecoder('euc-kr').decode(bytes);
  if (platformId === 1 && encodingId === 0) return new TextDecoder('macintosh').decode(bytes);
  return null;
}

// One SFNT face starting at `base` (0 for .ttf/.otf, a TTC table-directory offset otherwise).
async function readFace(handle, base) {
  const header = await readAt(handle, base, 12);
  const tableCount = header.readUInt16BE(4);
  const directory = await readAt(handle, base + 12, tableCount * 16);
  const tables = {};
  for (let i = 0; i < tableCount; i++) {
    const record = directory.subarray(i * 16, i * 16 + 16);
    tables[record.toString('latin1', 0, 4)] = { offset: record.readUInt32BE(8), length: record.readUInt32BE(12) };
  }
  if (!tables.name) return null;
  const name = await readAt(handle, tables.name.offset, Math.min(tables.name.length, 1 << 20));
  const count = name.readUInt16BE(2), storage = name.readUInt16BE(4);
  const names = [];
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 12;
    if (at + 12 > name.length) break;
    const [platformId, encodingId, languageId, nameId, length, offset] = [0, 2, 4, 6, 8, 10].map(o => name.readUInt16BE(at + o));
    if (![1, 2, 4, 6, 16, 17].includes(nameId)) continue;
    const value = decodeName(platformId, encodingId, name.subarray(storage + offset, storage + offset + length));
    if (value && value.trim()) names.push({ nameId, languageId, platformId, value: value.trim() });
  }
  const pick = (ids, english = true) => {
    for (const id of ids) {
      const found = names.find(entry => entry.nameId === id && (!english || entry.platformId !== 3 || entry.languageId === 0x409));
      if (found) return found.value;
    }
    return undefined;
  };
  let weight = 400, italic = false;
  if (tables['OS/2']) {
    const os2 = await readAt(handle, tables['OS/2'].offset, 64);
    if (os2.length >= 64) { weight = os2.readUInt16BE(4) || 400; italic = (os2.readUInt16BE(62) & 1) === 1; }
  }
  const family = pick([16, 1]);
  if (!family) return null;
  const aliases = [...new Set(names.filter(entry => [1, 4, 16].includes(entry.nameId)).map(entry => entry.value))].filter(value => value !== family).slice(0, 32);
  return { family, fullName: pick([4]) ?? family, postscriptName: pick([6]) ?? family, style: pick([17, 2]) ?? 'Regular', weight, slant: italic ? 'italic' : 'normal', aliases };
}

// Files inside 재글's own app.asar cannot be opened as file handles; read them whole instead.
function bufferHandle(bytes) {
  return {
    read: async (buffer, offset, length, position) => ({ bytesRead: bytes.copy(buffer, offset, position, Math.min(position + length, bytes.length)) }),
    stat: async () => ({ size: bytes.length, mtimeMs: 0 }),
    close: async () => {},
  };
}

async function bundledFontEntry(font, bytes) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== font.sha256 || bytes.length !== font.bytes)
    throw new Error(`Compressed font does not restore the official file: ${font.file}`);
  const face = await readFace(bufferHandle(bytes), 0);
  if (!face || face.postscriptName !== font.postScriptName)
    throw new Error(`Unexpected bundled font face: ${font.file}`);
  return { sha256, face };
}

// Use only the signed package's index and only for matching compressed TTFs. Keep the same
// uncompressed sizes and mtime as bufferHandle so the revision and face IDs do not change.
async function bundledFontIndex(entries) {
  const index = new Map();
  if (!entries.includes('catalog-v1.json')) return index;
  try {
    const json = async name => JSON.parse(await fs.readFile(path.join(BUNDLED_FONT_DIR, name), 'utf8'));
    const [manifest, catalog] = await Promise.all([json('manifest.json'), json('catalog-v1.json')]);
    for (const { file, sha256, bytes, postScriptName } of manifest.files) {
      if (!entries.includes(file + '.zst') || entries.includes(file) || !/\.ttf$/i.test(file)) continue;
      const item = catalog[file], face = item?.face;
      if (!face || Object.keys(face).length !== 7 || item.sha256 !== sha256 || face.postscriptName !== postScriptName ||
          !Number.isSafeInteger(bytes) || bytes <= 0 || !Number.isInteger(face.weight) ||
          ![face.family, face.fullName, face.postscriptName, face.style].every(s => typeof s === 'string' && s) ||
          !['normal', 'italic'].includes(face.slant) || !Array.isArray(face.aliases) ||
          !face.aliases.every(s => typeof s === 'string')) continue;
      index.set(path.join(BUNDLED_FONT_DIR, file), { size: bytes, mtimeMs: 0, face });
    }
  } catch { /* Missing or unreadable metadata: parse the original file on demand. */ }
  return index;
}

// Documents use the Wingdings private-use symbols (U+F020–F0FF: ⬇, •, ■ …) with Wingdings. macOS ships the same
// face, but its symbol cmap also maps ASCII, so it cannot sit in a fallback chain. Build, in memory only, a copy
// whose cmap holds just U+F020–F0FF; rhwp prepends this family to every chain and keeps those code points as-is.
const SYSTEM_WINGDINGS = '/System/Library/Fonts/Supplemental/Wingdings.ttf';
const WINGDINGS_BRIDGE = 'JG Wingdings Bridge';
function sfntChecksum(bytes) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 4) sum = (sum + ((bytes[i] << 24) | ((bytes[i + 1] ?? 0) << 16) | ((bytes[i + 2] ?? 0) << 8) | (bytes[i + 3] ?? 0))) >>> 0;
  return sum;
}
function wingdingsBridge(font) {
  const tables = new Map(), count = font.readUInt16BE(4);
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    tables.set(font.toString('latin1', at, at + 4), font.subarray(font.readUInt32BE(at + 8), font.readUInt32BE(at + 8) + font.readUInt32BE(at + 12)));
  }
  const cmap = tables.get('cmap');
  let glyphFor;
  for (let i = 0, n = cmap.readUInt16BE(2); i < n; i++) {
    const [platform, encoding, offset] = [cmap.readUInt16BE(4 + i * 8), cmap.readUInt16BE(6 + i * 8), cmap.readUInt32BE(8 + i * 8)];
    if (platform !== 3 || encoding !== 0 || cmap.readUInt16BE(offset) !== 4) continue;
    const segments = cmap.readUInt16BE(offset + 6) / 2, ends = offset + 14, starts = ends + segments * 2 + 2;
    const deltas = starts + segments * 2, ranges = deltas + segments * 2;
    glyphFor = code => {
      for (let s = 0; s < segments; s++) {
        const end = cmap.readUInt16BE(ends + s * 2), start = cmap.readUInt16BE(starts + s * 2);
        if (code < start || code > end) continue;
        const delta = cmap.readInt16BE(deltas + s * 2), range = cmap.readUInt16BE(ranges + s * 2);
        if (!range) return (code + delta) & 0xffff;
        const glyph = cmap.readUInt16BE(ranges + s * 2 + range + (code - start) * 2);
        return glyph ? (glyph + delta) & 0xffff : 0;
      }
      return 0;
    };
  }
  if (!glyphFor) return null;
  // format 4: one segment F020–F0FF through glyphIdArray, then the required 0xFFFF terminator
  const ids = Array.from({ length: 0xe0 }, (_, i) => glyphFor(0xf020 + i));
  const sub = Buffer.alloc(16 + 2 * 8 + ids.length * 2);
  let o = 0; const w = v => { sub.writeUInt16BE(v & 0xffff, o); o += 2; };
  w(4); w(sub.length); w(0); w(4); w(4); w(1); w(0);           // format, length, language, segX2, search, selector, shift
  w(0xf0ff); w(0xffff); w(0); w(0xf020); w(0xffff);            // ends, pad, starts
  w(0); w(1);                                                  // deltas
  w(4); w(0);                                                  // idRangeOffsets: segment 0 → glyphIdArray
  for (const id of ids) w(id);
  const newCmap = Buffer.concat([Buffer.from([0, 0, 0, 1, 0, 3, 0, 1, 0, 0, 0, 12]), sub]);
  tables.set('cmap', newCmap);
  tables.delete('DSIG');
  const tags = [...tables.keys()].sort(), header = Buffer.alloc(12 + tags.length * 16);
  header.writeUInt32BE(0x00010000, 0); header.writeUInt16BE(tags.length, 4);
  const power = 2 ** Math.floor(Math.log2(tags.length));
  header.writeUInt16BE(power * 16, 6); header.writeUInt16BE(Math.log2(power), 8); header.writeUInt16BE(tags.length * 16 - power * 16, 10);
  const bodies = []; let offset = header.length;
  tags.forEach((tag, i) => {
    let table = Buffer.from(tables.get(tag));
    if (tag === 'head') table.writeUInt32BE(0, 8);
    const at = 12 + i * 16;
    header.write(tag, at, 'latin1'); header.writeUInt32BE(sfntChecksum(table), at + 4);
    header.writeUInt32BE(offset, at + 8); header.writeUInt32BE(table.length, at + 12);
    const padded = Buffer.alloc((table.length + 3) & ~3); table.copy(padded); bodies.push(padded); offset += padded.length;
  });
  const out = Buffer.concat([header, ...bodies]);
  const head = 12 + tags.indexOf('head') * 16, headAt = out.readUInt32BE(head + 8);
  out.writeUInt32BE((0xb1b0afba - sfntChecksum(out)) >>> 0, headAt + 8);
  return out;
}

// Requests from different document frames must see the same completed
// catalog, including the substitution rules needed for the first paint.
let indexPromise;
function getFontIndex() {
  return indexPromise ??= buildFontIndex().catch(error => {
    indexPromise = undefined;
    throw error;
  });
}

/** { revision, faces: [{ id, family, fullName, postscriptName, style, weight, slant, aliases }] } — no paths. */
async function hancomFontCatalog() {
  return (await getFontIndex()).catalog;
}

async function buildFontIndex() {
  const files = [];
  const entries = await fs.readdir(BUNDLED_FONT_DIR).catch(() => []);
  const bundled = entries.map(name => name.replace(/\.zst$/, '')).filter(name => FONT_FILE.test(name))
    .map(name => path.join(BUNDLED_FONT_DIR, name));
  const index = await bundledFontIndex(entries);
  files.push(...bundled.sort());
  const faces = [], locations = new Map(), revision = createHash('sha256'), seenPostscript = new Set();
  // One face per family + weight + slant: the studio gives up when two match.
  const seenStyle = new Set();
  for (const file of files) {
    let handle;
    try {
      const isBundled = bundled.includes(file);
      const indexed = isBundled && index.get(file);
      if (!indexed) handle = isBundled ? bufferHandle(await readAppFile(file)) : await fs.open(file, 'r');
      const stat = indexed || await handle.stat();
      revision.update(`${file}\0${stat.size}\0${stat.mtimeMs}\n`);
      let bases = [0];
      if (!indexed) {
        const tag = await readAt(handle, 0, 12);
        if (tag.toString('latin1', 0, 4) === 'ttcf') {
          const n = tag.readUInt32BE(8), offsets = await readAt(handle, 12, n * 4);
          bases = Array.from({ length: n }, (_, i) => offsets.readUInt32BE(i * 4));
        }
      }
      for (const [faceIndex, base] of bases.entries()) {
        const face = indexed ? indexed.face : await readFace(handle, base).catch(() => null);
        if (!face || (isBundled && seenPostscript.has(face.postscriptName))) continue;
        const styleKey = `${face.family.toLowerCase()}|${face.weight}|${face.slant}`;
        if (seenStyle.has(styleKey)) continue;
        seenStyle.add(styleKey);
        seenPostscript.add(face.postscriptName);
        const id = createHash('sha256').update(`${file}#${faceIndex}`).digest('hex').slice(0, 24);
        locations.set(id, { file, faceIndex });
        faces.push({ id, ...face, bundled: isBundled });
      }
    } catch { /* unreadable font file: skip */ }
    finally { await handle?.close(); }
  }
  try {
    const bridge = wingdingsBridge(await fs.readFile(SYSTEM_WINGDINGS));
    if (bridge) {
      const id = createHash('sha256').update(`${SYSTEM_WINGDINGS}#bridge`).digest('hex').slice(0, 24);
      locations.set(id, { bytes: bridge, faceIndex: 0 });
      faces.push({ id, family: WINGDINGS_BRIDGE, fullName: WINGDINGS_BRIDGE, postscriptName: 'JGWingdingsBridge', style: 'Regular', weight: 400, slant: 'normal', aliases: [] });
      revision.update(`${SYSTEM_WINGDINGS}\0bridge-v1\n`);
    }
  } catch { /* no system Wingdings */ }
  const catalog = { revision: revision.digest('hex').slice(0, 24), faces };
  catalog.substitution = null;
  return { catalog, locations };
}

/** Bytes of one catalog face, only for an id/revision this process published. */
async function readHancomFace(id, revision) {
  const { catalog, locations } = await getFontIndex();
  if (revision !== catalog.revision) throw new Error('stale font catalog revision');
  const location = locations.get(id);
  if (!location) throw new Error('unknown font face');
  const bytes = location.bytes ?? await readAppFile(location.file);
  return { bytes: location.bytes ? bytes : browserSafeFace(bytes, location.faceIndex), faceIndex: location.faceIndex };
}

// Some fonts carry a stale composite glyph box or a bad cmap end segment that Chrome handles differently
// from CoreText. Fix both in an in-memory copy (Chrome does not verify table checksums).
function browserSafeFace(bytes, faceIndex) {
  try {
    const base = bytes.toString('latin1', 0, 4) === 'ttcf' ? bytes.readUInt32BE(12 + faceIndex * 4) : 0;
    const t = {};
    for (let i = 0, n = bytes.readUInt16BE(base + 4); i < n; i++) {
      const at = base + 12 + i * 16;
      t[bytes.toString('latin1', at, at + 4)] = bytes.readUInt32BE(at + 8);
    }
    if (t.cmap === undefined || t.maxp === undefined) return bytes;
    const out = Buffer.from(bytes);
    const numGlyphs = out.readUInt16BE(t.maxp + 4);
    for (let i = 0, n = out.readUInt16BE(t.cmap + 2); i < n; i++) {
      const sub = t.cmap + out.readUInt32BE(t.cmap + 8 + i * 8);
      if (out.readUInt16BE(sub) !== 4) continue;
      const segX2 = out.readUInt16BE(sub + 6), last = segX2 - 2;
      const end = sub + 14 + last, start = sub + 16 + segX2 + last, delta = sub + 16 + 2 * segX2 + last, range = sub + 16 + 3 * segX2 + last;
      if (out.readUInt16BE(end) === 0xffff && out.readUInt16BE(start) === 0xffff && out.readUInt16BE(range) === 0
        && ((0xffff + out.readInt16BE(delta)) & 0xffff) >= numGlyphs) out.writeInt16BE(1, delta);
    }
    if (t.glyf !== undefined && t.loca !== undefined && t.head !== undefined) {
      const long = out.readInt16BE(t.head + 50) === 1;
      const offset = g => t.glyf + (long ? out.readUInt32BE(t.loca + g * 4) : out.readUInt16BE(t.loca + g * 2) * 2);
      const empty = g => offset(g + 1) === offset(g);
      const memo = new Map();
      const bounds = (g, depth = 0) => {
        if (g >= numGlyphs || empty(g) || depth > 8) return null;
        if (memo.has(g)) return memo.get(g);
        const at = offset(g);
        let box = [0, 1, 2, 3].map(k => out.readInt16BE(at + 2 + k * 2)); // xMin yMin xMax yMax
        if (out.readInt16BE(at) < 0) {
          let p = at + 10, flags, acc = null;
          do {
            flags = out.readUInt16BE(p); const child = out.readUInt16BE(p + 2); p += 4;
            const words = flags & 1, xy = flags & 2;
            const dx = xy ? (words ? out.readInt16BE(p) : out.readInt8(p)) : 0;
            const dy = xy ? (words ? out.readInt16BE(p + 2) : out.readInt8(p + 1)) : 0;
            p += words ? 4 : 2;
            const scaled = flags & 0x8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0;
            p += scaled;
            // A scaled component keeps its stored box.
            if (scaled) { acc = null; break; }
            const b = bounds(child, depth + 1);
            if (!b) continue;
            const moved = [b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy];
            acc = acc ? [Math.min(acc[0], moved[0]), Math.min(acc[1], moved[1]), Math.max(acc[2], moved[2]), Math.max(acc[3], moved[3])] : moved;
          } while (flags & 0x20);
          if (acc) { box = acc; acc.forEach((v, k) => out.writeInt16BE(v, at + 2 + k * 2)); }
        }
        memo.set(g, box);
        return box;
      };
      for (let g = 0; g < numGlyphs; g++) bounds(g);
    }
    return out;
  } catch { return bytes; }
}

module.exports = { hancomFontCatalog, readHancomFace, browserSafeFace, readAppFile, bundledFontEntry };
