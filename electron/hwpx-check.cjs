'use strict';
const { isUtf8 } = require('node:buffer');
const { isUint8Array } = require('node:util').types;
const { crc32, inflateRawSync } = require('node:zlib');
const { MAX_FILE_BYTES } = require('./security.cjs');

// The packaged main process has no renderer dependencies. Use the same
// decompression limits as src/core/hwpx.ts for XML. Attachments are listed
// and bounds-checked only. Never expand them on the main thread.
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const MAX_ENTRIES = 10_000;

const SECTION = /^Contents\/section\d+\.xml$/;

function xmlValue(value) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  try {
    return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/g, (_, ref) =>
      ref.startsWith('#') ? String.fromCodePoint(Number(ref.slice(1).replace(/^x/, '0x'))) : named[ref]);
  } catch { return undefined; } // An ambiguous reference cannot establish that a part is missing.
}

// Either spelling may mix literal percent signs with escaped characters.
function decodedName(name) {
  try { return decodeURIComponent(name.replace(/%(?![\da-f]{2})/gi, '%25')); }
  catch { return undefined; }
}

// Check only unambiguous local references, never fetch external resources.
// secCnt is not reliable: some source documents declare fewer sections than
// their package manifest actually lists.
function checkDeclaredParts(manifest, entries) {
  let missingAttachments = false;
  let decodedEntries;
  const xml = manifest.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>/g, '');
  const listing = /<(?:[\w.-]+:)?manifest(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?manifest\s*>/.exec(xml);
  if (!listing) return { missingAttachments };
  for (const [tag] of listing[1].matchAll(/<(?:[\w.-]+:)?item(?=\s)(?:[^<>"']|"[^"]*"|'[^']*')*>/g)) {
    let href, embedded = false;
    for (const [, key, , value] of tag.matchAll(/\s+([:\w.-]+)\s*=\s*(["'])(.*?)\2/gs)) {
      if (key === 'href') href = xmlValue(value);
      if (key === 'isEmbeded') embedded = ['1', 'true'].includes(xmlValue(value));
    }
    if (!href || entries.has(href)) continue;
    const decoded = decodedName(href);
    if (decoded === undefined || entries.has(decoded)) continue;
    if (SECTION.test(decoded)) return false;
    if (embedded && /^BinData\/[^/]+$/.test(decoded)) {
      decodedEntries ??= new Set(Array.from(entries, decodedName));
      if (!decodedEntries.has(href) && !decodedEntries.has(decoded)) missingAttachments = true;
    }
  }
  return { missingAttachments };
}

// Match references checked by src/core/xml.ts without expanding them.
// Check each attribute separately so a literal '&' cannot span attributes.
function readableReferences(text) {
  if (!text.includes('&')) return true;
  for (const [, ref] of text.matchAll(/&([^;&<]*);/g)) {
    if (/^(?:amp|lt|gt|quot|apos)$/.test(ref)) continue;
    if (!/^#(?:x[\da-fA-F]+|\d+)$/.test(ref) || Number(ref.slice(1).replace(/^x/, '0x')) > 0x10ffff) return false;
  }
  return true;
}

// A truncated XML stream may be repacked with a correct CRC. Check the
// element boundaries without expanding entities or building a DOM.
function hasCompleteRoot(content, root) {
  // A lossy decode can hide a missing byte in otherwise well-formed text.
  if (!isUtf8(content)) return false;
  const xml = content.toString('utf8');
  // Require complete name="value" pairs as in the editor's XML reader.
  // A quoted value can contain '>' and whitespace, including newlines.
  const tag = /<(\/?)([^\s<>"'=\/]+)(?:\s+[^\s<>"'=\/]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*\/?>/y;
  const stack = [];
  let pos = 0, seen = false;
  while (pos < xml.length) {
    const start = xml.indexOf('<', pos);
    const text = xml.slice(pos, start < 0 ? xml.length : start);
    if (stack.length ? !readableReferences(text) : text.trim()) return false;
    if (start < 0) break;
    const end = xml.startsWith('<!--', start) ? '-->' : xml.startsWith('<?', start) ? '?>'
      : stack.length && xml.startsWith('<![CDATA[', start) ? ']]>' : null;
    if (end) {
      const offset = end === '-->' ? 4 : end === ']]>' ? 9 : 2;
      const finish = xml.indexOf(end, start + offset);
      if (finish < 0) return false;
      pos = finish + end.length;
      continue;
    }
    tag.lastIndex = start;
    const match = tag.exec(xml);
    if (!match) return false;
    pos = tag.lastIndex;
    const name = match[2];
    if (match[1]) {
      if (stack.pop() !== name || xml.slice(start + 2 + name.length, pos - 1).trim()) return false;
    } else {
      if (match[0].includes('&')) {
        for (const [, , value] of match[0].matchAll(/(["'])(.*?)\1/gs)) {
          if (!readableReferences(value)) return false;
        }
      }
      if (!stack.length) {
        if (seen || name.slice(name.lastIndexOf(':') + 1) !== root) return false;
        seen = true;
      }
      if (xml[pos - 2] !== '/') stack.push(name);
    }
  }
  return seen && stack.length === 0;
}

// ZIP64 carries the same directory bounds in the record before its locator.
// Read only fields whose ordinary directory values are placeholders.
function entrySizes(extra, size, packed, local) {
  const marker = 0xffffffff;
  if (size !== marker && packed !== marker && local !== marker) return { size, packed, local };
  for (let pos = 0; pos + 4 <= extra.length;) {
    const id = extra.readUInt16LE(pos);
    const next = pos + 4 + extra.readUInt16LE(pos + 2);
    if (id === 1) {
      const values = extra.subarray(pos + 4, next);
      let index = 0;
      const field = n => n === marker ? Number(values.readBigUInt64LE(index++ * 8)) : n;
      return { size: field(size), packed: field(packed), local: field(local) };
    }
    pos = next;
  }
  throw new Error('ZIP64');
}

function checkDirectory(zip, end, budget) {
  let count = zip.readUInt16LE(end + 10);
  let start = zip.readUInt32LE(end + 16);
  let length = zip.readUInt32LE(end + 12);
  if (end >= 20 && zip.readUInt32LE(end - 20) === 0x07064b50) {
    // The ordinary disk numbers may be ZIP64 sentinels. Only a single disk is supported.
    if (![0, 0xffff].includes(zip.readUInt16LE(end + 4)) || ![0, 0xffff].includes(zip.readUInt16LE(end + 6)) ||
        zip.readUInt32LE(end - 16) !== 0 || zip.readUInt32LE(end - 4) !== 1) return false;
    const record = Number(zip.readBigUInt64LE(end - 12));
    if (record + 56 > end - 20 || zip.readUInt32LE(record) !== 0x06064b50 ||
        record + 12 + Number(zip.readBigUInt64LE(record + 4)) !== end - 20) return false;
    if (zip.readUInt32LE(record + 16) !== 0 || zip.readUInt32LE(record + 20) !== 0 ||
        zip.readBigUInt64LE(record + 24) !== zip.readBigUInt64LE(record + 32)) return false;
    count = Number(zip.readBigUInt64LE(record + 32));
    length = Number(zip.readBigUInt64LE(record + 40));
    start = Number(zip.readBigUInt64LE(record + 48));
    end = record;
  } else if (zip.readUInt32LE(end + 4) !== 0 || zip.readUInt16LE(end + 8) !== count) return false;
  if (count < 2 || count > MAX_ENTRIES || start + length !== end) return false;

  const parts = new Set(), entries = new Set();
  let manifest, hasSection = false;
  let pos = start, protectionLists = 0;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || zip.readUInt32LE(pos) !== 0x02014b50) return false;
    const flags = zip.readUInt16LE(pos + 8);
    const method = zip.readUInt16LE(pos + 10);
    const crc = zip.readUInt32LE(pos + 16);
    const nameSize = zip.readUInt16LE(pos + 28);
    const nameStart = pos + 46;
    const extra = nameStart + nameSize;
    const extraEnd = extra + zip.readUInt16LE(pos + 30);
    const { size, packed, local } = entrySizes(zip.subarray(extra, extraEnd),
      zip.readUInt32LE(pos + 24), zip.readUInt32LE(pos + 20), zip.readUInt32LE(pos + 42));
    pos = extraEnd + zip.readUInt16LE(pos + 32);
    if (pos > end || local + 30 > start || zip.readUInt32LE(local) !== 0x04034b50) return false;

    const name = zip.subarray(nameStart, nameStart + nameSize);
    const data = local + 30 + nameSize + zip.readUInt16LE(local + 28);
    if (data + packed > start || zip.readUInt16LE(local + 26) !== nameSize ||
        !name.equals(zip.subarray(local + 30, local + 30 + nameSize)) ||
        method !== zip.readUInt16LE(local + 8) || (method === 0 && size !== packed)) return false;
    // Text flags may differ. A data descriptor defers sizes to the directory.
    const combinedFlags = flags | zip.readUInt16LE(local + 6);
    if (!(combinedFlags & 8)) {
      const header = entrySizes(zip.subarray(local + 30 + nameSize, data),
        zip.readUInt32LE(local + 22), zip.readUInt32LE(local + 18));
      if (crc !== zip.readUInt32LE(local + 14) || packed !== header.packed || size !== header.size) return false;
    }

    const part = name.toString('utf8');
    const protection = part === 'META-INF/manifest.xml';
    entries.add(part);
    if (SECTION.test(part)) hasSection = true;
    else if (protection) {
      // Match sourceFlags in the renderer, including a possible second list.
      if (++protectionLists > 2 || size > 2 * 1024 * 1024) return false;
      if (!size) continue;
    }
    else if (part !== 'mimetype' && part !== 'Contents/header.xml' && part !== 'Contents/content.hpf') continue;
    budget.total += size;
    if ((!protection && parts.has(part)) || !size || size > MAX_ENTRY_BYTES || budget.total > MAX_TOTAL_BYTES ||
        (combinedFlags & 1) || (method !== 0 && method !== 8)) return false;
    const input = zip.subarray(data, data + packed);
    const content = method === 0 ? input : inflateRawSync(input, { maxOutputLength: size });
    if (content.length !== size || crc32(content) !== crc) return false;
    if (protection && /encryption-data/i.test(content.toString('utf8'))) return false;
    if (part === 'Contents/header.xml' && !hasCompleteRoot(content, 'head')) return false;
    if (SECTION.test(part) && !hasCompleteRoot(content, 'sec')) return false;
    if (part === 'mimetype' && content.toString('utf8').trim() !== 'application/hwp+zip') return false;
    if (part === 'Contents/content.hpf') {
      if (!hasCompleteRoot(content, 'package')) return false;
      manifest = content.toString('utf8');
    }
    parts.add(part);
  }
  if (pos !== end || !parts.has('Contents/header.xml') || !hasSection) return false;
  return checkDeclaredParts(manifest ?? '', entries);
}

function inspectHwpx(bytes) {
  if (!isUint8Array(bytes) || bytes.length < 22 || bytes.length > MAX_FILE_BYTES) return false;
  const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (zip.readUInt32LE(0) !== 0x04034b50) return false;
  // A ZIP comment can itself contain the end signature.
  const first = Math.max(4, zip.length - 22 - 0xffff);
  // Each candidate can point to its own copy of a directory. Share one
  // decompression budget so trying candidates cannot repeat the full limit.
  const budget = { total: 0 };
  for (let end = zip.length - 22; end >= first; end--) {
    if (zip.readUInt32LE(end) !== 0x06054b50 || end + 22 + zip.readUInt16LE(end + 20) !== zip.length) continue;
    try {
      const result = checkDirectory(zip, end, budget);
      if (result) return result;
    } catch { /* Invalid compressed data cannot replace the last known good copy. */ }
  }
  return false;
}

function isCompleteHwpx(bytes) {
  return inspectHwpx(bytes)?.missingAttachments === false;
}

module.exports = { inspectHwpx, isCompleteHwpx };
