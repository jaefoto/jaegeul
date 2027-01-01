// HWPX (KS X 6101 / OWPML) package <-> TipTap JSON.
// 본 제품은 한컴의 HWP 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
// Strategy: the document keeps only its original bytes. Saving re-reads them, compares the edited
// JSON against what was opened, copies every untouched paragraph/table/ZIP entry verbatim and only
// rewrites what changed. Nothing here depends on the DOM, React or Electron.
import { strFromU8, strToU8, unzipSync, zipSync, ZipPassThrough, type Zippable } from 'fflate';
import type { JSONContent } from '@tiptap/core';
import { attrString, child, elements, escapeAttr, escapeText, isElement, localName, parseXml, startTag, unboundPrefix, type XmlElement } from './xml';
import { isLineSpacingType, validLineSpacing, type LineSpacingType } from './line-spacing';

export type HwpxErrorCode = 'INVALID_ZIP' | 'NOT_HWPX' | 'ENCRYPTED' | 'INVALID_XML' | 'TOO_LARGE' | 'UNSAFE_PATH' | 'UNSUPPORTED_EDIT';
export class HwpxError extends Error {
  readonly code: HwpxErrorCode;
  constructor(code: HwpxErrorCode, message: string) {
    super(message);
    this.name = 'HwpxError';
    this.code = code;
  }
}
export interface HwpxDocument {
  name: string;
  importedFrom?: string;
  content: JSONContent;
  warnings: string[];
  fonts: string[];
  styles: { id: string; name: string }[];
  /** Shared display assets; editor nodes carry only a small key, never duplicated binary data. */
  images?: Record<string, string>;
  /** Original HWPX bytes (template bytes for a new document). Saving diffs against these. */
  source: Uint8Array;
}
export interface SourceStyle {
  id: string; name: string;
  paragraph: Record<string, string | number>;
  marks: NonNullable<JSONContent['marks']>;
}

const MIMETYPE = 'application/hwp+zip';
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const MAX_ENTRIES = 10_000;
const HEADER = 'Contents/header.xml';
const PREVIEW = 'Preview/PrvText.txt';
const SECTION = /^Contents\/section(\d+)\.xml$/;

export function openHwpx(bytes: Uint8Array, name = '문서.hwpx'): HwpxDocument {
  const pkg = load(bytes);
  return { name, content: pkg.content, warnings: pkg.warnings, source: bytes, fonts: pkg.header.fonts, styles: pkg.header.styles, images: pkg.images };
}

let template: Uint8Array | undefined;
export function createDocument(): HwpxDocument {
  template ??= buildTemplate();
  return openHwpx(template.slice(), '새 문서.hwpx');
}

export function saveHwpx(document: HwpxDocument, content: JSONContent): Uint8Array {
  if (content?.type !== 'doc') throw new HwpxError('UNSUPPORTED_EDIT', '저장할 문서 내용이 올바르지 않습니다.');
  const pkg = load(document.source);
  const page = pageChanges(content.attrs?.pageSettings, pkg.page);
  if (!page && (content.content?.length ?? 0) === (pkg.content.content?.length ?? 0) && same(content, pkg.content)) return document.source;

  const writer = new Writer(pkg);
  const blocks = flatten(content.content ?? []);
  const buckets = pkg.sections.map(() => [] as JSONContent[]);
  let current = 0;
  for (const node of blocks) {
    // New nodes follow the section of the node before them; sections never go backwards.
    const s = Number(idOf(node)?.startsWith(pkg.fingerprint) ? /:s(\d+)\./.exec(idOf(node)!)?.[1] : -1);
    if (s > current && s < buckets.length) current = s;
    buckets[current].push(node);
  }
  const files = { ...pkg.files };
  pkg.sections.forEach((section, s) => {
    const body = writer.blocks(buckets[s], section.paras, section.secXml);
    const others = elements(section.root).filter(el => localName(el.name) !== 'p').map(el => section.src.slice(el.start, el.end)).join('');
    let xml = body === section.paras.map(p => p.xml).join('') ? section.src
      : section.src.slice(0, section.root.openEnd) + body + others + section.src.slice(section.root.closeStart);
    if (s === 0 && page) xml = writePage(xml, page);
    if (xml !== section.src) files[section.path] = strToU8(xml);
  });
  const header = pkg.header.finish();
  if (header !== undefined) files[HEADER] = strToU8(header);
  // Last line of defence: never write an XML part we rewrote unless it is well-formed with every prefix bound.
  for (const path of [HEADER, ...pkg.sections.map(s => s.path)]) {
    if (files[path] === pkg.files[path]) continue;
    if (unboundPrefix(parseXml(strFromU8(pkg.files[path])))) continue; // already like that in the original
    let problem: string | undefined;
    try { const prefix = unboundPrefix(parseXml(strFromU8(files[path]))); if (prefix) problem = `선언되지 않은 접두사 ${prefix}`; }
    catch (error) { problem = (error as Error).message; }
    if (problem) throw new HwpxError('UNSUPPORTED_EDIT', `원본을 보호하기 위해 저장을 멈췄습니다. ${path}를 안전하게 다시 쓰지 못했습니다 (${problem}).`);
  }
  if (PREVIEW in files) files[PREVIEW] = strToU8(previewText(blocks));
  return zip(files, pkg.stored);
}

// ---------------------------------------------------------------- package reading

interface OrigPara {
  id: string; el: XmlElement; xml: string; group: JSONContent[];
  secXml: string; extras: string; baseChar: string; charIds: string[]; tableOnly: boolean;
  /** Original tab elements in order and the paragraph's plain text (tabs '\t', breaks '\n', objects U+FFFC),
   *  used to give each surviving tab of a rewritten paragraph back its own width/leader/type. */
  tabs: string[]; text: string;
}
interface OrigTable {
  id: string; el: XmlElement; src: string; xml: string; node: JSONContent; runAttrs: Record<string, string>; host?: OrigPara; rows: XmlElement[];
  widths: number[]; heights: number[]; firstTc?: XmlElement; firstCellParas: OrigPara[];
}
interface OrigCell { el: XmlElement; src: string; node: JSONContent; row: number; r: number; c: number; cs: number; rs: number; paras: OrigPara[] }
interface Section { path: string; src: string; root: XmlElement; paras: OrigPara[]; secXml: string }
interface Package {
  images: Record<string, string>; imagePaths: Map<string, string>;
  files: Record<string, Uint8Array>; stored: Set<string>; header: Header; sections: Section[]; content: JSONContent;
  warnings: string[]; textWidth: number; maxId: number; fingerprint: string;
  /** Section 0 page size and margins in HWPUNIT, when present. */
  page?: Record<PageField, number>;
  paras: Map<string, OrigPara>; tables: Map<string, OrigTable>; cells: Map<string, OrigCell>;
  /** Object XML plus the run (and hp:t) start/end tags around it, with any namespaces they declared. */
  objects: Map<string, { xml: string; label: string; open: string; close: string }>; labels: Map<string, number>;
}

function unzip(bytes: Uint8Array, scope: 'studio' | 'editor' = 'editor') {
  let problem: HwpxError | undefined;
  let count = 0;
  let total = 0;
  const stored = new Set<string>();
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter(file) {
        count++;
        total += file.originalSize;
        if (file.compression === 0) stored.add(file.name);
        if (!problem && (file.name.startsWith('/') || file.name.includes('\\') || file.name.split('/').includes('..')))
          problem = new HwpxError('UNSAFE_PATH', `안전하지 않은 파일 경로가 들어 있어 열지 않았습니다: ${file.name}`);
        // Studio can round-trip opaque binary attachments larger than an XML
        // part. The aggregate budget still covers every uncompressed byte.
        const largeBinary = scope === 'studio' && /^BinData\/[^/]+\.bin$/i.test(file.name);
        if (!problem && ((!largeBinary && file.originalSize > MAX_ENTRY_BYTES) || total > MAX_TOTAL_BYTES || count > MAX_ENTRIES))
          problem = new HwpxError('TOO_LARGE', '압축을 풀면 너무 커지는 파일이라 열지 않았습니다.');
        return !problem;
      },
    });
  } catch {
    throw problem ?? new HwpxError('INVALID_ZIP', 'HWPX(ZIP) 파일이 손상되었거나 형식이 올바르지 않습니다.');
  }
  if (problem) throw problem;
  return { files, stored };
}

// Repacking recalculates every CRC. Validate the original entries first:
// unzipSync alone can decode damaged data and silently mask that damage.
// Check Studio output only when repairing a header or restoring custom parts.
function verifyExportEntries(bytes: Uint8Array, files: Record<string, Uint8Array>) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const damaged = () => new HwpxError('INVALID_ZIP', '변환한 문서의 압축 데이터가 손상되어 저장을 멈췄습니다.');
  let end = bytes.length - 22;
  const first = Math.max(0, end - 0xffff);
  while (end >= first &&
         (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
  if (end < first) throw damaged();
  const directory = u32(end + 16);
  let offset = directory;
  const names = new Set(Object.keys(files));
  if (u16(end + 10) !== names.size || offset + u32(end + 12) !== end) throw damaged();
  while (offset < end) {
    if (offset + 46 > end || u32(offset) !== 0x02014b50) throw damaged();
    const length = u16(offset + 28);
    const name = strFromU8(bytes.subarray(offset + 46, offset + 46 + length));
    if (!names.delete(name) || files[name].length !== u32(offset + 24)) throw damaged();
    const local = u32(offset + 42);
    const packed = u32(offset + 20);
    if (local + 30 > directory || u32(local) !== 0x04034b50 || u16(local + 26) !== length ||
        local + 30 + length + u16(local + 28) + packed > directory ||
        name !== strFromU8(bytes.subarray(local + 30, local + 30 + length)) ||
        u16(local + 8) !== u16(offset + 10)) throw damaged();
    const entry = new ZipPassThrough(name);
    entry.ondata = () => {};
    entry.push(files[name], true);
    const crc = entry.crc >>> 0;
    // A trailing data descriptor lets the writer defer the local checksum.
    if (crc !== u32(offset + 16)) throw damaged();
    if (!(u16(local + 6) & 8) && (crc !== u32(local + 14) || packed !== u32(local + 18) ||
        files[name].length !== u32(local + 22))) throw damaged();
    offset += 46 + length + u16(offset + 30) + u16(offset + 32);
  }
  if (offset !== end || names.size) throw damaged();
}

const packageList = 'Contents/content.hpf';
function isAttachment(item: XmlElement) {
  if (item.attrs['media-type'] !== 'application/octet-stream') return false;
  const href = item.attrs.href ?? '';
  const binary = /^BinData\/[^/]+$/i;
  return binary.test(href) || binary.test(decodedPartName(href));
}

const customPart = (name: string) => /^(?:Custom|Extensions|Attachments)\//.test(name);

export interface StudioSource {
  original: Uint8Array;
  input: Uint8Array;
  custom: boolean;
}

function decodedPartName(value: string) {
  try { return decodeURIComponent(value.replace(/%(?![\da-f]{2})/gi, '%25')); }
  catch { return value; }
}

// Prefer a literal ZIP entry. Only use URL aliases when they identify one
// entry. In particular, a literal space and "%20" can be two distinct files.
function partLookup(names: Set<string>) {
  const aliases = new Map<string, string | null>();
  for (const name of names) {
    const decoded = decodedPartName(name);
    aliases.set(decoded, aliases.has(decoded) ? null : name);
  }
  return (href: string) => {
    if (names.has(href)) return href;
    const decoded = decodedPartName(href);
    const literal = aliases.get(href), equivalent = aliases.get(decoded);
    if (literal === null || equivalent === null) return null;
    // A ZIP name may itself contain a literal percent escape. Decode each
    // spelling at most once and require every possible match to agree.
    const matches = new Set([literal, equivalent, names.has(decoded) ? decoded : undefined]);
    matches.delete(undefined);
    return matches.size > 1 ? null : matches.values().next().value;
  };
}

// Studio resolves embedded pictures by the literal manifest spelling. Resolve
// escaped names against this archive only. Never follow an external item.
function resolvePictureNames(bytes: Uint8Array, names: Set<string>) {
  const path = 'Contents/content.hpf';
  const parts = unzipSync(bytes, { filter: file => file.name === path && file.originalSize <= 2 * 1024 * 1024 });
  if (!parts[path]) return bytes;
  const src = strFromU8(parts[path]);
  if (!src.includes('%') && !Array.from(names).some(name => name.includes('%'))) return bytes;
  const lookup = partLookup(names);
  const manifest = child(parseXml(src), 'manifest');
  if (!manifest) return bytes;
  let xml = src;
  for (const item of elements(manifest, 'item').reverse()) {
    const { href, isEmbeded } = item.attrs;
    if (!href || names.has(href) ||
        (isEmbeded !== undefined && !['1', 'true'].includes(isEmbeded)) ||
        !item.attrs['media-type']?.startsWith('image/')) continue;
    const decoded = decodedPartName(href);
    if (!/^BinData\/[^/]+$/.test(decoded)) continue;
    const name = lookup(href);
    if (name === null) throw new HwpxError('UNSUPPORTED_EDIT', '이름이 겹치는 그림이 있어 파일을 안전하게 열 수 없습니다.');
    if (!name) continue;
    const end = src.slice(item.start, item.openEnd).endsWith('/>') ? '/>' : '>';
    xml = xml.slice(0, item.start) + '<' + item.name + attrString({ ...item.attrs, href: name }) + end + xml.slice(item.openEnd);
  }
  if (xml === src) return bytes;
  const { files, stored } = unzip(bytes, 'studio');
  verifyExportEntries(bytes, files);
  files[path] = strToU8(xml);
  return zip(files, stored);
}

// Ordinary files need neither a second compressed copy nor a full unzip.
export function studioSource(bytes: Uint8Array): StudioSource | undefined {
  let custom = false;
  const names = new Set<string>();
  try {
    unzipSync(bytes, { filter(file) {
      if (customPart(file.name) || /^BinData\/[^/]+\.bin$/i.test(file.name)) custom = true;
      if (/^BinData\/[^/]+$/.test(file.name)) names.add(file.name);
      return false;
    } });
  } catch { return undefined; }
  if (names.size && !custom) {
    const files = unzipSync(bytes, { filter: f => f.name === packageList && f.originalSize <= MAX_ENTRY_BYTES });
    if (files[packageList]) {
      const manifest = child(readXml(files, packageList).root, 'manifest');
      custom = !!manifest && elements(manifest, 'item').some(isAttachment);
    }
  }
  const input = names.size ? resolvePictureNames(bytes, names) : bytes;
  return custom || input !== bytes ? { original: bytes, input, custom } : undefined;
}

export function prepareStudioExport(raw: Uint8Array, source?: StudioSource): Uint8Array {
  const bytes = completeHwpExport(raw);
  const sameBytes = (a: Uint8Array, b?: Uint8Array) =>
    a.length === b?.length && a.every((value, i) => value === b[i]);
  if (!source) return bytes;
  if (sameBytes(source.input, bytes)) return source.original;
  if (!source.custom) return bytes;
  const original = unzip(source.original, 'studio');
  const { files, stored } = unzip(bytes, 'studio');
  verifyExportEntries(bytes, files);
  const before = readXml(original.files, packageList), after = readXml(files, packageList);
  const from = child(before.root, 'manifest'), to = child(after.root, 'manifest');
  const conflict = () => new HwpxError('UNSUPPORTED_EDIT', '사용자 정의 파일을 안전하게 보존할 수 없어 저장을 멈췄습니다.');
  if (!from || !to || to.closeStart < to.openEnd) throw conflict();
  const originals = elements(from, 'item'), items = elements(to, 'item');
  const attachments = items.filter(isAttachment);
  let additions = '';
  for (const [name, data] of Object.entries(original.files)) {
    if (!customPart(name)) continue;
    if (files[name] && !sameBytes(data, files[name])) throw conflict();
    files[name] = data;
    if (original.stored.has(name)) stored.add(name);
  }
  const ids = new Set<string>(), paths = new Set<string>();
  const used = new Set<XmlElement>();
  const listed = new Set<string>();
  const lookup = partLookup(new Set(Object.keys(original.files)));
  for (const item of originals) {
    const { id, href } = item.attrs;
    if (!href) continue;
    const name = lookup(href);
    if (name === null) throw conflict();
    if (name) listed.add(name);
    const custom = customPart(name ?? decodedPartName(href));
    if (!custom && !isAttachment(item)) continue;
    if (!name || !id || ids.has(id) || paths.has(name)) throw conflict();
    ids.add(id); paths.add(name);
    const data = original.files[name];
    additions += before.src.slice(item.start, item.end);
    const records = items.filter(entry => entry.attrs.id === id || entry.attrs.href === href);
    if (records.length > 1 || used.has(records[0])) throw conflict();
    const exact = records[0]?.attrs.id === id && records[0].attrs.href === href;
    if (exact) {
      if (records[0].attrs['media-type'] !== item.attrs['media-type'] || !sameBytes(data, files[name])) throw conflict();
      // Studio can change attributes even when it retains the ID and path.
      used.add(records[0]);
      continue;
    }
    if (custom) {
      if (records.length) throw conflict();
      continue;
    }
    // An escaped directory separator can make Studio omit the entire
    // attachment. Only restore it directly when there is no replacement.
    if (!/^BinData\//i.test(href) && !attachments.length) {
      if (records.length || Object.keys(files).some(key => /^BinData\//i.test(decodedPartName(key))) ||
          items.some(entry => decodedPartName(entry.attrs.href ?? '') === name)) throw conflict();
      files[name] = data;
      if (original.stored.has(name)) stored.add(name);
      continue;
    }
    // Restore a generated attachment name only for a unique match. Studio
    // may reuse the source ID or path even when the other one changes.
    const matches = attachments.filter(entry => sameBytes(data, files[entry.attrs.href]));
    // Some Studio versions read an escaped href literally and export a
    // single empty placeholder. Never map an unrelated or referenced file.
    const placeholder = !matches.length && name !== href && data.length > 0 && attachments.length === 1 &&
      files[attachments[0].attrs.href]?.length === 0 && originals.filter(isAttachment).length === 1 &&
      !Object.keys(original.files).some(key => key !== name && /^BinData\/[^/]+\.bin$/i.test(key));
    if (placeholder) matches.push(attachments[0]);
    if (matches.length !== 1 || used.has(matches[0]) || (records.length && records[0] !== matches[0])) throw conflict();
    const match = matches[0], old = match.attrs;
    if (name !== old.href && files[name]) throw conflict();
    const outside = after.src.slice(0, match.start) + after.src.slice(match.end);
    const refers = (xml: string) => ((placeholder || old.id !== id) &&
      (xml.includes('"' + old.id + '"') || xml.includes("'" + old.id + "'"))) ||
      ((placeholder || old.href !== name) && xml.includes(old.href));
    if (!old.id || refers(outside) || Object.entries(files).some(([key, value]) =>
      /^Contents\/.*\.xml$/.test(key) && refers(strFromU8(value)))) throw conflict();
    used.add(match);
    files[name] = data;
    if (old.href !== name) delete files[old.href];
    if (original.stored.has(name)) stored.add(name);
  }
  // Keep the custom records together in the original order with their original attributes.
  const edits = Array.from(used, item => ({ start: item.start, end: item.end, text: '' }));
  // Restore unlisted data only after the editor's temporary imageN.bin
  // names have been put back. Never revive an object removed from the manifest.
  for (const [name, data] of Object.entries(original.files)) {
    if (!/^BinData\/[^/]+\.bin$/i.test(name) || listed.has(name)) continue;
    if (files[name] && !sameBytes(data, files[name])) throw conflict();
    files[name] = data;
    if (original.stored.has(name)) stored.add(name);
  }
  // The editor owns section order. Reinsert only omitted custom links,
  // before the next surviving spine entry, without reviving deleted sections.
  const spine = child(before.root, 'spine'), target = child(after.root, 'spine');
  if (spine) {
    const links = elements(spine, 'itemref');
    const preserved = links.filter(link => ids.has(link.attrs.idref));
    if (preserved.length) {
      if (!target || target.closeStart < target.openEnd) throw conflict();
      const output = elements(target, 'itemref');
      const present = output.filter(link => ids.has(link.attrs.idref));
      if (present.length) {
        if (present.length !== preserved.length ||
            present.some((link, i) => attrString(link.attrs) !== attrString(preserved[i].attrs))) throw conflict();
      } else {
        const positions = new Map(output.map(link => [link.attrs.idref, link.start]));
        let anchor = target.closeStart;
        for (const link of links.reverse()) {
          const id = link.attrs.idref;
          if (!ids.has(id)) { anchor = positions.get(id) ?? anchor; continue; }
          edits.push({ start: anchor, end: anchor, text: before.src.slice(link.start, link.end) });
        }
      }
    }
  }
  edits.push({ start: to.closeStart, end: to.closeStart, text: additions });
  let manifest = after.src;
  for (const edit of edits.sort((a, b) => b.start - a.start))
    manifest = manifest.slice(0, edit.start) + edit.text + manifest.slice(edit.end);
  if (unboundPrefix(parseXml(manifest))) throw conflict();
  files[packageList] = strToU8(manifest);
  return zip(files, stored);
}

// Minimal HWP5 imports can have no DocInfo definitions. Studio then emits
// runs referencing character shape 0, but cannot resave its own empty list.
// Only normalize Studio exports and unprotected copies from earlier versions.
export function completeHwpExport(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return bytes;
  const empty = /^<hh:refList[\t\r\n ]*(?:\/>|>[\t\r\n ]*<\/hh:refList[\t\r\n ]*>)$/;
  let hwp5 = false;
  let header: string;
  try {
    // Read only a small header. Most snapshots need no repacking.
    const parts = unzipSync(bytes, { filter(file) {
      if (file.name === 'META-INF/rhwp-hwp5-origin') hwp5 = true;
      return file.name === HEADER && file.originalSize <= 8192;
    } });
    if (!hwp5 || !parts[HEADER]) return bytes;
    header = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(parts[HEADER]);
  } catch { return bytes; }
  if (!header.includes('<hh:refList')) return bytes;
  let root: XmlElement;
  try { root = parseXml(header); } catch { return bytes; }
  const lists = elements(root, 'refList');
  if (root.name !== 'hh:head' || lists.length !== 1 || !empty.test(header.slice(lists[0].start, lists[0].end))) return bytes;
  const { files, stored } = unzip(bytes, 'studio');
  verifyExportEntries(bytes, files);
  files[HEADER] = strToU8(header.slice(0, lists[0].start) + '<hh:refList><hh:charProperties itemCnt="1">'
    + '<hh:charPr id="0" height="1000" textColor="#000000"/></hh:charProperties></hh:refList>' + header.slice(lists[0].end));
  return zip(files, stored);
}

/** Ids carry this so ids pasted from another document never match this one (FNV-1a, 32 bit). */
function fingerprint(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes[i], 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function readXml(files: Record<string, Uint8Array>, path: string) {
  const src = strFromU8(files[path]);
  try {
    return { src, root: parseXml(src) };
  } catch (error) {
    throw new HwpxError('INVALID_XML', `${path}의 XML을 읽을 수 없습니다: ${(error as Error).message}`);
  }
}

function load(bytes: Uint8Array): Package {
  const { files, stored } = unzip(bytes);
  if (!files.mimetype || strFromU8(files.mimetype).trim() !== MIMETYPE || !files[HEADER])
    throw new HwpxError('NOT_HWPX', 'HWPX 문서가 아닙니다. (.hwp 바이너리 문서는 아직 지원하지 않습니다.)');
  const manifest = files['META-INF/manifest.xml'];
  if (manifest && /encryption-data/i.test(strFromU8(manifest)))
    throw new HwpxError('ENCRYPTED', '암호가 걸린 문서는 열 수 없습니다.');
  const sectionPaths = Object.keys(files).filter(p => SECTION.test(p))
    .sort((a, b) => Number(SECTION.exec(a)![1]) - Number(SECTION.exec(b)![1]));
  if (!sectionPaths.length) throw new HwpxError('NOT_HWPX', '본문(section) XML이 없는 HWPX 문서입니다.');

  const header = readXml(files, HEADER);
  const prefix = `${fingerprint(bytes)}:`;
  const pkg: Package = {
    images: Object.create(null), imagePaths: new Map(),
    files, stored, header: new Header(header.src, header.root, prefix), sections: [], content: { type: 'doc' }, warnings: [],
    textWidth: 42520, maxId: 0, fingerprint: prefix, paras: new Map(), tables: new Map(), cells: new Map(), objects: new Map(), labels: new Map(),
  };
  if (files['Contents/content.hpf']) {
    const manifest = readXml(files, 'Contents/content.hpf').root;
    const items = descendant(manifest, 'manifest');
    for (const item of items ? elements(items, 'item') : []) {
      const path = item.attrs.href;
      // Embedded raster only. External URLs and paths outside BinData are never fetched.
      if (path && /^BinData\/[^/]+$/.test(path) && !path.includes('..') && files[path]) pkg.imagePaths.set(item.attrs.id, path);
    }
  }
  const reader = new Reader(pkg);
  pkg.sections = sectionPaths.map((path, s) => {
    const { src, root } = readXml(files, path);
    const paras = reader.blocks(elements(root, 'p'), `${pkg.fingerprint}s${s}.`, src, true);
    return { path, src, root, paras, secXml: paras[0]?.secXml ?? '' };
  });
  const nodes = pkg.sections.flatMap(s => s.paras.flatMap(p => p.group));
  pkg.content = { type: 'doc', content: nodes.length ? nodes : [{ type: 'paragraph' }] };
  pkg.page = readPage(pkg.sections[0].secXml);
  pkg.content.attrs = {
    ...(pkg.page ? { pageSettings: pageMm(pkg.page) } : {}),
    hwpxDefaultStyle: { fontFamily: pkg.header.def.font, fontSize: pkg.header.def.height / 100, color: pkg.header.def.color, fontSpace: ['1', 'true'].includes(pkg.header.def.el.attrs.useFontSpace) },
    hwpxStyles: pkg.header.sourceStyles(),
    hwpxSections: pkg.sections.map((section, i) => {
      const page = readPage(section.secXml);
      return { id: `s${i}`, ...(page ? { pageSettings: pageMm(page) } : {}), defaultTabStop: sectionTabStop(section.secXml) };
    }),
  };
  if (pkg.page) pkg.textWidth = pkg.page.width - pkg.page.marginLeft - pkg.page.marginRight;
  if (pkg.labels.size) {
    const list = [...pkg.labels].map(([label, n]) => `${label} ${n}개`).join(', ');
    pkg.warnings.push(`편집할 수 없는 개체(${list})는 화면에 표시만 하고, 저장할 때 원래 내용 그대로 보존합니다.`);
  }
  return pkg;
}

// ---------------------------------------------------------------- page settings (section 0)

type PageField = 'width' | 'height' | 'marginTop' | 'marginBottom' | 'marginLeft' | 'marginRight' | 'header' | 'footer' | 'gutter';
const PAGE_FIELDS: Record<PageField, ['pagePr' | 'margin', string]> = {
  width: ['pagePr', 'width'], height: ['pagePr', 'height'],
  marginTop: ['margin', 'top'], marginBottom: ['margin', 'bottom'], marginLeft: ['margin', 'left'], marginRight: ['margin', 'right'],
  header: ['margin', 'header'], footer: ['margin', 'footer'], gutter: ['margin', 'gutter'],
};
const toMm = (hwp: number) => Math.round(hwp * 25.4 / 72) / 100; // HWPUNIT (1/7200 inch) -> mm, 0.01 mm
const toHwp = (mm: number) => Math.round(mm * 7200 / 25.4);
const pageMm = (page: Record<PageField, number>) => Object.fromEntries(Object.entries(page).map(([k, v]) => [k, toMm(v)]));
function sectionTabStop(xml: string): number {
  const sec = xml && descendant(parseXml(`<x>${xml}</x>`), 'secPr');
  const interval = Number(sec && sec.attrs.tabStopVal);
  return interval > 0 ? interval / 100 : 40;
}
function descendant(el: XmlElement, name: string): XmlElement | undefined {
  for (const c of elements(el)) { if (localName(c.name) === name) return c; const d = descendant(c, name); if (d) return d; }
  return undefined;
}
function pageParts(root: XmlElement) {
  const pagePr = descendant(root, 'pagePr');
  return { pagePr, margin: pagePr && child(pagePr, 'margin') };
}
/** NARROWLY pages are shown turned: the editor sees the displayed width/height, the file keeps its own convention. */
const turned = (pagePr: XmlElement | undefined) => pagePr?.attrs.landscape === 'NARROWLY';
const sizeAttr = (field: PageField, swap: boolean) => swap && (field === 'width' || field === 'height') ? (field === 'width' ? 'height' : 'width') : PAGE_FIELDS[field][1];
function readPage(secXml: string): Record<PageField, number> | undefined {
  if (!secXml) return undefined;
  const parts = pageParts(parseXml(`<x>${secXml}</x>`));
  const swap = turned(parts.pagePr);
  const values = (Object.keys(PAGE_FIELDS) as PageField[]).map(field => [field, Number(parts[PAGE_FIELDS[field][0]]?.attrs[sizeAttr(field, swap)])] as const);
  return values.every(([, v]) => Number.isFinite(v)) ? Object.fromEntries(values) as Record<PageField, number> : undefined;
}
/** Changed fields in HWPUNIT, or undefined when nothing changed. Impossible values are refused, not clamped. */
function pageChanges(value: unknown, page: Record<PageField, number> | undefined): Partial<Record<PageField, number>> | undefined {
  if (!page || !value || typeof value !== 'object') return undefined;
  const changes: Partial<Record<PageField, number>> = {};
  for (const field of Object.keys(PAGE_FIELDS) as PageField[]) {
    const raw = (value as Record<string, unknown>)[field];
    if (raw === undefined || raw === null) continue;
    const mm = finite(raw);
    if (mm === undefined || mm < 0) throw new HwpxError('UNSUPPORTED_EDIT', `편집 용지 값이 올바르지 않습니다 (${field}). 0 이상의 mm 값을 입력해 주세요.`);
    if (Math.abs(mm - toMm(page[field])) > 0.001) changes[field] = toHwp(mm);
  }
  if (!Object.keys(changes).length) return undefined;
  const v = { ...page, ...changes };
  if (v.width <= 0 || v.height <= 0 || v.marginLeft + v.marginRight >= v.width || v.marginTop + v.marginBottom >= v.height)
    throw new HwpxError('UNSUPPORTED_EDIT', '편집 용지의 여백이 용지보다 큽니다. 여백이나 용지 크기를 줄여 주세요.');
  return changes;
}
/** Rewrites only the changed attributes of section 0's first pagePr / margin. */
function writePage(xml: string, changes: Partial<Record<PageField, number>>): string {
  const { pagePr, margin } = pageParts(parseXml(xml));
  const swap = turned(pagePr);
  const edits: { start: number; end: number; text: string }[] = [];
  for (const [part, el] of [['pagePr', pagePr], ['margin', margin]] as const) {
    if (!el) continue;
    const attrs = { ...el.attrs };
    for (const [field, value] of Object.entries(changes)) if (PAGE_FIELDS[field as PageField][0] === part) attrs[sizeAttr(field as PageField, swap)] = String(value);
    if (attrString(attrs) === attrString(el.attrs)) continue;
    const selfClosing = el.openEnd === el.end;
    edits.push({ start: el.start, end: el.openEnd, text: selfClosing ? `<${el.name}${attrString(attrs)}/>` : startTag(el, attrs) });
  }
  for (const e of edits.sort((a, b) => b.start - a.start)) xml = xml.slice(0, e.start) + e.text + xml.slice(e.end);
  return xml;
}

const LABELS: Record<string, string> = {
  pic: '그림', equation: '수식', rect: '도형', ellipse: '도형', line: '도형', arc: '도형', polygon: '도형', curve: '도형',
  connectLine: '도형', container: '묶음 개체', ole: 'OLE 개체', chart: '차트', textart: '글맵시', video: '동영상',
  header: '머리말', footer: '꼬리말', footNote: '각주', endNote: '미주', bookmark: '책갈피', fieldEnd: '필드 끝',
  pageNum: '쪽 번호', autoNum: '자동 번호', newNum: '새 번호', pageHiding: '감추기', pageNumCtrl: '쪽 번호 제어',
  indexmark: '찾아보기 표시', hiddenComment: '숨은 설명', compose: '글자 겹침', dutmal: '덧말', tbl: '표',
  colPr: '단 설정', secPr: '구역 설정', titleMark: '차례 표시', fwSpace: '고정폭 빈칸', nbSpace: '묶음 빈칸',
  hyphen: '하이픈', insertBegin: '변경 추적', insertEnd: '변경 추적', deleteBegin: '변경 추적', deleteEnd: '변경 추적',
};
const FIELDS: Record<string, string> = { CLICK_HERE: '누름틀', HYPERLINK: '하이퍼링크' };
function labelOf(el: XmlElement): string {
  const inner = localName(el.name) === 'ctrl' ? elements(el)[0] ?? el : el;
  const name = localName(inner.name);
  if (name === 'fieldBegin') return FIELDS[inner.attrs.type] ?? '필드';
  return LABELS[name] ?? `개체(${name})`;
}

class Reader {
  private tabStop = 40;
  constructor(private pkg: Package) {}

  /** `section`: only a section's first paragraph holds its (hidden, always-kept) definition. */
  blocks(ps: XmlElement[], prefix: string, src: string, section = false): OrigPara[] {
    if (section) {
      const sec = ps[0] && descendant(ps[0], 'secPr');
      this.tabStop = sec ? sectionTabStop(src.slice(sec.start, sec.end)) : 40;
    }
    return ps.map((p, k) => this.paragraph(p, `${prefix}p${k}`, src, section && k === 0));
  }

  private paragraph(p: XmlElement, id: string, src: string, first: boolean): OrigPara {
    const { pkg } = this;
    const inline: JSONContent[] = [];
    const tables: OrigTable[] = [];
    const charIds: string[] = [];
    let secXml = '', extras = '', objects = 0;
    let pen: string | undefined; // open markpen (highlight) colour; spans runs within the paragraph
    const tabs: string[] = [];
    let text = '';
    pkg.maxId = Math.max(pkg.maxId, Number(p.attrs.id) || 0);
    for (const run of elements(p)) {
      const kind = localName(run.name);
      if (kind === 'linesegarray') continue; // layout cache; recalculated by readers
      if (kind !== 'run') { extras += src.slice(run.start, run.end); continue; }
      const charPr = run.attrs.charPrIDRef ?? '0';
      if (!charIds.includes(charPr)) charIds.push(charPr);
      let marks = pkg.header.marksOf(charPr, tables.length);

      const object = (el: XmlElement, t?: XmlElement): JSONContent => {
        const ref = `${id}.o${objects++}`;
        const label = labelOf(el);
        pkg.objects.set(ref, {
          xml: src.slice(el.start, el.end), label,
          open: `<${run.name}${attrString({ ...namespaces(p), ...run.attrs })}>` + (t ? startTag(t) : ''),
          close: (t ? `</${t.name}>` : '') + `</${run.name}>`,
        });
        pkg.labels.set(label, (pkg.labels.get(label) ?? 0) + 1);
        return { type: 'hwpxObject', attrs: { hwpxRef: ref, label, ...this.picture(el) } };
      };
      for (const item of elements(run)) {
        const name = localName(item.name);
        if (first && (name === 'secPr' || (name === 'ctrl' && elements(item).length > 0 && elements(item).every(c => localName(c.name) === 'colPr')))) {
          secXml += src.slice(item.start, item.end);
        } else if (name === 't') {
          for (const c of item.children) {
            const own = pen ? [...marks!, { type: 'highlight', attrs: { color: pen } }] : marks;
            if (!isElement(c)) { pushText(inline, c.text, own); text += c.text; }
            else if (localName(c.name) === 'markpenBegin') pen = c.attrs.color || '#FFFF00';
            else if (localName(c.name) === 'markpenEnd') pen = undefined;
            else if (localName(c.name) === 'tab') { pushText(inline, '\t', own); tabs.push(src.slice(c.start, c.end)); text += '\t'; }
            else if (localName(c.name) === 'lineBreak') { inline.push({ type: 'hardBreak' }); text += '\n'; }
            else { inline.push(object(c, item)); text += OBJECT_CHAR; }
          }
        } else if (name === 'tbl') {
          tables.push(this.table(item, `${id}.t${tables.length}`, { ...namespaces(p), ...run.attrs }, src));
          // Tables become separate blocks. Keep the text on either side
          // distinct even when both sides are in the same source run.
          marks = pkg.header.marksOf(charPr, tables.length);
        } else {
          inline.push(object(item));
          text += OBJECT_CHAR;
        }
      }
    }
    const paragraph: JSONContent = { type: 'paragraph', attrs: { hwpxId: id, hwpxTabStop: this.tabStop, hwpxStyleId: p.attrs.styleIDRef ?? '0', hwpxStyleParaPrId: p.attrs.paraPrIDRef ?? '0', pageBreakBefore: p.attrs.pageBreak === '1', ...pkg.header.paragraphAttrs(p.attrs.paraPrIDRef) }, ...(inline.length ? { content: inline } : {}) };
    const tableOnly = !inline.length && tables.length > 0;
    const group = tableOnly ? tables.map(t => t.node) : [paragraph, ...tables.map(t => t.node)];
    const orig: OrigPara = {
      id, el: p, xml: src.slice(p.start, p.end), group, secXml, extras, tableOnly,
      baseChar: charIds[0] ?? pkg.header.def.id, charIds, tabs, text,
    };
    for (const t of tables) t.host = orig;
    pkg.paras.set(id, orig);
    return orig;
  }

  private picture(el: XmlElement): Record<string, string | number> {
    if (localName(el.name) !== 'pic') return {};
    const id = descendant(el, 'img')?.attrs.binaryItemIDRef;
    const path = id && this.pkg.imagePaths.get(id);
    if (!path) return {};
    const bytes = this.pkg.files[path];
    // A render limit leaves oversized/unsupported objects intact as labelled placeholders.
    if (bytes.length > 10 * 1024 * 1024) return {};
    const signature = Array.from(bytes.slice(0, 12)).map(b => b.toString(16).padStart(2, '0')).join('');
    const mime = signature.startsWith('89504e470d0a1a0a') ? 'image/png'
      : signature.startsWith('ffd8ff') ? 'image/jpeg'
      : signature.startsWith('474946383761') || signature.startsWith('474946383961') ? 'image/gif'
      : signature.startsWith('424d') ? 'image/bmp'
      : signature.startsWith('52494646') && signature.slice(16) === '57454250' ? 'image/webp' : undefined;
    if (!mime) return {};
    const key = `${this.pkg.fingerprint}${id}`;
    this.pkg.images[key] ??= `data:${mime};base64,${btoa(strFromU8(bytes, true))}`;
    const size = child(el, 'sz') ?? child(el, 'curSz') ?? child(el, 'orgSz');
    const width = Number(size?.attrs.width) / 75, height = Number(size?.attrs.height) / 75;
    return { imageKey: key, ...(width > 0 && width < 10000 && height > 0 && height < 10000 ? { imageWidth: width, imageHeight: height } : {}) };
  }

  private table(el: XmlElement, id: string, runAttrs: Record<string, string>, src: string): OrigTable {
    const { pkg } = this;
    pkg.maxId = Math.max(pkg.maxId, Number(el.attrs.id) || 0);
    const widths: number[] = [], heights: number[] = [];
    let firstCellParas: OrigPara[] = [];
    const content = elements(el, 'tr').map((tr, r) => ({
      type: 'tableRow',
      content: elements(tr, 'tc').map((tc, c) => {
        const prefix = `${id}.r${r}c${c}.`;
        const sub = child(tc, 'subList');
        const paras = this.blocks(sub ? elements(sub, 'p') : [], prefix, src);
        if (!firstCellParas.length) firstCellParas = paras;
        const addr = child(tc, 'cellAddr')?.attrs ?? {}, span = child(tc, 'cellSpan')?.attrs ?? {}, size = child(tc, 'cellSz')?.attrs;
        const cs = Number(span.colSpan) || 1, rs = Number(span.rowSpan) || 1;
        const ca = Number(addr.colAddr ?? c), ra = Number(addr.rowAddr ?? r);
        if (size && cs === 1) widths[ca] ??= Number(size.width) || 0;
        if (size && rs === 1) heights[ra] ??= Number(size.height) || 0;
        const blocks = paras.flatMap(p => p.group);
        const node: JSONContent = {
          type: tc.attrs.header === '1' ? 'tableHeader' : 'tableCell',
          attrs: { colspan: cs, rowspan: rs, hwpxCellLayout: {
            width: (Number(size?.width) || 0) / 75, height: (Number(size?.height) || 0) / 75,
            ...Object.fromEntries(['Top', 'Right', 'Bottom', 'Left'].map(side => [`padding${side}`, Number(child(tc, tc.attrs.hasMargin === '1' ? 'cellMargin' : '__none')?.attrs[side.toLowerCase()] ?? child(el, 'inMargin')?.attrs[side.toLowerCase()] ?? 0) / 75])),
            verticalAlign: ({ TOP: 'top', CENTER: 'middle', BOTTOM: 'bottom' } as Record<string, string>)[sub?.attrs.vertAlign ?? 'TOP'] ?? 'top',
            ...pkg.header.cellBorders(tc.attrs.borderFillIDRef ?? el.attrs.borderFillIDRef),
          } },
          content: blocks.length ? blocks : [{ type: 'paragraph' }],
        };
        pkg.cells.set(prefix, { el: tc, src, node, row: r, r: ra, c: ca, cs, rs, paras });
        return node;
      }),
    }));
    const node: JSONContent = { type: 'table', attrs: { hwpxId: id, hwpxTableLayout: {
      ...(pkg.header.cellBorders(el.attrs.borderFillIDRef).backgroundColor ? { backgroundColor: pkg.header.cellBorders(el.attrs.borderFillIDRef).backgroundColor } : {}),
      width: (Number(child(el, 'sz')?.attrs.width) || 0) / 75, cellSpacing: (Number(el.attrs.cellSpacing) || 0) / 75,
      ...Object.fromEntries(['Top', 'Right', 'Bottom', 'Left'].map(side => [`margin${side}`, (Number(child(el, 'outMargin')?.attrs[side.toLowerCase()]) || 0) / 75])),
    } }, content };
    const table: OrigTable = {
      id, el, src, xml: src.slice(el.start, el.end), node, runAttrs, widths, heights, rows: elements(el, 'tr'),
      firstTc: elements(el, 'tr').flatMap(tr => elements(tr, 'tc'))[0], firstCellParas,
    };
    pkg.tables.set(id, table);
    return table;
  }
}

const namespaces = (el: XmlElement) => Object.fromEntries(Object.entries(el.attrs).filter(([k]) => k === 'xmlns' || k.startsWith('xmlns:')));

function pushText(inline: JSONContent[], text: string, marks?: JSONContent['marks']) {
  if (!text) return;
  const last = inline.at(-1);
  if (last?.type === 'text' && JSON.stringify(last.marks) === JSON.stringify(marks)) last.text += text;
  else inline.push(marks ? { type: 'text', text, marks } : { type: 'text', text });
}

// ---------------------------------------------------------------- header shapes

interface CharShape { id: string; el: XmlElement; xml: string; key: string; rest: string; bold: boolean; italic: boolean; underline: boolean; strike: boolean; height: number; color: string; font: string; shade: string }
interface ParaShape { id: string; el: XmlElement; xml: string; horizontal: string; spacing: number | null; spacingType: LineSpacingType | null; margins: Record<MarginKey, number | null> }
type MarginKey = 'intent' | 'left' | 'right' | 'prev' | 'next';
/** Editor paragraph margin/indent attribute (points) -> paraPr margin child. */
export const PARAGRAPH_FORMAT = { textIndent: 'intent', marginLeft: 'left', marginRight: 'right', spaceBefore: 'prev', spaceAfter: 'next' } as const;
const MARGIN_KEYS = Object.values(PARAGRAPH_FORMAT);
const UNIT_CHAR_NS = 'http://www.hancom.co.kr/hwpml/2016/HwpUnitChar';
const PARAGRAPH_NS = 'http://www.hancom.co.kr/hwpml/2011/paragraph';
/** Elements below `el` with their nearest hp:case / hp:default ancestor. */
function branches(el: XmlElement, name: string, inCase = false, out: { el: XmlElement; inCase: boolean }[] = []) {
  for (const c of elements(el)) {
    if (localName(c.name) === name) out.push({ el: c, inCase });
    else branches(c, name, inCase || localName(c.name) === 'case', out);
  }
  return out;
}
const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : undefined;
type Want = Pick<CharShape, 'bold' | 'italic' | 'underline' | 'strike' | 'height' | 'color' | 'font' | 'shade'>;

const ALIGN_TO_EDITOR: Record<string, string> = { LEFT: 'left', CENTER: 'center', RIGHT: 'right', JUSTIFY: 'justify', DISTRIBUTE: 'justify', DISTRIBUTE_SPACE: 'justify' };
const EDITOR_TO_ALIGN: Record<string, string> = { left: 'LEFT', center: 'CENTER', right: 'RIGHT', justify: 'JUSTIFY' };
const keyOf = (w: Want) => JSON.stringify([w.bold, w.italic, w.underline, w.strike, w.height, w.color, w.font, w.shade]);
const omit = (attrs: Record<string, string>, ...keys: string[]) => Object.fromEntries(Object.entries(attrs).filter(([k]) => !keys.includes(k)));
const kids = (el: XmlElement | undefined, name?: string) => el ? elements(el, name) : [];
const prefixOf = (name: string) => name.includes(':') ? name.slice(0, name.indexOf(':') + 1) : '';

class Header {

  readonly chars = new Map<string, CharShape>();
  readonly paras = new Map<string, ParaShape>();
  readonly def: CharShape;
  readonly styles: { id: string; name: string }[];
  private styleRefs = new Map<string, { type: string; paragraph: string; character: string }>();
  get fonts(): string[] { return [...new Set(this.faces.get('HANGUL')?.byId.values())]; }
  private faces = new Map<string, { el: XmlElement; byId: Map<string, string>; added: string[] }>();
  private added = { charProperties: [] as string[], paraProperties: [] as string[], borderFills: [] as string[] };
  private refList?: XmlElement;
  private tableFill?: string;

  private rootAttrs: Record<string, string>;
  constructor(private src: string, root: XmlElement, private fingerprint: string) {
    this.rootAttrs = root.attrs;
    this.refList = child(root, 'refList');
    for (const face of kids(child(this.refList ?? root, 'fontfaces'), 'fontface'))
      this.faces.set(face.attrs.lang, { el: face, byId: new Map(kids(face, 'font').map(f => [f.attrs.id, f.attrs.face])), added: [] });
    for (const el of kids(child(this.refList ?? root, 'charProperties'), 'charPr')) this.addChar(src.slice(el.start, el.end));
    for (const el of kids(child(this.refList ?? root, 'paraProperties'), 'paraPr')) this.addPara(src.slice(el.start, el.end));
    const style = kids(child(this.refList ?? root, 'styles'), 'style').find(s => s.attrs.id === '0');
    this.styles = kids(child(this.refList ?? root, 'styles'), 'style').map(s => {
      this.styleRefs.set(s.attrs.id, { type: s.attrs.type ?? 'PARA', paragraph: s.attrs.paraPrIDRef, character: s.attrs.charPrIDRef });
      return { id: s.attrs.id, name: s.attrs.name || s.attrs.engName || s.attrs.id };
    });
    this.def = this.chars.get(style?.attrs.charPrIDRef ?? '0') ?? this.chars.values().next().value
      ?? this.addChar('<hh:charPr id="0" height="1000" textColor="#000000"/>');
  }

  /** Only original, applicable paragraph styles: no synthetic names or guessed references. */
  sourceStyles(): SourceStyle[] {
    return this.styles.flatMap(style => {
      const refs = this.styleRefs.get(style.id)!;
      if (refs.type !== 'PARA' || !this.paras.has(refs.paragraph) || !this.chars.has(refs.character)) return [];
      return [{ ...style, paragraph: { ...this.paragraphAttrs(refs.paragraph), hwpxStyleParaPrId: refs.paragraph }, marks: this.marksOf(refs.character)! }];
    });
  }

  selectedStyle(id: string) {
    const refs = this.styleRefs.get(id);
    if (!refs || refs.type !== 'PARA' || !this.paras.has(refs.paragraph) || !this.chars.has(refs.character))
      throw new HwpxError('UNSUPPORTED_EDIT', `원본의 문단 스타일(${id})이나 연결된 모양을 찾을 수 없어 저장을 멈췄습니다.`);
    return refs;
  }

  private addChar(xml: string): CharShape {
    const el = parseXml(xml);
    const underline = child(el, 'underline'), strike = child(el, 'strikeout');
    const fontRef = child(el, 'fontRef')?.attrs.hangul;
    const shape: CharShape = {
      id: el.attrs.id, el, xml, key: '',
      bold: !!child(el, 'bold'), italic: !!child(el, 'italic'),
      underline: !!underline && (underline.attrs.type ?? 'NONE') !== 'NONE',
      strike: !!strike && (strike.attrs.shape ?? 'NONE') !== 'NONE',
      height: Number(el.attrs.height) || 1000,
      color: (el.attrs.textColor ?? '#000000').toUpperCase(),
      font: (fontRef !== undefined && this.faces.get('HANGUL')?.byId.get(fontRef)) || '',
      shade: parseColor(el.attrs.shadeColor) ?? 'NONE',
      rest: attrString(omit(el.attrs, 'id', 'height', 'textColor', 'shadeColor')) + elements(el).map(c => {
        const name = localName(c.name);
        if (name === 'bold' || name === 'italic' || name === 'fontRef') return '';
        if (name === 'underline') return attrString(omit(c.attrs, 'type'));
        if (name === 'strikeout') return attrString(omit(c.attrs, 'shape'));
        return xml.slice(c.start, c.end);
      }).join('|'),
    };
    shape.key = keyOf(shape);
    this.chars.set(shape.id, shape);
    return shape;
  }

  private addPara(xml: string): ParaShape {
    const el = parseXml(xml);
    const align = child(el, 'align');
    // The word processor writes margins twice: hp:case (1pt = 100) for current readers, hp:default (1pt = 200) for old ones.
    const margins = branches(el, 'margin'), spacings = branches(el, 'lineSpacing');
    const margin = margins.find(m => m.inCase) ?? margins[0];
    const spacing = (spacings.find(m => m.inCase) ?? spacings[0])?.el;
    const spacingType = spacing?.attrs.type ?? 'PERCENT';
    const spacingValue = Number(spacing?.attrs.value);
    const supportedSpacing = !!spacing && isLineSpacingType(spacingType) && Number.isInteger(spacingValue) && spacingValue >= 0
      && (spacingType === 'PERCENT' ? spacingValue <= 500 : (spacing.attrs.unit ?? 'HWPUNIT') === 'HWPUNIT');
    const shape: ParaShape = {
      id: el.attrs.id, el, xml, horizontal: align?.attrs.horizontal ?? '',
      spacing: supportedSpacing ? spacingValue / (spacingType === 'PERCENT' ? 1 : 100) : null,
      spacingType: supportedSpacing ? spacingType as LineSpacingType : null,
      margins: Object.fromEntries(MARGIN_KEYS.map(key => {
        const value = margin && child(margin.el, key);
        const ok = value && (value.attrs.unit ?? 'HWPUNIT') === 'HWPUNIT' && Number.isFinite(Number(value.attrs.value));
        return [key, ok ? Number(value.attrs.value) / (margin.inCase ? 100 : 200) : null];
      })) as Record<MarginKey, number | null>,
    };
    this.paras.set(shape.id, shape);
    return shape;
  }

  /** Paragraph attrs: spacing is % for PERCENT, points otherwise; margins are points. */
  paragraphAttrs(paraPr: string | undefined): Record<string, string | number> {
    const p = this.paras.get(paraPr ?? '0');
    if (!p) return {};
    const out: Record<string, string | number> = {};
    if (ALIGN_TO_EDITOR[p.horizontal]) out.textAlign = ALIGN_TO_EDITOR[p.horizontal];
    if (p.spacing !== null) { out.lineSpacing = p.spacing; out.lineSpacingType = p.spacingType!; }
    for (const [attr, key] of Object.entries(PARAGRAPH_FORMAT)) if (p.margins[key] !== null) out[attr] = p.margins[key]!;
    return out;
  }

  marksOf(charPr: string, tableSegment = 0): JSONContent['marks'] {
    const c = this.chars.get(charPr) ?? this.def;
    const marks: NonNullable<JSONContent['marks']> = [];
    for (const type of ['bold', 'italic', 'underline', 'strike'] as const) if (c[type]) marks.push({ type });
    const style: Record<string, string> = {};
    if (c.height !== this.def.height) style.fontSize = `${+(c.height / 100).toFixed(2)}pt`;
    if (c.font && c.font !== this.def.font) style.fontFamily = c.font;
    if (c.color !== this.def.color) style.color = c.color;
    // Shade is absolute (no mark = no shade), so a shaded default shape still shows and can be cleared.
    if (c.shade !== 'NONE') style.backgroundColor = c.shade;
    if (Object.keys(style).length) marks.push({ type: 'textStyle', attrs: style });
    // Invisible: lets the text keep its own shape (letter spacing, width ratio, ...) through editing.
    marks.push({ type: 'hwpxChar', attrs: {
      ref: this.fingerprint + c.id, fontSpace: ['1', 'true'].includes(c.el.attrs.useFontSpace),
      ...(tableSegment ? { tableSegment } : {}),
    } });
    return marks;
  }

  /**
   * Character shape id for a mark set: the text's own original shape (hwpxChar) when the visible format still matches,
   * otherwise shapes this paragraph used, then any equal shape, else a clone of the text's own (or the base) shape.
   */
  charPrFor(marks: JSONContent['marks'], candidates: string[], baseId: string): string {
    const types = new Set((marks ?? []).map(m => m.type));
    const style = (marks ?? []).find(m => m.type === 'textStyle')?.attrs ?? {};
    const want: Want = {
      bold: types.has('bold'), italic: types.has('italic'), underline: types.has('underline'), strike: types.has('strike'),
      height: parseSize(style.fontSize) ?? this.def.height,
      color: parseColor(style.color) ?? this.def.color,
      font: parseFont(style.fontFamily) ?? this.def.font,
      shade: parseColor(style.backgroundColor) ?? 'NONE',
    };
    const key = keyOf(want);
    const ref = (marks ?? []).find(m => m.type === 'hwpxChar')?.attrs?.ref;
    const own = typeof ref === 'string' && ref.startsWith(this.fingerprint) ? this.chars.get(ref.slice(this.fingerprint.length)) : undefined;
    if (own?.key === key) return own.id;
    if (!own) for (const id of candidates) if (this.chars.get(id)?.key === key) return id;
    const base = own ?? this.chars.get(baseId) ?? this.def;
    if (base.key === key) return base.id;
    for (const c of this.chars.values()) if (c.key === key && c.rest === base.rest) return c.id;
    return this.cloneChar(base, want);
  }

  private cloneChar(base: CharShape, want: Want): string {
    const id = String(Math.max(-1, ...[...this.chars.keys()].map(Number).filter(Number.isFinite)) + 1);
    const p = prefixOf(base.el.name);
    const out: string[] = [];
    let inserted = false;
    const insert = () => {
      if (inserted) return;
      inserted = true;
      if (want.italic) out.push(`<${p}italic/>`);
      if (want.bold) out.push(`<${p}bold/>`);
      if (want.underline && !child(base.el, 'underline')) out.push(`<${p}underline type="BOTTOM" shape="SOLID" color="#000000"/>`);
      if (want.strike && !child(base.el, 'strikeout')) out.push(`<${p}strikeout shape="SOLID" color="#000000"/>`);
    };
    for (const c of elements(base.el)) {
      const name = localName(c.name);
      if (name === 'bold' || name === 'italic') continue;
      if (['underline', 'strikeout', 'outline', 'shadow', 'emboss', 'engrave', 'supscript', 'subscript'].includes(name)) insert();
      if (name === 'fontRef' && want.font !== base.font) {
        out.push(`<${c.name}${attrString(Object.fromEntries(Object.entries(c.attrs).map(([lang, v]) => [lang, this.fontId(lang.toUpperCase(), want.font) ?? v])))}/>`);
      } else if (name === 'underline') {
        const type = want.underline ? (c.attrs.type && c.attrs.type !== 'NONE' ? c.attrs.type : 'BOTTOM') : 'NONE';
        out.push(`<${c.name}${attrString({ ...c.attrs, type })}/>`);
      } else if (name === 'strikeout') {
        const shape = want.strike ? (c.attrs.shape && c.attrs.shape !== 'NONE' ? c.attrs.shape : 'SOLID') : 'NONE';
        out.push(`<${c.name}${attrString({ ...c.attrs, shape })}/>`);
      } else {
        out.push(base.xml.slice(c.start, c.end));
      }
    }
    insert();
    const attrs = { ...base.el.attrs, id, height: String(want.height), textColor: want.color, shadeColor: want.shade === 'NONE' ? 'none' : want.shade };
    const xml = `<${base.el.name}${attrString(attrs)}>${out.join('')}</${base.el.name}>`;
    this.added.charProperties.push(xml);
    return this.addChar(xml).id;
  }

  private fontId(lang: string, face: string): string | undefined {
    const f = this.faces.get(lang);
    if (!f) return undefined;
    for (const [id, name] of f.byId) if (name === face) return id;
    const id = String(Math.max(-1, ...[...f.byId.keys()].map(Number).filter(Number.isFinite)) + 1);
    f.byId.set(id, face);
    f.added.push(`<${prefixOf(f.el.name)}font id="${id}" face="${escapeAttr(face)}" type="TTF" isEmbedded="0"/>`);
    return id;
  }

  /** Paragraph shape id for editor paragraph attributes; null/missing attributes keep the shape's own value. */
  paraPrFor(id: string, attrs: Record<string, unknown>): string {
    const base = this.paras.get(id);
    if (!base) return id;
    const horizontal = EDITOR_TO_ALIGN[String(attrs.textAlign)];
    const alignChanged = !!horizontal && ALIGN_TO_EDITOR[base.horizontal] !== attrs.textAlign;
    // A kind-only edit uses the same visible default as the paragraph dialog
    // when the source omitted this optional value. Existing values win.
    const spacing = attrs.lineSpacing === undefined || attrs.lineSpacing === null ? (attrs.lineSpacingType ? base.spacing ?? 160 : undefined) : attrs.lineSpacing;
    const spacingType = attrs.lineSpacingType ?? base.spacingType ?? 'PERCENT';
    const spacingChanged = spacing !== undefined && (spacing !== base.spacing || spacingType !== base.spacingType);
    if (spacingChanged && !validLineSpacing(spacingType, spacing)) throw new HwpxError('UNSUPPORTED_EDIT', '줄 간격은 0~500% 정수 또는 0~4096pt의 0.01pt 단위로 입력해 주세요.');
    const margins: Partial<Record<MarginKey, number>> = {};
    for (const [attr, key] of Object.entries(PARAGRAPH_FORMAT)) {
      const value = finite(attrs[attr]);
      if (value !== undefined && (base.margins[key] === null || Math.abs(value - base.margins[key]!) > 0.005)) margins[key] = value;
    }
    if (!alignChanged && !spacingChanged && !Object.keys(margins).length) return id;
    const body = this.paraBody(base, alignChanged ? horizontal : undefined, spacingChanged ? { type: spacingType as LineSpacingType, value: spacing as number } : undefined, margins);
    const xml = (newId: string) => `<${base.el.name}${attrString({ ...base.el.attrs, id: newId })}>${body}</${base.el.name}>`;
    const probe = xml('');
    for (const p of this.paras.values()) if (p.xml.replace(/ id="[^"]*"/, ' id=""') === probe) return p.id;
    const newId = String(Math.max(-1, ...[...this.paras.keys()].map(Number).filter(Number.isFinite)) + 1);
    this.added.paraProperties.push(xml(newId));
    return this.addPara(xml(newId)).id;
  }

  private paraBody(base: ParaShape, horizontal: string | undefined, spacing: { type: LineSpacingType; value: number } | undefined, margins: Partial<Record<MarginKey, number>>): string {
    const src = base.xml;
    const slice = (el: XmlElement) => src.slice(el.start, el.end);
    const spacingXml = (el: XmlElement) => spacing === undefined ? slice(el) : `<${el.name}${attrString({ ...el.attrs, type: spacing.type, value: String(Math.round(spacing.value * (spacing.type === 'PERCENT' ? 1 : 100))), unit: 'HWPUNIT' })}/>`;
    const marginXml = (el: XmlElement, scale: number, all = false) => startTag(el) + elements(el).map(c => {
      const key = localName(c.name) as MarginKey;
      const pt = margins[key] ?? (all ? base.margins[key] : undefined);
      return MARGIN_KEYS.includes(key) && pt !== undefined && pt !== null
        ? `<${c.name}${attrString({ ...c.attrs, value: String(Math.round(pt * scale)), unit: 'HWPUNIT' })}/>` : slice(c);
    }).join('') + `</${el.name}>`;
    // Rewrite inside existing case/default branches with their own scale.
    const rewrite = (el: XmlElement, inCase: boolean): string => {
      const name = localName(el.name);
      if (name === 'margin') return marginXml(el, inCase ? 100 : 200);
      if (name === 'lineSpacing') return spacingXml(el);
      if (!elements(el).length) return slice(el);
      return startTag(el) + elements(el).map(c => rewrite(c, inCase || localName(c.name) === 'case')).join('') + `</${el.name}>`;
    };
    const direct = elements(base.el);
    const bareMargin = direct.find(c => localName(c.name) === 'margin');
    const bareSpacing = direct.find(c => localName(c.name) === 'lineSpacing');
    const restructure = !!bareMargin && (spacing !== undefined || Object.keys(margins).length > 0);
    const pre = prefixOf(base.el.name);
    const hp = Object.entries(this.rootAttrs).find(([k, v]) => k.startsWith('xmlns:') && v === PARAGRAPH_NS)?.[0].slice(6);
    const sw = hp ?? 'hp';
    const declare = hp ? '' : ` xmlns:hp="${PARAGRAPH_NS}"`;
    let out = '';
    let missingSpacing = spacing && !branches(base.el, 'lineSpacing').length
      ? `<${pre}lineSpacing${attrString({ type: spacing.type, value: String(Math.round(spacing.value * (spacing.type === 'PERCENT' ? 1 : 100))), unit: 'HWPUNIT' })}/>` : '';
    if (horizontal && !direct.some(c => localName(c.name) === 'align')) out += `<${pre}align horizontal="${horizontal}" vertical="BASELINE"/>`;
    for (const c of direct) {
      const name = localName(c.name);
      if (name === 'border' && missingSpacing) { out += missingSpacing; missingSpacing = ''; }
      if (name === 'align' && horizontal) out += `<${c.name}${attrString({ ...c.attrs, horizontal })}/>`;
      else if (restructure && c === bareMargin) {
        // Same two-branch form the word processor writes, so every reader gets the intended points.
        const ls = bareSpacing ? spacingXml(bareSpacing) : '';
        out += `<${sw}:switch${declare}><${sw}:case ${sw}:required-namespace="${UNIT_CHAR_NS}">${marginXml(c, 100, true)}${ls}</${sw}:case>`
          + `<${sw}:default>${marginXml(c, 200)}${ls}</${sw}:default></${sw}:switch>`;
      } else if (restructure && c === bareSpacing) continue;
      else out += rewrite(c, false);
    }
    return out + missingSpacing;
  }

  /** Display the source borders inside cell geometry; they do not add to row height. */
  cellBorders(id: string): Record<string, number | string> {
    const fill = kids(this.refList && child(this.refList, 'borderFills'), 'borderFill').find(fill => fill.attrs.id === id);
    if (!fill) return {};
    const background = parseColor(child(child(fill, 'fillBrush') ?? fill, 'winBrush')?.attrs.faceColor);
    // HWPX 표 테두리의 DASH는 점선, DOT는 파선입니다. CSS에는 쇄선·삼중선·물결선이
    // 없어 편집 화면에서만 가장 가까운 종류로 표시하고 원본 선 정보는 그대로 둡니다.
    const styles: Record<string, string> = {
      SOLID: 'solid', DASH: 'dotted', DOT: 'dashed', CIRCLE: 'dotted',
      DASH_DOT: 'dashed', DASH_DOT_DOT: 'dashed', LONG_DASH: 'dashed',
      DOUBLE: 'double', DOUBLE_SLIM: 'double', SLIM_THICK: 'double', THICK_SLIM: 'double',
      SLIM_THICK_SLIM: 'double', DOUBLE_WAVE: 'double', WAVE: 'solid',
      THICK3D: 'ridge', THICKREV3D: 'groove', '3D': 'outset', REV3D: 'inset',
    };
    return { ...(background && background !== 'NONE' ? { backgroundColor: background } : {}), ...Object.fromEntries(['Top', 'Right', 'Bottom', 'Left'].flatMap(side => {
      const border = child(fill, side.toLowerCase() + 'Border')?.attrs;
      const width = /^(\d+(?:\.\d+)?)\s*(mm|pt)$/.exec(border?.width ?? '');
      return [
        [`border${side}Width`, border?.type !== 'NONE' && width ? Number(width[1]) * (width[2] === 'mm' ? 96 / 25.4 : 96 / 72) : 0],
        [`border${side}Style`, styles[border?.type ?? ''] ?? 'solid'],
        [`border${side}Color`, /^#[\da-f]{6}$/i.test(border?.color ?? '') ? border!.color : '#000000'],
      ];
    })) };
  }

  /** A border fill with visible solid cell borders, added once if the document has none. */
  tableBorderFill(): string {
    if (this.tableFill) return this.tableFill;
    const fills = kids(this.refList && child(this.refList, 'borderFills'), 'borderFill');
    const solid = fills.find(f => ['leftBorder', 'rightBorder', 'topBorder', 'bottomBorder'].every(side => {
      const type = child(f, side)?.attrs.type;
      return type !== undefined && type !== 'NONE';
    }));
    if (solid) return (this.tableFill = solid.attrs.id);
    const id = String(Math.max(0, ...fills.map(f => Number(f.attrs.id)).filter(Number.isFinite)) + 1);
    const line = (side: string) => `<hh:${side} type="SOLID" width="0.12 mm" color="#000000"/>`;
    this.added.borderFills.push(`<hh:borderFill id="${id}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">`
      + '<hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>'
      + ['leftBorder', 'rightBorder', 'topBorder', 'bottomBorder'].map(line).join('')
      + '<hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/></hh:borderFill>');
    return (this.tableFill = id);
  }

  /** Modified header.xml, or undefined when nothing was added. */
  finish(): string | undefined {
    const edits: { start: number; end: number; text: string }[] = [];
    const append = (el: XmlElement | undefined, items: string[], countAttr: string, countOf: number) => {
      if (!el || !items.length) return;
      const attrs = { ...el.attrs, [countAttr]: String(countOf + items.length) };
      if (el.openEnd === el.end) edits.push({ start: el.start, end: el.end, text: `<${el.name}${attrString(attrs)}>${items.join('')}</${el.name}>` });
      else edits.push({ start: el.start, end: el.openEnd, text: startTag(el, attrs) }, { start: el.closeStart, end: el.closeStart, text: items.join('') });
    };
    for (const [container, items] of Object.entries(this.added)) {
      const el = this.refList && child(this.refList, container);
      append(el, items, 'itemCnt', el ? elements(el).length : 0);
    }
    for (const face of this.faces.values()) append(face.el, face.added, 'fontCnt', face.byId.size - face.added.length);
    if (!edits.length) return undefined;
    let out = this.src;
    for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
    return out;
  }
}

function parseSize(value: unknown): number | undefined {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(pt|px)?\s*$/i.exec(String(value ?? ''));
  if (!m) return undefined;
  const pt = Number(m[1]) * (m[2]?.toLowerCase() === 'px' ? 0.75 : 1);
  return pt >= 1 && pt <= 4096 ? Math.round(pt * 100) : undefined;
}
function parseColor(value: unknown): string | undefined {
  const s = String(value ?? '').trim();
  let m = /^#([0-9a-f]{6})$/i.exec(s);
  if (m) return `#${m[1].toUpperCase()}`;
  m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(s);
  if (m) return `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`.toUpperCase();
  m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s);
  if (m) return '#' + m.slice(1, 4).map(v => Math.min(255, Number(v)).toString(16).padStart(2, '0')).join('').toUpperCase();
  return undefined;
}
function parseFont(value: unknown): string | undefined {
  const first = String(value ?? '').split(',')[0].trim().replace(/^["']|["']$/g, '').trim();
  return first || undefined;
}

// ---------------------------------------------------------------- comparing editor JSON

const idOf = (node: JSONContent) => typeof node.attrs?.hwpxId === 'string' && node.attrs.hwpxId ? node.attrs.hwpxId as string : undefined;

function normMarks(marks: JSONContent['marks']) {
  const out: unknown[] = (marks ?? []).map(m => m.type).filter(t => ['bold', 'italic', 'underline', 'strike'].includes(t)).sort();
  const style = (marks ?? []).find(m => m.type === 'textStyle')?.attrs ?? {};
  const s: Record<string, string> = {};
  for (const k of ['fontSize', 'fontFamily', 'color', 'backgroundColor']) if (style[k] != null && style[k] !== '') s[k] = String(style[k]).toUpperCase();
  if (Object.keys(s).length) out.push(s);
  const shape = (marks ?? []).find(m => m.type === 'hwpxChar')?.attrs;
  if (shape?.ref) out.push({ c: String(shape.ref) });
  if (shape?.tableSegment) out.push({ segment: shape.tableSegment });
  const pen = penOf(marks);
  if (pen) out.push({ h: pen });
  return out;
}
/** The parts of a node HWPX stores; schema defaults and editor-only attrs are ignored. */
function norm(node: JSONContent): unknown {
  switch (node.type) {
    case 'text': return { t: node.text ?? '', m: normMarks(node.marks) };
    case 'hardBreak': return 'br';
    case 'hwpxObject': return { o: node.attrs?.hwpxRef ?? null };
    case 'paragraph': {
      const inline: unknown[] = [];
      for (const c of node.content ?? []) {
        const n = norm(c) as { t?: string; m?: unknown };
        const last = inline.at(-1) as { t?: string; m?: unknown } | undefined;
        if (n.t === '') continue;
        if (n.t !== undefined && last?.t !== undefined && JSON.stringify(last.m) === JSON.stringify(n.m)) last.t += n.t;
        else inline.push(n);
      }
      return { p: idOf(node) ?? null, s: String(node.attrs?.hwpxStyleId ?? '0'), sp: node.attrs?.hwpxStyleParaPrId ?? null,
        a: node.attrs?.textAlign ?? null, b: node.attrs?.pageBreakBefore === true, st: node.attrs?.lineSpacingType ?? 'PERCENT', f: PARAGRAPH_ATTRS.map(k => finite(node.attrs?.[k]) ?? null), c: inline };
    }
    case 'tableCell': case 'tableHeader':
      return { cell: node.type, cs: Number(node.attrs?.colspan) || 1, rs: Number(node.attrs?.rowspan) || 1, c: (node.content ?? []).map(norm) };
    default:
      return { x: node.type, id: idOf(node) ?? null, c: (node.content ?? []).map(norm) };
  }
}
const PARAGRAPH_ATTRS = ['lineSpacing', ...Object.keys(PARAGRAPH_FORMAT)];
const penOf = (marks: JSONContent['marks']) => {
  const mark = (marks ?? []).find(m => m.type === 'highlight');
  return mark ? parseColor(mark.attrs?.color) ?? '#FFFF00' : undefined;
};
const same = (a: JSONContent, b: JSONContent) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));

const INLINE = new Set(['text', 'hardBreak', 'hwpxObject', 'hwpxEquation']);
/** Reduce blocks HWPX has no equivalent for (headings, lists, quotes...) to paragraphs, keeping their text. */
function flatten(nodes: JSONContent[]): JSONContent[] {
  return nodes.flatMap(node => {
    if (node.type === 'paragraph' || node.type === 'table') return [node];
    const content = node.content ?? [];
    if (content.some(c => !INLINE.has(c.type ?? ''))) return flatten(content);
    return content.length ? [{ type: 'paragraph', attrs: node.attrs, content }] : [];
  });
}

function collectIds(nodes: JSONContent[], out: string[] = []): string[] {
  for (const n of nodes) {
    const id = idOf(n) ?? (typeof n.attrs?.hwpxRef === 'string' ? n.attrs.hwpxRef : undefined);
    if (id) out.push(id);
    if (n.content) collectIds(n.content, out);
  }
  return out;
}

// ---------------------------------------------------------------- writing

type HostEdit = { el: Pick<XmlElement, 'start' | 'end'>; text: string };

// Tables are separate editor blocks, even when a table sits between text and
// a note in the source. Patch only unambiguous, plain text nodes in place.
function hostTextEdits(host: OrigPara, node: JSONContent): HostEdit[] | undefined {
  const original = host.group[0];
  if (original.type === 'table' || same(original, node)) return [];
  if (host.group.length < 2 || !same({ ...node, content: original.content }, original)) return;
  const before = original.content ?? [], after = node.content ?? [];
  if (before.length !== after.length) return;
  const texts = elements(host.el, 'run').flatMap(run => elements(run, 't')).filter(t => t.children.length);
  const edits: HostEdit[] = [];
  let index = 0;
  for (let i = 0; i < before.length; i++) {
    const old = before[i], current = after[i];
    if (old.type !== 'text') {
      if (!same(old, current)) return;
      continue;
    }
    if (!old.text || !current.text || !same(old, { ...current, text: old.text })) return;
    // Adjacent plain hp:t elements with identical marks on one side of
    // the table can still form a single editor text node.
    const parts = [];
    for (let offset = 0; offset < old.text.length;) {
      const t = texts[index++];
      if (!t || t.children.length !== 1 || isElement(t.children[0])) return;
      const el = t.children[0];
      if (!el.text || !old.text.startsWith(el.text, offset)) return;
      parts.push({ el, prefix: prefixOf(t.name) });
      offset += el.text.length;
    }
    if (old.text === current.text) continue;
    // Keep unchanged outer fragments byte-for-byte. If a replacement
    // spans fragments, retain all wrappers and write the new text once.
    let first = 0, last = parts.length - 1, start = 0, end = current.text.length;
    while (first < last && current.text.startsWith(parts[first].el.text, start))
      start += parts[first++].el.text.length;
    while (first < last && end - start >= parts[last].el.text.length && current.text.endsWith(parts[last].el.text, end))
      end -= parts[last--].el.text.length;
    const replacement = encodeText(current.text.slice(start, end), parts[first].prefix, () => undefined);
    for (let k = first; k <= last; k++) edits.push({ el: parts[k].el, text: k === first ? replacement : '' });
  }
  return index === texts.length ? edits : undefined;
}

class Writer {
  private used = new Set<string>();
  private tabsUsed = new Map<OrigPara, Set<number>>(); // original tab ordinals already written, per paragraph
  constructor(private pkg: Package) {}

  private free = (nodes: JSONContent[]) => collectIds(nodes).every(id => !this.used.has(id));
  private claim = (nodes: JSONContent[]) => collectIds(nodes).forEach(id => this.used.add(id));
  private newId = () => String(++this.pkg.maxId % 4294967296); // ids are unsigned 32-bit

  /** Paragraph list XML. `lead` (section definition) must end up in the first paragraph of a section. */
  blocks(input: JSONContent[], context: OrigPara[], lead?: string): string {
    const nodes = flatten(input);
    const items: { xml: string; hasSec: boolean }[] = [];
    let template: OrigPara | undefined = context[0];
    for (let i = 0; i < nodes.length;) {
      const id = idOf(nodes[i]);
      const orig = id ? this.pkg.paras.get(id) ?? this.pkg.tables.get(id)?.host : undefined;
      if (orig && idOf(orig.group[0]) === id && !this.used.has(orig.id) && this.free(orig.group)
        && orig.group.every((g, k) => {
          const node = nodes[i + k];
          return node && node.type === g.type && idOf(node) === idOf(g);
        })
        && (!orig.secXml || (lead !== undefined && items.length === 0))) {
        const edits = hostTextEdits(orig, nodes[i]);
        if (edits) {
          this.used.add(orig.id);
          items.push({ xml: this.preserveHost(orig, nodes, i, edits), hasSec: !!orig.secXml });
          template = orig;
          i += orig.group.length;
          continue;
        }
      }
      if (orig) template = orig;
      if (nodes[i].type !== 'table') {
        items.push({ xml: this.paragraph(nodes[i], template), hasSec: false });
        i++;
        continue;
      }
      // Tables that shared one paragraph (e.g. side by side) stay together while their order is unchanged.
      const n = orig?.tableOnly && orig.group.every((g, k) => nodes[i + k] && idOf(nodes[i + k]) === idOf(g)) ? orig.group.length : 1;
      items.push({ xml: this.tableParagraph(nodes.slice(i, i + n), template), hasSec: false });
      i += n;
    }
    if (lead) {
      if (!items.length) items.push({ xml: this.paragraph({ type: 'paragraph' }, template), hasSec: false });
      if (!items[0].hasSec) items[0].xml = injectLead(items[0].xml, lead);
    }
    return items.map(item => item.xml).join('');
  }

  /** The editor groups tables after the host's inline content. Only the XML knows their actual positions. */
  private preserveHost(host: OrigPara, nodes: JSONContent[], start: number, edits: HostEdit[]): string {
    host.group.forEach((original, k) => {
      if (original.type !== 'table') { this.claim([original]); return; }
      const table = this.pkg.tables.get(idOf(original)!)!;
      const text = this.table(nodes[start + k], this.used.has(table.id) ? undefined : table);
      if (text !== table.xml) edits.push({ el: table.el, text });
    });
    if (!edits.length) return host.xml;
    // A changed cell or surrounding text can invalidate the host's line layout.
    for (const el of elements(host.el, 'linesegarray')) edits.push({ el, text: '' });
    let xml = host.xml;
    for (const { el, text } of edits.sort((a, b) => b.el.start - a.el.start))
      xml = xml.slice(0, el.start - host.el.start) + text + xml.slice(el.end - host.el.start);
    return xml;
  }

  private paragraphAttrs(like: OrigPara | undefined, keepId: boolean) {
    const attrs = like ? { ...like.el.attrs } : { id: '', paraPrIDRef: '0', styleIDRef: '0', pageBreak: '0', columnBreak: '0', merged: '0' };
    if (!keepId) {
      attrs.id = this.newId();
      if ('pageBreak' in attrs) attrs.pageBreak = '0';
      if ('columnBreak' in attrs) attrs.columnBreak = '0';
    }
    return attrs;
  }

  private paragraph(node: JSONContent, template: OrigPara | undefined): string {
    const { header, objects } = this.pkg;
    const id = idOf(node);
    const orig = id && !this.used.has(id) ? this.pkg.paras.get(id) : undefined;
    if (orig) this.used.add(orig.id);
    const like = orig ?? template;
    const attrs = this.paragraphAttrs(like, !!orig);
    if (typeof node.attrs?.pageBreakBefore === 'boolean') attrs.pageBreak = node.attrs.pageBreakBefore ? '1' : '0';
    const styleId = node.attrs?.hwpxStyleId;
    const styleParagraph = node.attrs?.hwpxStyleParaPrId;
    let styleBase: string | undefined;
    if (styleId != null && (String(styleId) !== attrs.styleIDRef || (styleParagraph != null && String(styleParagraph) !== attrs.paraPrIDRef))) {
      const selected = header.selectedStyle(String(styleId));
      if (styleParagraph != null && String(styleParagraph) !== selected.paragraph)
        throw new HwpxError('UNSUPPORTED_EDIT', '선택한 스타일과 문단 모양 참조가 달라 원본을 보호하기 위해 저장을 멈췄습니다.');
      attrs.styleIDRef = String(styleId);
      attrs.paraPrIDRef = selected.paragraph;
      styleBase = selected.character;
    }
    attrs.paraPrIDRef = header.paraPrFor(attrs.paraPrIDRef ?? '0', node.attrs ?? {});
    const name = like?.el.name ?? 'hp:p';
    const hp = prefixOf(name);
    const base = styleBase ?? like?.baseChar ?? header.def.id;
    const candidates = like?.charIds ?? [];
    const parts: string[] = [];
    let run: { charPr: string; text: string; pen?: string } | undefined;
    let tab = 0;
    // A new paragraph right after an already written original one (Enter split) may take that paragraph's leftover tabs.
    const tabSource = orig ?? (template && this.used.has(template.id) ? template : undefined);
    const aligned = tabSource ? alignTabs(tabSource.text, plainText(node), tabSource.tabs) : undefined;
    if (aligned?.ambiguous) throw new HwpxError('UNSUPPORTED_EDIT', '고친 문단의 탭이 원래 어느 탭인지 확실하지 않아, 탭 설정(너비·채움)을 지키기 위해 저장을 멈췄습니다. 탭 편집을 되돌린 뒤 저장해 주세요.');
    const tabOrigin = aligned?.origin ?? [];
    const tabsUsed = tabSource ? this.tabsUsed.get(tabSource) ?? this.tabsUsed.set(tabSource, new Set()).get(tabSource)! : undefined;
    const nextTab = () => {
      const ordinal = tabOrigin[tab++] ?? -1;
      if (aligned?.shared) return tabSource!.tabs[0];
      if (ordinal < 0 || tabsUsed!.has(ordinal)) return undefined;
      tabsUsed!.add(ordinal);
      return tabSource!.tabs[ordinal];
    };
    const flush = () => {
      if (run) parts.push(`<${hp}run charPrIDRef="${run.charPr}"><${hp}t>${run.text}${run.pen ? `<${hp}markpenEnd/>` : ''}</${hp}t></${hp}run>`);
      run = undefined;
    };
    for (const c of node.content ?? []) {
      if (c.type === 'text' || c.type === 'hardBreak') {
        const charPr = c.type === 'text' ? header.charPrFor(c.marks, candidates, base) : run?.charPr ?? base;
        if (run?.charPr !== charPr) { flush(); run = { charPr, text: '' }; }
        const pen = c.type === 'text' ? penOf(c.marks) : run!.pen;
        if (pen !== run!.pen) {
          if (run!.pen) run!.text += `<${hp}markpenEnd/>`;
          if (pen) run!.text += `<${hp}markpenBegin color="${pen}"/>`;
          run!.pen = pen;
        }
        run!.text += c.type === 'text' ? encodeText(c.text ?? '', hp, nextTab) : `<${hp}lineBreak/>`;
      } else if (c.type === 'hwpxObject') {
        const ref = String(c.attrs?.hwpxRef ?? '');
        const object = objects.get(ref);
        const label = object?.label ?? String(c.attrs?.label ?? '원본 개체');
        // A visible object must never vanish on save: refuse instead of dropping it.
        if (!object) throw new HwpxError('UNSUPPORTED_EDIT', `다른 문서에서 가져온 원본 개체(${label})는 이 문서에 저장할 수 없습니다. 해당 표식을 지운 뒤 저장해 주세요.`);
        if (this.used.has(ref)) throw new HwpxError('UNSUPPORTED_EDIT', `원본 개체(${label})는 복사해 둘 수 없습니다. 복사된 표식 하나를 지운 뒤 저장해 주세요.`);
        this.used.add(ref);
        flush();
        parts.push(object.open + object.xml + object.close);
      } else if (c.type === 'hwpxEquation') {
        flush();
        parts.push(`<${hp}run charPrIDRef="${base}">${this.equation(c, hp)}</${hp}run>`);
      }
    }
    flush();
    if (!parts.length) parts.push(`<${hp}run charPrIDRef="${base}"><${hp}t/></${hp}run>`);
    return `<${name}${attrString(attrs)}>${parts.join('')}${orig?.extras ?? ''}</${name}>`;
  }

  /** A new equation in the layout the document engine itself writes for an inserted one. */
  private equation(node: JSONContent, hp: string): string {
    const { script, width, height, baseUnit } = node.attrs ?? {};
    const size = (v: unknown, max: number) => Number.isInteger(v) && (v as number) > 0 && (v as number) <= max;
    if (typeof script !== 'string' || !script.trim() || script.length > 8000 || script.replace(INVALID_XML_CHARS, '') !== script || !size(width, 10_000_000) || !size(height, 10_000_000) || !size(baseUnit, 100_000))
      throw new HwpxError('UNSUPPORTED_EDIT', '수식 정보가 올바르지 않아 원본을 보호하기 위해 저장을 멈췄습니다.');
    return `<${hp}equation id="${this.newId()}" zOrder="0" numberingType="EQUATION" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" version="Equation Version 60" baseLine="85" textColor="#000000" baseUnit="${baseUnit}" lineMode="CHAR" font="HYhwpEQ">`
      + `<${hp}sz width="${width}" widthRelTo="ABSOLUTE" height="${height}" heightRelTo="ABSOLUTE" protect="0"/>`
      + `<${hp}pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>`
      + `<${hp}outMargin left="56" right="56" top="0" bottom="0"/><${hp}shapeComment>수식입니다.</${hp}shapeComment>`
      + `<${hp}script>${escapeText(script)}</${hp}script></${hp}equation>`;
  }

  private tableParagraph(nodes: JSONContent[], template: OrigPara | undefined): string {
    const tables = nodes.map(node => {
      const id = idOf(node);
      const orig = id && !this.used.has(id) ? this.pkg.tables.get(id) : undefined;
      return { orig, xml: this.table(node, orig) };
    });
    const first = tables[0].orig?.host;
    const host = first?.tableOnly && first.group.length === nodes.length && !this.used.has(first.id)
      && first.group.every((g, k) => idOf(g) === idOf(nodes[k])) ? first : undefined;
    if (host) this.used.add(host.id);
    const like = host ?? first ?? template;
    const name = like?.el.name ?? 'hp:p';
    const hp = prefixOf(name);
    const attrs = this.paragraphAttrs(like, !!host);
    const base = like?.baseChar ?? this.pkg.header.def.id;
    const runs = tables.map(({ orig, xml }, k) => `<${hp}run${attrString(orig?.runAttrs ?? { charPrIDRef: base })}>${xml}${k === tables.length - 1 ? `<${hp}t/>` : ''}</${hp}run>`);
    return `<${name}${attrString(attrs)}>${runs.join('')}</${name}>`;
  }


  private table(node: JSONContent, orig: OrigTable | undefined): string {
    if (orig && same(node, orig.node) && this.free([orig.node])) {
      this.claim([orig.node]);
      return orig.xml;
    }
    if (orig) this.used.add(orig.id);
    const rows = (node.content ?? []).filter(r => r.type === 'tableRow');
    const grid: boolean[][] = [];
    const cells: { node: JSONContent; r: number; c: number; cs: number; rs: number }[] = [];
    rows.forEach((row, r) => {
      let c = 0;
      for (const cell of row.content ?? []) {
        grid[r] ??= [];
        while (grid[r][c]) c++;
        const cs = Math.max(1, Number(cell.attrs?.colspan) || 1), rs = Math.max(1, Number(cell.attrs?.rowspan) || 1);
        for (let dr = 0; dr < rs; dr++) for (let dc = 0; dc < cs; dc++) (grid[r + dr] ??= [])[c + dc] = true;
        cells.push({ node: cell, r, c, cs, rs });
        c += cs;
      }
    });
    const rowCnt = rows.length, colCnt = Math.max(0, ...grid.map(row => row.length));
    if (!rowCnt || !colCnt || grid.length !== rowCnt || grid.some(row => row.length !== colCnt || Array.from(row).some(v => !v)))
      throw new HwpxError('UNSUPPORTED_EDIT', '행과 열 칸 수가 맞지 않는 표는 저장할 수 없습니다. 셀 합치기·나누기를 확인해 주세요.');

    const fallbackWidth = Math.floor(this.pkg.textWidth / colCnt);
    const widths = Array.from({ length: colCnt }, (_, c) => orig?.widths[c] || orig?.widths.filter(Boolean).at(-1) || fallbackWidth);
    const heights = Array.from({ length: rowCnt }, (_, r) => orig?.heights[r] || orig?.heights.filter(Boolean).at(-1) || 1000);
    const sum = (list: number[], from: number, n: number) => list.slice(from, from + n).reduce((a, b) => a + b, 0);
    const tblName = orig?.el.name ?? 'hp:tbl';
    const hp = prefixOf(tblName);

    const rowXml: string[] = rows.map(() => '');
    const rowFrom: (number | undefined)[] = []; // output row -> original row its cells came from
    for (const cell of cells) {
      const origCell = this.cellOf(cell.node, orig);
      if (origCell) rowFrom[cell.r] ??= origCell.row;
      const content = cell.node.content ?? [];
      if (origCell && same(cell.node, origCell.node) && this.free(content)
        && origCell.r === cell.r && origCell.c === cell.c && origCell.cs === cell.cs && origCell.rs === cell.rs) {
        this.claim(content);
        rowXml[cell.r] += origCell.src.slice(origCell.el.start, origCell.el.end);
        continue;
      }
      // Rebuild from the cell's own XML when it has one (keeping unknown children in place); a new cell borrows
      // only the standard parts of a neighbour so cell-private data is never duplicated.
      const tmpl = origCell?.el ?? orig?.firstTc;
      const tmplSrc = origCell?.src ?? orig?.src ?? '';
      const tcName = tmpl?.name ?? `${hp}tc`;
      const attrs = tmpl ? { ...tmpl.attrs } : { name: '', header: '0', hasMargin: '0', protect: '0', editable: '0', dirty: '0', borderFillIDRef: this.pkg.header.tableBorderFill() };
      attrs.header = cell.node.type === 'tableHeader' ? '1' : '0';
      const paragraphs = this.blocks(content, origCell?.paras ?? orig?.firstCellParas ?? []);
      const generated: Record<string, (el?: XmlElement) => string> = {
        subList: el => `${el ? startTag(el) : `<${hp}subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">`}${paragraphs}</${el?.name ?? `${hp}subList`}>`,
        cellAddr: el => `<${el?.name ?? `${hp}cellAddr`}${attrString({ ...el?.attrs, colAddr: String(cell.c), rowAddr: String(cell.r) })}/>`,
        cellSpan: el => `<${el?.name ?? `${hp}cellSpan`}${attrString({ ...el?.attrs, colSpan: String(cell.cs), rowSpan: String(cell.rs) })}/>`,
        cellSz: el => `<${el?.name ?? `${hp}cellSz`}${attrString({ ...el?.attrs, width: String(sum(widths, cell.c, cell.cs)), height: String(sum(heights, cell.r, cell.rs)) })}/>`,
        cellMargin: el => el ? tmplSrc.slice(el.start, el.end) : `<${hp}cellMargin left="510" right="510" top="141" bottom="141"/>`,
      };
      const kids = tmpl ? elements(tmpl).filter(el => origCell || localName(el.name) in generated) : [];
      const seen = new Set(kids.map(el => localName(el.name)));
      const body = kids.map(el => generated[localName(el.name)]?.(el) ?? tmplSrc.slice(el.start, el.end)).join('')
        + Object.keys(generated).filter(name => !seen.has(name)).map(name => generated[name]()).join('');
      rowXml[cell.r] += `<${tcName}${attrString(attrs)}>${body}</${tcName}>`;
    }
    const width = sum(widths, 0, colCnt), height = sum(heights, 0, rowCnt);
    const attrs: Record<string, string> = orig
      ? { ...orig.el.attrs, rowCnt: String(rowCnt), colCnt: String(colCnt) }
      : { id: this.newId(), zOrder: '0', numberingType: 'TABLE', textWrap: 'TOP_AND_BOTTOM', textFlow: 'BOTH_SIDES', lock: '0', dropcapstyle: 'None', pageBreak: 'CELL', repeatHeader: '1', rowCnt: String(rowCnt), colCnt: String(colCnt), cellSpacing: '0', borderFillIDRef: this.pkg.header.tableBorderFill(), noAdjust: '0' };
    const rowsUsed = new Set<number>();
    const trs = rowXml.map((cellsXml, r) => {
      // A row keeps its own original tag (row-private attributes); brand-new rows get a plain one.
      const from = rowFrom[r];
      const tr = from !== undefined && !rowsUsed.has(from) ? orig?.rows[from] : undefined;
      if (from !== undefined) rowsUsed.add(from);
      return `${tr ? startTag(tr) : `<${hp}tr>`}${cellsXml}</${tr?.name ?? `${hp}tr`}>`;
    }).join('');
    // Original table children stay in place; the rows go where the first original row was.
    let placed = false;
    const body = orig
      ? elements(orig.el).map(el => {
        const name = localName(el.name);
        if (name === 'tr') { if (placed) return ''; placed = true; return trs; }
        return name === 'sz' ? `<${el.name}${attrString({ ...el.attrs, width: String(width), height: String(height) })}/>` : orig.src.slice(el.start, el.end);
      }).join('')
      : `<hp:sz width="${width}" widthRelTo="ABSOLUTE" height="${height}" heightRelTo="ABSOLUTE" protect="0"/>`
        + '<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>'
        + '<hp:outMargin left="283" right="283" top="283" bottom="283"/><hp:inMargin left="510" right="510" top="141" bottom="141"/>';
    return `<${tblName}${attrString(attrs)}>${body}${orig && placed ? '' : trs}</${tblName}>`;
  }

  /** The original cell of `table` a cell node came from, found through its paragraph ids. */
  private cellOf(cell: JSONContent, table: OrigTable | undefined): OrigCell | undefined {
    if (!table) return undefined;
    for (const id of collectIds(cell.content ?? [])) {
      const key = /^(.*\.r\d+c\d+\.)p\d+$/.exec(id)?.[1];
      if (key && !this.used.has(id) && !this.used.has(key) && /^r\d+c\d+\.$/.test(key.slice(table.id.length + 1)) && key.startsWith(`${table.id}.`)) {
        const found = this.pkg.cells.get(key);
        if (found) { this.used.add(key); return found; }
      }
    }
    return undefined;
  }
}

const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;
const OBJECT_CHAR = '\uFFFC';
const plainText = (node: JSONContent) => (node.content ?? [])
  .map(c => c.type === 'text' ? c.text ?? '' : c.type === 'hardBreak' ? '\n' : c.type === 'hwpxObject' || c.type === 'hwpxEquation' ? OBJECT_CHAR : '').join('');

/** For each tab in `after`, the ordinal of the same tab in `before`, or -1 for a newly typed tab.
 *  Tabs are paired in order (weighted LCS over the tabs only) by how much of the text around them matches,
 *  so cost depends on the number of tabs, not on paragraph length or the size of the edit.
 *  `ambiguous`: original tabs differ in their XML and a pairing is not clearly better than a rival one. */
function alignTabs(before: string, after: string, xml: string[]): { origin: number[]; ambiguous: boolean; shared?: boolean } {
  const at = (text: string) => [...text.matchAll(/\t/g)].map(m => m.index!);
  const old = at(before), now = at(after);
  if (!old.length || !now.length) return { origin: now.map(() => -1), ambiguous: false };
  // Bounded work: past 1M tab pairs, identically set tabs all keep that one setting; differently set ones are refused.
  if (old.length * now.length > 1_000_000)
    return new Set(xml).size === 1 ? { origin: now.map(() => 0), ambiguous: false, shared: true } : { origin: now.map(() => -1), ambiguous: true };
  const CONTEXT = 32;
  const w = now.length + 1;
  const score = new Uint8Array(old.length * now.length); // matching context chars around a tab pair, 0..64
  for (let i = 0; i < old.length; i++) for (let j = 0; j < now.length; j++) {
    let left = 0, right = 0;
    while (left < CONTEXT && old[i] - left > 0 && now[j] - left > 0 && before[old[i] - left - 1] === after[now[j] - left - 1]) left++;
    while (right < CONTEXT && old[i] + right + 1 < before.length && now[j] + right + 1 < after.length && before[old[i] + right + 1] === after[now[j] + right + 1]) right++;
    score[i * now.length + j] = left + right;
  }
  const sc = (i: number, j: number) => score[i * now.length + j];
  const best = new Float64Array((old.length + 1) * w);
  const take = new Uint8Array((old.length + 1) * w);
  for (let i = 1; i <= old.length; i++) for (let j = 1; j <= now.length; j++) {
    const skip = Math.max(best[(i - 1) * w + j], best[i * w + j - 1]);
    // Even a tab with no matching context is "the same tab" if nothing better competes for it.
    const matched = best[(i - 1) * w + j - 1] + sc(i - 1, j - 1) + 0.5;
    if (matched > skip) { best[i * w + j] = matched; take[i * w + j] = 1; }
    else best[i * w + j] = skip;
  }
  const out = now.map(() => -1);
  for (let i = old.length, j = now.length; i > 0 && j > 0;) {
    if (take[i * w + j]) { out[j - 1] = i - 1; i--; j--; }
    else if (best[(i - 1) * w + j] >= best[i * w + j - 1]) i--;
    else j--;
  }
  // A pairing is a guess if a rival scores as well and would give a different result: another original tab
  // with other settings for this new tab, or another new tab that would then end up with other settings.
  const BARE = '';
  const settings = (x: string) => /\s[\w:]+\s*=/.test(x) ? x : BARE; // a tab without attributes = a plain tab
  const ambiguous = out.some((i, j) => {
    if (i < 0) return false;
    const own = sc(i, j), mine = settings(xml[i]);
    return old.some((_, k) => k !== i && settings(xml[k]) !== mine && sc(k, j) >= own)
      || now.some((_, k) => k !== j && (out[k] >= 0 ? settings(xml[out[k]]) : BARE) !== mine && sc(i, k) >= own);
  });
  return { origin: out, ambiguous };
}

const encodeText = (text: string, hp: string, nextTab: () => string | undefined) =>
  escapeText(text.replace(INVALID_XML_CHARS, '')).replace(/\r/g, '&#13;').replace(/\t/g, () => nextTab() ?? `<${hp}tab/>`).replace(/\n/g, `<${hp}lineBreak/>`);

function injectLead(xml: string, lead: string): string {
  const p = parseXml(xml);
  const run = elements(p, 'run')[0];
  if (!run) return xml.slice(0, p.openEnd) + `<${prefixOf(p.name)}run charPrIDRef="0">${lead}</${prefixOf(p.name)}run>` + xml.slice(p.openEnd);
  if (run.openEnd === run.end) return xml.slice(0, run.start) + startTag(run) + lead + `</${run.name}>` + xml.slice(run.end);
  return xml.slice(0, run.openEnd) + lead + xml.slice(run.openEnd);
}

function previewText(blocks: JSONContent[]): string {
  const lines: string[] = [];
  const walk = (node: JSONContent) => {
    if (node.type === 'paragraph') lines.push((node.content ?? []).map(c => c.type === 'text' ? c.text : c.type === 'hardBreak' ? '\n' : '').join(''));
    else (node.content ?? []).forEach(walk);
  };
  blocks.forEach(walk);
  return lines.join('\r\n');
}

function zip(files: Record<string, Uint8Array>, stored: Set<string>): Uint8Array {
  const out: Zippable = {};
  // mimetype must be the first entry and uncompressed.
  for (const name of ['mimetype', ...Object.keys(files).filter(n => n !== 'mimetype')])
    out[name] = [files[name], { level: name === 'mimetype' || stored.has(name) ? 0 : 6 }];
  return zipSync(out);
}

// ---------------------------------------------------------------- new document template

function buildTemplate(): Uint8Array {
  const NS = 'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" '
    + 'xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" '
    + 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" '
    + 'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf/"';
  const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>';
  const LANGS = ['hangul', 'latin', 'hanja', 'japanese', 'other', 'symbol', 'user'];
  const each = (value: string | number) => LANGS.map(l => `${l}="${value}"`).join(' ');
  const border = (type: string) => '<hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>'
    + ['leftBorder', 'rightBorder', 'topBorder', 'bottomBorder'].map(s => `<hh:${s} type="${type}" width="0.12 mm" color="#000000"/>`).join('')
    + '<hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/>';
  const header = `${XML}<hh:head ${NS} version="1.4" secCnt="1">`
    + '<hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/><hh:refList>'
    + `<hh:fontfaces itemCnt="7">${LANGS.map(l => `<hh:fontface lang="${l.toUpperCase()}" fontCnt="2"><hh:font id="0" face="함초롬바탕" type="TTF" isEmbedded="0"/><hh:font id="1" face="함초롬돋움" type="TTF" isEmbedded="0"/></hh:fontface>`).join('')}</hh:fontfaces>`
    + `<hh:borderFills itemCnt="2"><hh:borderFill id="1" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">${border('NONE')}</hh:borderFill>`
    + `<hh:borderFill id="2" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">${border('SOLID')}</hh:borderFill></hh:borderFills>`
    + '<hh:charProperties itemCnt="1"><hh:charPr id="0" height="1000" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1">'
    + `<hh:fontRef ${each(0)}/><hh:ratio ${each(100)}/><hh:spacing ${each(0)}/><hh:relSz ${each(100)}/><hh:offset ${each(0)}/>`
    + '<hh:underline type="NONE" shape="SOLID" color="#000000"/><hh:strikeout shape="NONE" color="#000000"/><hh:outline type="NONE"/>'
    + '<hh:shadow type="NONE" color="#C0C0C0" offsetX="10" offsetY="10"/></hh:charPr></hh:charProperties>'
    + '<hh:tabProperties itemCnt="1"><hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/></hh:tabProperties>'
    + '<hh:paraProperties itemCnt="1"><hh:paraPr id="0" tabPrIDRef="0" condense="0" fontLineHeight="0" snapToGrid="1" suppressLineNumbers="0" checked="0">'
    + '<hh:align horizontal="JUSTIFY" vertical="BASELINE"/><hh:heading type="NONE" idRef="0" level="0"/>'
    + '<hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="KEEP_WORD" widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/>'
    + '<hh:autoSpacing eAsianEng="0" eAsianNum="0"/><hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/>'
    + '<hc:right value="0" unit="HWPUNIT"/><hc:prev value="0" unit="HWPUNIT"/><hc:next value="0" unit="HWPUNIT"/></hh:margin>'
    + '<hh:lineSpacing type="PERCENT" value="160" unit="HWPUNIT"/><hh:border borderFillIDRef="1" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="0" ignoreMargin="0"/>'
    + '</hh:paraPr></hh:paraProperties>'
    + '<hh:styles itemCnt="1"><hh:style id="0" type="PARA" name="바탕글" engName="Normal" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0" langID="1042" lockForm="0"/></hh:styles>'
    + '</hh:refList><hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument>'
    + '<hh:docOption><hh:linkinfo path="" pageInherit="0" footnoteInherit="0"/></hh:docOption></hh:head>';
  const secPr = '<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="0" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0">'
    + '<hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/><hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/>'
    + '<hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/>'
    + '<hp:pagePr landscape="WIDELY" width="59528" height="84186" gutterType="LEFT_ONLY"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr>'
    + '</hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>';
  const section = `${XML}<hs:sec ${NS}><hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">`
    + `<hp:run charPrIDRef="0">${secPr}<hp:t/></hp:run></hp:p></hs:sec>`;
  const files: Record<string, string> = {
    mimetype: MIMETYPE,
    'version.xml': `${XML}<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="0" buildNumber="1" os="1" xmlVersion="1.4" application="HANCRAFT" appVersion="0.1.0"/>`,
    'META-INF/container.xml': `${XML}<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles>`
      + '<ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/>'
      + '<ocf:rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/></ocf:rootfiles></ocf:container>',
    'META-INF/manifest.xml': `${XML}<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>`,
    'Contents/content.hpf': `${XML}<opf:package ${NS} version="" unique-identifier="" id=""><opf:metadata><opf:title/><opf:language>ko</opf:language></opf:metadata>`
      + '<opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>'
      + '<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>'
      + '<opf:item id="settings" href="settings.xml" media-type="application/xml"/></opf:manifest>'
      + '<opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine></opf:package>',
    'Contents/header.xml': header,
    'Contents/section0.xml': section,
    'settings.xml': `${XML}<ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/></ha:HWPApplicationSetting>`,
    [PREVIEW]: '',
  };
  return zip(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])), new Set());
}
