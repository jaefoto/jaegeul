import type { JSONContent } from '@tiptap/core';
import { DOMParser } from '@xmldom/xmldom';
import { unzipSync, Unzip, UnzipInflate, type UnzipFile } from 'fflate';
import { createDocument, saveHwpx } from './hwpx';
import { MATH_NS, measureEquation, ommlScript, type EquationRenderer, type EquationScript } from './omml';
import { pdfText } from './pdf-import';

export interface OfficeImportResult { bytes: Uint8Array; name: string; warnings: string[] }
/** `equations` gives the document engine's renderer, used to size and check converted equations. Without it equations are left out. */
export interface OfficeImportOptions { equations?: () => Promise<EquationRenderer | undefined> }
const MAX_TEXT = 2_000_000;
const WORD_NS = new Set(['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main']);
const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const mathChildren = (el: Element, name: string) => elements(el).filter(n => MATH_NS.has(n.namespaceURI ?? '') && n.localName === name);
const isMath = (el: Element) => MATH_NS.has(el.namespaceURI ?? '') && (el.localName === 'oMath' || el.localName === 'oMathPara');
const CONTENT_NS = new Set([
  ...WORD_NS, 'urn:schemas-microsoft-com:vml',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingShape',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup',
]);
const BLOCK_WRAPPERS = new Set(['sdt', 'sdtContent', 'customXml', 'ins', 'moveTo']);
type Element = ReturnType<DOMParser['parseFromString']>['documentElement'];
function elements(el: Element): Element[] {
  const out: Element[] = [];
  for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 1) out.push(n as Element);
  return out;
}
const children = (el: Element, name?: string): Element[] => elements(el).filter(n => WORD_NS.has(n.namespaceURI ?? '') && (!name || n.localName === name));
function child(el: Element | undefined, name: string): Element | undefined {
  for (let n = el?.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && (n as Element).localName === name && WORD_NS.has((n as Element).namespaceURI ?? '')) return n as Element;
  }
}
const attr = (el: Element | undefined, name = 'val') => el ? Array.from(el.attributes).find(a => a.localName === name && WORD_NS.has(a.namespaceURI ?? ''))?.value : undefined;
// Characters 0x20-0xFF of the Symbol font, as Unicode (Adobe Symbol encoding).
// NUL marks a code with no Unicode character of its own, such as a piece of a large bracket.
const SYMBOL_FONT = ' !\u2200#\u2203%&\u220b()\u2217+,\u2212./0123456789:;<=>?\u2245\u0391\u0392\u03a7\u0394\u0395\u03a6\u0393\u0397\u0399\u03d1\u039a\u039b\u039c\u039d\u039f\u03a0\u0398\u03a1\u03a3\u03a4\u03a5\u03c2\u03a9\u039e\u03a8\u0396[\u2234]\u22a5_\0\u03b1\u03b2\u03c7\u03b4\u03b5\u03c6\u03b3\u03b7\u03b9\u03d5\u03ba\u03bb\u03bc\u03bd\u03bf\u03c0\u03b8\u03c1\u03c3\u03c4\u03c5\u03d6\u03c9\u03be\u03c8\u03b6{|}\u223c\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\u20ac\u03d2\u2032\u2264\u2044\u221e\u0192\u2663\u2666\u2665\u2660\u2194\u2190\u2191\u2192\u2193\u00b0\u00b1\u2033\u2265\u00d7\u221d\u2202\u2022\u00f7\u2260\u2261\u2248\u2026\0\0\u21b5\u2135\u2111\u211c\u2118\u2297\u2295\u2205\u2229\u222a\u2283\u2287\u2284\u2282\u2286\u2208\u2209\u2220\u2207\0\0\0\u220f\u221a\u22c5\u00ac\u2227\u2228\u21d4\u21d0\u21d1\u21d2\u21d3\u25ca\u2329\0\0\0\u2211\0\0\0\0\0\0\0\0\0\0\0\u232a\u222b\u2320\0\u2321\0\0\0\0\0\0\0\0\0\0';
// A w:sym names a code in a symbol font: 0x20-0xFF, or the same code moved to U+F020-U+F0FF.
function symbolChar(font: string | undefined, code: string | undefined): { text: string; font?: string } | undefined {
  if (!font || !code || !/^[0-9a-f]{2,4}$/i.test(code)) return undefined;
  const value = parseInt(code, 16);
  const index = value >= 0xf020 && value <= 0xf0ff ? value - 0xf000 : value >= 0x20 && value <= 0xff ? value : undefined;
  if (index === undefined) return undefined;
  const name = font.trim().toLowerCase();
  if (name === 'symbol') {
    const text = SYMBOL_FONT[index - 0x20];
    return text && text !== '\0' ? { text } : undefined;
  }
  // Word and 한글 both keep a Wingdings character as U+F000 plus its code in the Wingdings font.
  if (name === 'wingdings') return { text: String.fromCharCode(0xf000 + index), font: 'Wingdings' };
  return undefined;
}
const numeric = (value: string | undefined, min: number, max: number) => value !== undefined && /^-?\d+(?:\.\d+)?$/.test(value) && +value >= min && +value <= max ? +value : undefined;

function xml(bytes: Uint8Array, name: string): Element {
  try {
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
    const source = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    if (/<!DOCTYPE|<!ENTITY/i.test(source) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(source)) throw new Error('허용하지 않는 XML 선언 또는 문자');
    const fail = (message: string) => { throw new Error(message); };
    const document = new DOMParser({ errorHandler: { warning: fail, error: fail, fatalError: fail } }).parseFromString(source, 'application/xml');
    let count = 0;
    const stack = [{ el: document.documentElement, depth: 0 }];
    while (stack.length) {
      const { el, depth } = stack.pop()!;
      if (++count > 100_000 || depth > 64) throw new Error('XML 구조 한도 초과');
      for (let node = el.firstChild; node; node = node.nextSibling) {
        if (node.nodeType === 1) stack.push({ el: node as Element, depth: depth + 1 });
      }
    }
    return document.documentElement;
  } catch { throw new Error(`${name} XML이 손상되었거나 지원 한도를 넘었습니다. 원본은 변경하지 않았습니다.`); }
}

// 중앙 목록과 스트림이 읽는 로컬 헤더의 이름이 다르면
// 본문 대신 다른 파일이 열릴 수 있습니다.
function checkLocalNames(bytes: Uint8Array, entries: number) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fail = () => { throw new Error('DOCX ZIP의 파일 목록이 손상되었습니다.'); };
  const u16 = (at: number) => at + 2 <= bytes.length ? view.getUint16(at, true) : fail();
  const u32 = (at: number) => at + 4 <= bytes.length ? view.getUint32(at, true) : fail();
  const u64 = (at: number) => at + 8 <= bytes.length ? Number(view.getBigUint64(at, true)) : fail();
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) fail();
  let count = u16(end + 10), offset = u32(end + 16);
  if (count === 0xffff || offset === 0xffffffff) {
    if (end < 20 || u32(end - 20) !== 0x07064b50) fail();
    const record = u64(end - 12);
    if (u32(record) !== 0x06064b50) fail();
    count = u64(record + 32); offset = u64(record + 48);
  }
  if (count !== entries) fail();
  const directory = offset;
  for (let i = 0; i < count; i++) {
    if (u32(offset) !== 0x02014b50) fail();
    const nameLength = u16(offset + 28), extraLength = u16(offset + 30), commentLength = u16(offset + 32);
    let local = u32(offset + 42);
    if (local === 0xffffffff) {
      // ZIP64 extra field: sizes first when they overflow, then the header offset.
      let field = offset + 46 + nameLength;
      const skip = (u32(offset + 24) === 0xffffffff ? 8 : 0) + (u32(offset + 20) === 0xffffffff ? 8 : 0);
      for (local = -1; field + 4 <= offset + 46 + nameLength + extraLength; field += 4 + u16(field + 2)) {
        if (u16(field) === 1) {
          if (u16(field + 2) < skip + 8 || field + 4 + skip + 8 > offset + 46 + nameLength + extraLength) fail();
          local = u64(field + 4 + skip);
          break;
        }
      }
      if (local < 0) fail();
    }
    if (local + 30 + nameLength > directory || u32(local) !== 0x04034b50 || u16(local + 26) !== nameLength) fail();
    for (let j = 0; j < nameLength; j++) if (bytes[local + 30 + j] !== bytes[offset + 46 + j]) fail();
    offset += 46 + nameLength + extraLength + commentLength;
  }
}

function docxParts(bytes: Uint8Array) {
  const sizes = new Map<string, number>();
  let count = 0, total = 0;
  try {
    // Inspect central-directory sizes without allocating their advertised contents.
    unzipSync(bytes, { filter(file) {
      if (sizes.has(file.name)) throw new Error('DOCX ZIP에 중복된 파일 이름이 있습니다.');
      sizes.set(file.name, file.originalSize);
      if (file.name.startsWith('/') || file.name.includes('\\') || file.name.split('/').some(p => p === '..' || p === '.') || /^[a-z]:/i.test(file.name)) throw new Error('DOCX ZIP에 안전하지 않은 경로가 있습니다.');
      total += file.originalSize;
      if (++count > 10_000 || total > 256 * 1024 * 1024 || file.originalSize > 64 * 1024 * 1024) throw new Error('DOCX 압축 해제 한도를 초과했습니다.');
      return false;
    } });
    checkLocalNames(bytes, sizes.size);
    // ZIP 순서와 관계없이 본문과 스타일의 경로를 확인한 뒤 필요한 항목만 풉니다.
    const entries = new Map<string, UnzipFile>();
    const stream = new Unzip(file => {
      if (entries.has(file.name) || !sizes.has(file.name)) throw new Error('DOCX ZIP의 파일 목록이 손상되었습니다.');
      entries.set(file.name, file);
    });
    stream.register(UnzipInflate);
    for (let offset = 0; offset < bytes.length; offset += 1024) stream.push(bytes.subarray(offset, offset + 1024), offset + 1024 >= bytes.length);
    let actual = 0;
    const read = (name: string) => {
      // A relationship can spell a part with different ASCII case. Only use an unambiguous match.
      if (!entries.has(name)) {
        const fold = (path: string) => path.replace(/[A-Z]/g, ch => ch.toLowerCase());
        const target = fold(name);
        const matches = [...entries.keys()].filter(key => fold(key) === target);
        if (matches.length !== 1) return undefined;
        name = matches[0];
      }
      const file = entries.get(name);
      if (!file) return undefined;
      if (sizes.get(name)! > 8 * 1024 * 1024) throw new Error('DOCX 압축 해제 한도를 초과했습니다.');
      let data: Uint8Array | undefined;
      let size = 0;
      const chunks: Uint8Array[] = [];
      file.ondata = (error, chunk, final) => {
        if (error) throw error;
        size += chunk.length; actual += chunk.length;
        if (size > 8 * 1024 * 1024 || actual > 24 * 1024 * 1024) throw new Error('DOCX 압축 해제 한도를 초과했습니다.');
        chunks.push(chunk);
        if (final) {
          if (file.originalSize !== undefined && file.originalSize !== size) throw new Error('DOCX ZIP의 압축 크기가 손상되었습니다.');
          const out = new Uint8Array(size);
          let offset = 0;
          for (const part of chunks) { out.set(part, offset); offset += part.length; }
          data = out;
        }
      };
      file.start();
      return data;
    };
    const types = read('[Content_Types].xml');
    const mainName = relationTarget(read('_rels/.rels'), '_rels/.rels', '', relationTypes('officeDocument')) ?? 'word/document.xml';
    const main = read(mainName);
    if (!main || !types) throw new Error('DOCX 본문이 없습니다.');
    const folder = mainName.slice(0, mainName.lastIndexOf('/') + 1);
    const rels = `${folder}_rels/${mainName.slice(folder.length)}.rels`;
    const stylesName = relationTarget(read(rels), rels, folder, relationTypes('styles')) ?? 'word/styles.xml';
    return { mainName, main, types, stylesName, styles: read(stylesName) };
  } catch (error) { throw new Error(error instanceof Error && /DOCX/.test(error.message) ? error.message : 'DOCX ZIP이 손상되었거나 암호로 보호되어 가져올 수 없습니다.'); }
}

interface Format { marks: Record<string, boolean>; text: Record<string, string>; paragraph: Record<string, string | number | boolean> }
const emptyFormat = (): Format => ({ marks: {}, text: {}, paragraph: {} });
function format(base: Format, rPr?: Element, pPr?: Element): Format {
  if (!rPr && !pPr) return base;
  const out: Format = { marks: { ...base.marks }, text: { ...base.text }, paragraph: { ...base.paragraph } };
  for (const [name, mark] of [['b', 'bold'], ['i', 'italic'], ['u', 'underline'], ['strike', 'strike']]) {
    const node = child(rPr, name);
    if (node) out.marks[mark] = !['0', 'false', 'off', 'none'].includes(attr(node) ?? 'true');
  }
  const font = attr(child(rPr, 'rFonts'), 'eastAsia') ?? attr(child(rPr, 'rFonts'), 'ascii');
  if (font && font.length <= 200) out.text.fontFamily = font;
  const size = numeric(attr(child(rPr, 'sz')), 2, 800);
  if (size !== undefined) out.text.fontSize = `${size / 2}pt`;
  const color = attr(child(rPr, 'color'));
  if (color && /^[0-9a-f]{6}$/i.test(color)) out.text.color = `#${color}`;
  const fill = attr(child(rPr, 'shd'), 'fill');
  if (fill && /^[0-9a-f]{6}$/i.test(fill)) out.text.backgroundColor = `#${fill}`;
  const align = attr(child(pPr, 'jc'));
  if (align && ['left', 'center', 'right', 'both', 'distribute', 'start', 'end'].includes(align)) out.paragraph.textAlign = ({ both: 'justify', distribute: 'justify', start: 'left', end: 'right' } as Record<string, string>)[align] ?? align;
  const pageBreak = child(pPr, 'pageBreakBefore');
  if (pageBreak) out.paragraph.pageBreakBefore = !['0', 'false', 'off'].includes(attr(pageBreak) ?? 'true');
  for (const [name, target] of [['before', 'spaceBefore'], ['after', 'spaceAfter']]) {
    const value = numeric(attr(child(pPr, 'spacing'), name), 0, 63360);
    if (value !== undefined) out.paragraph[target] = value / 20;
  }
  for (const [name, target] of [['left', 'marginLeft'], ['right', 'marginRight'], ['firstLine', 'textIndent'], ['hanging', 'textIndent']]) {
    const value = numeric(attr(child(pPr, 'ind'), name), -31680, 31680);
    if (value !== undefined) out.paragraph[target] = value / (name === 'hanging' ? -20 : 20);
  }
  return out;
}

// Word may store the same shape in DrawingML and VML. Read just one representation.
function* contentChildren(el: Element, inShape = false): Iterable<Element> {
  for (const node of elements(el)) {
    if (WORD_NS.has(node.namespaceURI ?? '') || isMath(node)) yield node;
    else if (node.namespaceURI === MC_NS && node.localName === 'AlternateContent') {
      const branches = elements(node).filter(branch => branch.namespaceURI === MC_NS);
      const selected = branches.find(branch => {
        const requires = branch.getAttribute('Requires')?.trim();
        return branch.localName === 'Choice' && requires && requires.split(/\s+/).every(prefix => CONTENT_NS.has(branch.lookupNamespaceURI(prefix) ?? ''));
      }) ?? branches.find(branch => branch.localName === 'Fallback');
      if (selected) yield* contentChildren(selected, inShape);
    } else if (inShape) yield* contentChildren(node, true);
  }
}

// Follow content wrappers only, so a nested table's rows stay in their own cell.
function* tableChildren(el: Element, name: 'tr' | 'tc', depth = 0): Iterable<Element> {
  if (depth > 16) throw new Error('DOCX 표와 본문 중첩 한도를 초과했습니다.');
  for (const node of contentChildren(el)) {
    if (node.localName === name) yield node;
    else if (BLOCK_WRAPPERS.has(node.localName ?? '')) yield* tableChildren(node, name, depth + 1);
  }
}

const RELS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const relationTypes = (type: string) => [`http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}`, `http://purl.oclc.org/ooxml/officeDocument/relationships/${type}`];

// Resolve a relationship target inside the package, as OPC does: relative to the
// source part's folder, or from the package root when it starts with a slash.
function relationTarget(rels: Uint8Array | undefined, relsName: string, base: string, types: string[]): string | undefined {
  if (!rels) return undefined;
  const root = xml(rels, relsName);
  const target = elements(root)
    .find(el => el.localName === 'Relationship' && el.namespaceURI === RELS_NS && types.includes(el.getAttribute('Type') ?? '') && el.getAttribute('TargetMode') !== 'External')?.getAttribute('Target');
  if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.includes('\\') || /[?#]/.test(target)) return undefined;
  const parts = (target.startsWith('/') ? target.slice(1) : base + target).split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '..') { if (!out.length) return undefined; out.pop(); }
    else if (part && part !== '.') out.push(part);
  }
  return out.length ? out.join('/') : undefined;
}

interface DocxEquation { node: JSONContent; equation?: EquationScript; baseUnit: number }
interface DocxImport { content: JSONContent; empty: boolean; equations: DocxEquation[] }

/** Font size of an equation in 1/100 pt: its first run's size, else the paragraph's. */
function equationBaseUnit(math: Element, current: Format): number {
  const firstSize = (el: Element): Element | undefined => {
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType !== 1) continue;
      const item = n as Element;
      if (el.localName === 'rPr' && item.localName === 'sz' && WORD_NS.has(item.namespaceURI ?? '')) return item;
      const found = firstSize(item);
      if (found) return found;
    }
  };
  const size = numeric(attr(firstSize(math)), 2, 800);
  if (size !== undefined) return Math.round(size * 50);
  const pt = /^(\d+(?:\.\d+)?)pt$/.exec(current.text.fontSize ?? '');
  return pt ? Math.round(Number(pt[1]) * 100) : 1000;
}

function importDocx(bytes: Uint8Array, warnings: string[]): DocxImport {
  const MAIN_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
  const { mainName, main, types, stylesName, styles: styleBytes } = docxParts(bytes);
  const typeEntries = elements(xml(types, '[Content_Types].xml'));
  // Content types match part names and extensions without regard to case.
  // An Override wins over a Default for the same part.
  const override = typeEntries.find(el => el.localName === 'Override' && el.getAttribute('PartName')?.toLowerCase() === `/${mainName}`.toLowerCase());
  const extension = mainName.includes('.') ? mainName.slice(mainName.lastIndexOf('.') + 1).toLowerCase() : '';
  const fallback = typeEntries.find(el => el.localName === 'Default' && el.getAttribute('Extension')?.toLowerCase() === extension);
  if ((override ?? fallback)?.getAttribute('ContentType') !== MAIN_TYPE) throw new Error('일반 DOCX 문서가 아닙니다. 매크로 문서는 DOCX로 별도 저장해 주세요.');
  const root = xml(main, mainName);
  if (root.localName !== 'document' || !WORD_NS.has(root.namespaceURI ?? '')) throw new Error('DOCX 본문 형식이 올바르지 않습니다.');
  const body = child(root, 'body');
  if (!body) throw new Error('DOCX 본문이 없습니다.');
  const stylesRoot = styleBytes && xml(styleBytes, stylesName);
  const styles = new Map(stylesRoot ? children(stylesRoot, 'style').map(el => [attr(el, 'styleId'), el]) : []);
  styles.delete(undefined);
  const defaults = stylesRoot ? child(stylesRoot, 'docDefaults') : undefined;
  const base = format(emptyFormat(), child(child(defaults, 'rPrDefault'), 'rPr'), child(child(defaults, 'pPrDefault'), 'pPr'));
  const defaultStyle = [...styles.values()].find(el => attr(el, 'type') === 'paragraph' && attr(el, 'default') === '1');
  function style(id: string | undefined, current = base, depth = 0): Format {
    const el = styles.get(id);
    if (!el) return current;
    if (depth > 16) throw new Error('DOCX 스타일 연결이 순환하거나 너무 깊습니다.');
    return format(style(attr(child(el, 'basedOn')), current, depth + 1), child(el, 'rPr'), child(el, 'pPr'));
  }
  let textLength = 0, blocksCount = 0, cellCount = 0;
  let hasRuby = false;
  let hasCheckbox = false;
  let hasTextBox = false;
  const equations: DocxEquation[] = [];
  // Each m:oMath becomes one equation. Its place is kept until the engine has checked it.
  const equation = (math: Element, current: Format): JSONContent => {
    const node: JSONContent = { type: 'hwpxEquation', attrs: {} };
    equations.push({ node, equation: ommlScript(math), baseUnit: equationBaseUnit(math, current) });
    return node;
  };
  const mathContent = (el: Element, current: Format): JSONContent[] => {
    if (el.localName === 'oMath') return [equation(el, current)];
    // A display equation (m:oMathPara) holds one or more lines.
    const out: JSONContent[] = [];
    const lines = mathChildren(el, 'oMath');
    if (!lines.length) return [equation(el, current)];
    for (const line of lines) {
      if (out.length) out.push({ type: 'hardBreak' });
      out.push(equation(line, current));
    }
    return out;
  };
  let hasSymbol = false;
  const text = (value: string, current: Format): JSONContent[] => {
    textLength += value.length;
    if (textLength > MAX_TEXT) throw new Error('가져올 텍스트가 200만 자 한도를 초과했습니다.');
    const marks: NonNullable<JSONContent['marks']> = Object.entries(current.marks).filter(([, yes]) => yes).map(([type]) => ({ type }));
    if (Object.keys(current.text).length) marks.push({ type: 'textStyle', attrs: current.text });
    return value ? [{ type: 'text', text: value, ...(marks.length ? { marks } : {}) }] : [];
  };
  const boxEdge = Symbol('boxEdge');
  type Inline = JSONContent | typeof boxEdge;
  type Field = { box: Element | undefined; visible: boolean; blanks: JSONContent[] };
  function fieldText(value: string, current: Format, fields: Field[]) {
    const nodes = text(value, current);
    if (/[^\s\u200b]/.test(value)) fields.forEach(field => { field.visible = true; });
    else {
      const top = fields.at(-1);
      if (top?.box && !top.visible) top.blanks.push(...nodes);
    }
    return nodes;
  }
  function inline(el: Element, current: Format, fields: Field[] = []): Inline[] {
    const out: Inline[] = [];
    for (const node of contentChildren(el)) {
      if (isMath(node)) out.push(...mathContent(node, current));
      else if (node.localName === 'r') out.push(...inline(node, format(style(attr(child(child(node, 'rPr'), 'rStyle')), current), child(node, 'rPr')), fields));
      else if (node.localName === 'drawing' || node.localName === 'pict') {
        const contents: JSONContent[] = [];
        const append = (block: JSONContent) => {
          if (block.type === 'paragraph') {
            if (contents.length) contents.push({ type: 'hardBreak' });
            contents.push(...(block.content ?? []));
          } else block.content?.forEach(append);
        };
        for (const box of contentChildren(node, true)) {
          if (box.localName !== 'txbxContent') continue;
          hasTextBox = true;
          blocks(box).forEach(append);
        }
        if (contents.length) out.push(boxEdge, ...contents, boxEdge);
      }
      else if (node.localName === 'fldChar') {
        // A field can span runs. Keep any visible result instead of inserting a second box.
        const type = attr(node, 'fldCharType');
        if (type === 'begin') fields.push({ box: child(child(node, 'ffData'), 'checkBox'), visible: false, blanks: [] });
        else if (type === 'end') {
          const field = fields.pop();
          if (field?.box) {
            hasCheckbox = true;
            if (!field.visible) {
              const state = child(field.box, 'checked') ?? child(field.box, 'default');
              const checked = state && !['0', 'false', 'off'].includes(attr(state) ?? 'true');
              const symbol = checked ? '☑' : '☐';
              if (field.blanks.length) {
                field.blanks[0].text = symbol;
                for (let i = 1; i < field.blanks.length; i++) field.blanks[i].text = '';
              } else out.push(...text(symbol, current));
              fields.forEach(outer => { outer.visible = true; });
            }
          }
        }
      }
      else if (node.localName === 't') out.push(...fieldText(node.textContent ?? '', current, fields));
      else if (node.localName === 'tab') out.push(...text('\t', current));
      else if (node.localName === 'br' || node.localName === 'cr') out.push({ type: 'hardBreak' });
      else if (node.localName === 'noBreakHyphen') {
        fields.forEach(field => { field.visible = true; });
        out.push(...text('\u2011', current));
      }
      else if (node.localName === 'softHyphen') out.push(...text('\u00ad', current));
      else if (node.localName === 'sym') {
        const symbol = symbolChar(attr(node, 'font'), attr(node, 'char'));
        if (!symbol) hasSymbol = true;
        // Wingdings maps U+F020 to its space glyph. A blank field result must not hide the checkbox state.
        else if (fields.at(-1)?.box && symbol.font === 'Wingdings' && symbol.text === '\uf020') out.push(...fieldText(' ', current, fields));
        else {
          // The run's own font is for its other characters; a Symbol character now has its Unicode form.
          const look = { ...current.text };
          if (symbol.font) look.fontFamily = symbol.font;
          else if (look.fontFamily?.trim().toLowerCase() === 'symbol') delete look.fontFamily;
          out.push(...fieldText(symbol.text, { ...current, text: look }, fields));
        }
      }
      else if (node.localName === 'ruby') {
        // Keep the editable text but do not insert the pronunciation as body text.
        hasRuby = true;
        const baseText = child(node, 'rubyBase');
        if (baseText) out.push(...inline(baseText, current, fields));
      }
      else if (['hyperlink', 'ins', 'moveTo', 'sdt', 'sdtContent', 'smartTag', 'customXml', 'fldSimple', 'dir', 'bdo'].includes(node.localName ?? '')) out.push(...inline(node, current, fields));
    }
    return out;
  }
  // Resolve boundaries after joining runs, so a box at the edge of a run
  // still separates words without duplicating explicit paragraph breaks.
  function paragraphContent(el: Element, current: Format): JSONContent[] {
    const out: JSONContent[] = [];
    let boundary = false;
    for (const item of inline(el, current)) {
      if (item === boxEdge) { boundary = true; continue; }
      if (item.type === 'text' && !item.text) continue;
      if (boundary && out.length && out.at(-1)?.type !== 'hardBreak' && item.type !== 'hardBreak') {
        out.push({ type: 'hardBreak' });
      }
      boundary = false;
      out.push(item);
    }
    return out;
  }
  function blocks(el: Element, depth = 0): JSONContent[] {
    if (depth > 16) throw new Error('DOCX 표와 본문 중첩 한도를 초과했습니다.');
    const out: JSONContent[] = [];
    for (const node of contentChildren(el)) {
      if (++blocksCount > 20_000) throw new Error('DOCX 문단 수 한도를 초과했습니다.');
      if (isMath(node)) out.push({ type: 'paragraph', attrs: { textAlign: 'center' }, content: mathContent(node, base) });
      else if (node.localName === 'p') {
        const props = child(node, 'pPr');
        const current = format(style(attr(child(props, 'pStyle')) ?? attr(defaultStyle, 'styleId')), child(props, 'rPr'), props);
        const content = paragraphContent(node, current);
        const attrs = { ...current.paragraph };
        // A paragraph that is only a display equation takes the equation's alignment (centred by default).
        const display = content.length && content.every(c => c.type === 'hwpxEquation' || c.type === 'hardBreak')
          && [...contentChildren(node)].find(c => isMath(c) && c.localName === 'oMathPara');
        if (display) {
          const jc = mathChildren(mathChildren(display, 'oMathParaPr')[0] ?? display, 'jc')[0];
          const value = jc && Array.from(jc.attributes).find(a => a.localName === 'val')?.value;
          attrs.textAlign = value === 'left' ? 'left' : value === 'right' ? 'right' : 'center';
        }
        out.push({ type: 'paragraph', attrs, content });
      } else if (node.localName === 'tbl') {
        const rows: JSONContent[] = [];
        const widths: number[] = [];
        const addEmptyCells = (cells: JSONContent[], count: number) => {
          cellCount += count;
          if (cellCount > 10_000) throw new Error('DOCX 표 셀 수 한도를 초과했습니다.');
          for (let i = 0; i < count; i++) {
            cells.push({ type: 'tableCell', attrs: { colspan: 1, rowspan: 1 }, content: [{ type: 'paragraph' }] });
          }
        };
        let above = new Map<number, JSONContent>();
        for (const tr of tableChildren(node, 'tr')) {
          // Skip removed rows before padding. A vertical continuation is still a real tc.
          const visibleCells = [...tableChildren(tr, 'tc')];
          if (!visibleCells.length) continue;
          const cells: JSONContent[] = [];
          const next = new Map<number, JSONContent>();
          const rowProps = child(tr, 'trPr');
          let col = 0;
          // DOCX may omit cells at either edge. Preserve their grid positions
          // for vertical merges and for the rectangular HWPX table.
          const pad = (edge: 'gridBefore' | 'gridAfter') => {
            const omitted = child(rowProps, edge);
            if (!omitted) return;
            const count = numeric(attr(omitted), 0, 10_000);
            if (count === undefined || !Number.isInteger(count)) throw new Error('DOCX 표의 생략된 열 수가 올바르지 않습니다.');
            addEmptyCells(cells, count);
            col += count;
          };
          pad('gridBefore');
          for (const tc of visibleCells) {
            if (++cellCount > 10_000) throw new Error('DOCX 표 셀 수 한도를 초과했습니다.');
            const props = child(tc, 'tcPr');
            const span = attr(child(props, 'gridSpan'));
            const colspan = span === undefined ? 1 : numeric(span, 1, 100);
            if (!colspan || !Number.isInteger(colspan)) throw new Error('DOCX 표의 셀 병합 정보가 올바르지 않습니다.');
            const merge = child(props, 'vMerge');
            const firstEquation = equations.length;
            const content = blocks(tc, depth + 1);
            const original = merge && attr(merge) !== 'restart' ? above.get(col) : undefined;
            if (original) {
              if (original.attrs?.colspan !== colspan || content.some(p => JSON.stringify(p.content).includes('"text":'))) throw new Error('DOCX 표의 세로 병합 정보를 안전하게 읽지 못했습니다.');
              // The continuation cell is not emitted. Its equations must count as omitted.
              for (let i = firstEquation; i < equations.length; i++) equations[i].equation = undefined;
              original.attrs!.rowspan++;
              next.set(col, original);
            } else {
              const cell: JSONContent = { type: 'tableCell', attrs: { colspan, rowspan: 1 }, content: content.length ? content : [{ type: 'paragraph' }] };
              cells.push(cell);
              if (merge) next.set(col, cell);
            }
            col += colspan;
          }
          pad('gridAfter');
          widths.push(col);
          rows.push({ type: 'tableRow', content: cells }); above = next;
        }
        // gridAfter 없이 짧게 끝난 행도 병합된 열을 포함한 전체 너비에 맞춥니다.
        const width = Math.max(0, ...widths);
        rows.forEach((row, index) => addEmptyCells(row.content!, width - widths[index]));
        if (rows.length) out.push({ type: 'table', content: rows });
      } else if (BLOCK_WRAPPERS.has(node.localName ?? '')) out.push(...blocks(node, depth + 1));
    }
    return out;
  }
  const content = blocks(body);
  if (hasRuby) warnings.push('덧말이 붙은 본문은 가져왔지만 발음 등을 표시하는 덧말은 보존하지 않습니다.');
  if (hasCheckbox) warnings.push('DOCX 확인란의 선택 상태를 일반 문자로 가져왔습니다. 원본과 비교해 주세요.');
  if (hasSymbol) warnings.push('가져오지 못한 DOCX 기호 글꼴 문자가 있습니다.');
  if (hasTextBox) warnings.push('DOCX 글상자 안의 글을 본문으로 가져왔습니다. 글상자의 위치와 모양, 안쪽 표의 구조는 보존하지 않습니다.');
  return { content: { type: 'doc', content }, empty: !textLength, equations };
}

/** Gives each converted equation its engine size, and leaves out the rest. Returns the number kept. */
async function placeEquations(content: JSONContent, equations: DocxEquation[], options: OfficeImportOptions | undefined, warnings: string[]): Promise<number> {
  if (!equations.length) return 0;
  let render: EquationRenderer | undefined;
  if (equations.some(e => e.equation)) {
    try { render = await options?.equations?.(); } catch { render = undefined; }
  }
  // Reuse only a successful check in this document, with the same source expectations and size.
  const measured = new Map<string, { width: number; height: number }>();
  let kept = 0;
  for (const item of equations) {
    let size: { width: number; height: number } | undefined;
    if (item.equation && render) {
      const key = JSON.stringify([item.baseUnit, item.equation]);
      size = measured.get(key);
      if (!size) {
        try { size = measureEquation(render(item.equation.script, item.baseUnit), item.equation); } catch { size = undefined; }
        if (size) measured.set(key, size);
      }
    }
    if (size) {
      item.node.attrs = { script: item.equation!.script, width: size.width, height: size.height, baseUnit: item.baseUnit };
      kept++;
    } else item.node.type = 'droppedEquation';
  }
  const prune = (node: JSONContent) => {
    if (!node.content) return;
    node.content = node.content.filter(c => c.type !== 'droppedEquation');
    node.content.forEach(prune);
  };
  if (kept !== equations.length) prune(content);
  const left = equations.length - kept;
  if (left) warnings.push(`DOCX 수식 ${left}개를 가져오지 못했습니다.`);
  return kept;
}

async function docxContent(bytes: Uint8Array, warnings: string[], options: OfficeImportOptions | undefined): Promise<JSONContent> {
  const notes: string[] = [];
  const result = importDocx(bytes, notes);
  const kept = await placeEquations(result.content, result.equations, options, warnings);
  if (result.empty && !kept) throw new Error('DOCX에서 가져올 수 있는 텍스트가 없습니다. 그림·개체만 있는 문서는 지원하지 않습니다.');
  warnings.push(...notes);
  return result.content;
}

export async function importOffice(bytes: Uint8Array, name: string, options?: OfficeImportOptions): Promise<OfficeImportResult> {
  if (!bytes.length || bytes.length > 32 * 1024 * 1024) throw new Error('문서는 0바이트보다 크고 32MB 이하여야 합니다. 원본은 변경하지 않았습니다.');
  const extension = /\.(docx|pdf)$/i.exec(name)?.[1].toLowerCase();
  if (!extension) throw new Error('DOCX 또는 PDF 파일을 선택해 주세요.');
  if (extension === 'docx' && bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error('암호로 보호된 DOCX는 가져올 수 없습니다. 암호를 해제한 DOCX로 별도 저장해 주세요.');
  const warnings = [`원본 ${extension.toUpperCase()}는 변경하지 않습니다. 편집 내용은 HWPX로 별도 저장합니다.`];
  const content = extension === 'docx' ? await docxContent(bytes, warnings, options) : await pdfText(bytes, warnings);
  warnings.push(extension === 'docx'
    ? 'DOCX의 본문·기본 글자 서식·표를 가져왔습니다. 목록 번호·그림·머리말·꼬리말·각주·고급 개체와 일부 서식·쪽 배치는 보존하지 않습니다. 변경 추적은 삽입된 내용을 기준으로 가져옵니다. 원본과 비교해 주세요.'
    : 'PDF의 텍스트를 편집 가능한 문서로 가져왔습니다. 그림·표 구조·글자 서식과 원래 쪽 배치는 보존하지 않으며, 단·표가 있는 문서는 읽는 순서가 달라질 수 있습니다.');
  const converted = saveHwpx(createDocument(), content);
  if (converted.length > 32 * 1024 * 1024) throw new Error('변환된 HWPX가 32MB를 초과하여 열지 않았습니다.');
  return { bytes: converted, name: `${name.replace(/\.(docx|pdf)$/i, '')} (${extension.toUpperCase()} 가져오기).hwpx`, warnings };
}
