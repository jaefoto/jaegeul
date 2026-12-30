import type { JSONContent } from '@tiptap/core';
import { DOMParser } from '@xmldom/xmldom';
import { unzipSync, Unzip, UnzipInflate } from 'fflate';
import { createDocument, saveHwpx } from './hwpx';
import { pdfText } from './pdf-import';

export interface OfficeImportResult { bytes: Uint8Array; name: string; warnings: string[] }
const MAX_TEXT = 2_000_000;
const WORD_NS = new Set(['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main']);
const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const CONTENT_NS = new Set([
  ...WORD_NS, 'urn:schemas-microsoft-com:vml',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingShape',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup',
]);
const BLOCK_WRAPPERS = new Set(['sdt', 'sdtContent', 'customXml', 'ins', 'moveTo']);
type Element = ReturnType<DOMParser['parseFromString']>['documentElement'];
const elements = (el: Element): Element[] => Array.from(el.childNodes).filter((n): n is Element => n.nodeType === 1);
const children = (el: Element, name?: string): Element[] => elements(el).filter(n => WORD_NS.has(n.namespaceURI ?? '') && (!name || n.localName === name));
const child = (el: Element | undefined, name: string) => el && children(el, name)[0];
const attr = (el: Element | undefined, name = 'val') => el ? Array.from(el.attributes).find(a => a.localName === name && WORD_NS.has(a.namespaceURI ?? ''))?.value : undefined;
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
      for (const node of Array.from(el.childNodes)) if (node.nodeType === 1) stack.push({ el: node as Element, depth: depth + 1 });
    }
    return document.documentElement;
  } catch { throw new Error(`${name} XML이 손상되었거나 지원 한도를 넘었습니다. 원본은 변경하지 않았습니다.`); }
}

function docxParts(bytes: Uint8Array) {
  const wanted = new Set(['[Content_Types].xml', 'word/document.xml', 'word/styles.xml']);
  const names = new Set<string>();
  let count = 0, total = 0;
  try {
    // Inspect central-directory sizes without allocating their advertised contents.
    unzipSync(bytes, { filter(file) {
      if (names.has(file.name)) throw new Error('DOCX ZIP에 중복된 파일 이름이 있습니다.');
      names.add(file.name);
      if (file.name.startsWith('/') || file.name.includes('\\') || file.name.split('/').some(p => p === '..' || p === '.') || /^[a-z]:/i.test(file.name)) throw new Error('DOCX ZIP에 안전하지 않은 경로가 있습니다.');
      total += file.originalSize;
      if (++count > 10_000 || total > 256 * 1024 * 1024 || file.originalSize > 64 * 1024 * 1024 || (wanted.has(file.name) && file.originalSize > 8 * 1024 * 1024)) throw new Error('DOCX 압축 해제 한도를 초과했습니다.');
      return false;
    } });
    const files: Record<string, Uint8Array> = Object.create(null);
    const seen = new Set<string>();
    let actual = 0;
    const stream = new Unzip(file => {
      if (seen.has(file.name) || !names.has(file.name)) throw new Error('DOCX ZIP의 파일 목록이 손상되었습니다.');
      seen.add(file.name);
      if (!wanted.has(file.name)) return;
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
          files[file.name] = out;
        }
      };
      file.start();
    });
    stream.register(UnzipInflate);
    for (let offset = 0; offset < bytes.length; offset += 1024) stream.push(bytes.subarray(offset, offset + 1024), offset + 1024 >= bytes.length);
    if (!files['word/document.xml'] || !files['[Content_Types].xml']) throw new Error('DOCX 본문이 없습니다.');
    return files;
  } catch (error) { throw new Error(error instanceof Error && /DOCX/.test(error.message) ? error.message : 'DOCX ZIP이 손상되었거나 암호로 보호되어 가져올 수 없습니다.'); }
}

interface Format { marks: Record<string, boolean>; text: Record<string, string>; paragraph: Record<string, string | number | boolean> }
const emptyFormat = (): Format => ({ marks: {}, text: {}, paragraph: {} });
function format(base: Format, rPr?: Element, pPr?: Element): Format {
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
    if (WORD_NS.has(node.namespaceURI ?? '')) yield node;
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

function importDocx(bytes: Uint8Array, warnings: string[]): JSONContent {
  const files = docxParts(bytes);
  const contentTypes = xml(files['[Content_Types].xml'], '[Content_Types].xml');
  const overrides = Array.from(contentTypes.childNodes).filter(n => n.nodeType === 1) as Element[];
  if (!overrides.some(el => el.localName === 'Override' && el.getAttribute('PartName') === '/word/document.xml' && el.getAttribute('ContentType') === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml')) throw new Error('일반 DOCX 문서가 아닙니다. 매크로 문서는 DOCX로 별도 저장해 주세요.');
  const root = xml(files['word/document.xml'], 'word/document.xml');
  if (root.localName !== 'document' || !WORD_NS.has(root.namespaceURI ?? '')) throw new Error('DOCX 본문 형식이 올바르지 않습니다.');
  const body = child(root, 'body');
  if (!body) throw new Error('DOCX 본문이 없습니다.');
  const stylesRoot = files['word/styles.xml'] && xml(files['word/styles.xml'], 'word/styles.xml');
  const styles = new Map(stylesRoot ? children(stylesRoot, 'style').map(el => [attr(el, 'styleId'), el]) : []);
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
  function inline(el: Element, current: Format, fields: Field[] = []): Inline[] {
    const out: Inline[] = [];
    for (const node of contentChildren(el)) {
      if (node.localName === 'r') out.push(...inline(node, format(style(attr(child(child(node, 'rPr'), 'rStyle')), current), child(node, 'rPr')), fields));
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
      else if (node.localName === 't') {
        const value = node.textContent ?? '';
        const nodes = text(value, current);
        if (/[^\s\u200b]/.test(value)) fields.forEach(field => { field.visible = true; });
        else {
          const top = fields.at(-1);
          if (top?.box && !top.visible) top.blanks.push(...nodes);
        }
        out.push(...nodes);
      }
      else if (node.localName === 'tab') out.push(...text('\t', current));
      else if (node.localName === 'br' || node.localName === 'cr') out.push({ type: 'hardBreak' });
      else if (node.localName === 'noBreakHyphen') {
        fields.forEach(field => { field.visible = true; });
        out.push(...text('\u2011', current));
      }
      else if (node.localName === 'softHyphen') out.push(...text('\u00ad', current));
      else if (node.localName === 'ruby') {
        // Keep the editable text but do not insert the pronunciation as body text.
        hasRuby = true;
        const baseText = child(node, 'rubyBase');
        if (baseText) out.push(...inline(baseText, current, fields));
      }
      else if (['hyperlink', 'ins', 'moveTo', 'sdt', 'sdtContent', 'smartTag', 'customXml', 'fldSimple'].includes(node.localName ?? '')) out.push(...inline(node, current, fields));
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
      if (node.localName === 'p') {
        const props = child(node, 'pPr');
        const current = format(style(attr(child(props, 'pStyle')) ?? attr(defaultStyle, 'styleId')), child(props, 'rPr'), props);
        out.push({ type: 'paragraph', attrs: current.paragraph, content: paragraphContent(node, current) });
      } else if (node.localName === 'tbl') {
        const rows: JSONContent[] = [];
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
            cellCount += count;
            if (cellCount > 10_000) throw new Error('DOCX 표 셀 수 한도를 초과했습니다.');
            for (let i = 0; i < count; i++) {
              cells.push({ type: 'tableCell', attrs: { colspan: 1, rowspan: 1 }, content: [{ type: 'paragraph' }] });
            }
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
            const content = blocks(tc, depth + 1);
            const original = merge && attr(merge) !== 'restart' ? above.get(col) : undefined;
            if (original) {
              if (original.attrs?.colspan !== colspan || content.some(p => JSON.stringify(p.content).includes('"text":'))) throw new Error('DOCX 표의 세로 병합 정보를 안전하게 읽지 못했습니다.');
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
          rows.push({ type: 'tableRow', content: cells }); above = next;
        }
        if (rows.length) out.push({ type: 'table', content: rows });
      } else if (BLOCK_WRAPPERS.has(node.localName ?? '')) out.push(...blocks(node, depth + 1));
    }
    return out;
  }
  const content = blocks(body);
  if (!textLength) throw new Error('DOCX에서 가져올 수 있는 텍스트가 없습니다. 그림·개체만 있는 문서는 지원하지 않습니다.');
  if (hasRuby) warnings.push('덧말이 붙은 본문은 가져왔지만 발음 등을 표시하는 덧말은 보존하지 않습니다.');
  if (hasCheckbox) warnings.push('DOCX 확인란의 선택 상태를 일반 문자로 가져왔습니다. 원본과 비교해 주세요.');
  if (hasTextBox) warnings.push('DOCX 글상자 안의 글을 본문으로 가져왔습니다. 글상자의 위치와 모양, 안쪽 표의 구조는 보존하지 않습니다.');
  return { type: 'doc', content };
}

export async function importOffice(bytes: Uint8Array, name: string): Promise<OfficeImportResult> {
  if (!bytes.length || bytes.length > 32 * 1024 * 1024) throw new Error('문서는 0바이트보다 크고 32MB 이하여야 합니다. 원본은 변경하지 않았습니다.');
  const extension = /\.(docx|pdf)$/i.exec(name)?.[1].toLowerCase();
  if (!extension) throw new Error('DOCX 또는 PDF 파일을 선택해 주세요.');
  if (extension === 'docx' && bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error('암호로 보호된 DOCX는 가져올 수 없습니다. 암호를 해제한 DOCX로 별도 저장해 주세요.');
  const warnings = [`원본 ${extension.toUpperCase()}는 변경하지 않습니다. 편집 내용은 HWPX로 별도 저장합니다.`];
  const content = extension === 'docx' ? importDocx(bytes, warnings) : await pdfText(bytes, warnings);
  warnings.push(extension === 'docx'
    ? 'DOCX의 본문·기본 글자 서식·표를 가져왔습니다. 목록 번호·그림·머리말·꼬리말·각주·고급 개체와 일부 서식·쪽 배치는 보존하지 않습니다. 변경 추적은 삽입된 내용을 기준으로 가져옵니다. 원본과 비교해 주세요.'
    : 'PDF의 텍스트를 편집 가능한 문서로 가져왔습니다. 그림·표 구조·글자 서식과 원래 쪽 배치는 보존하지 않으며, 단·표가 있는 문서는 읽는 순서가 달라질 수 있습니다.');
  const converted = saveHwpx(createDocument(), content);
  if (converted.length > 32 * 1024 * 1024) throw new Error('변환된 HWPX가 32MB를 초과하여 열지 않았습니다.');
  return { bytes: converted, name: `${name.replace(/\.(docx|pdf)$/i, '')} (${extension.toUpperCase()} 가져오기).hwpx`, warnings };
}
