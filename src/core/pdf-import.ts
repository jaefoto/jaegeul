/// <reference types="vite/client" />
import type { JSONContent } from '@tiptap/core';
import { getDocument, VerbosityLevel } from 'pdfjs-dist';
// PDF.js runs in this already-isolated, terminable worker, without nested workers.
import 'pdfjs-dist/build/pdf.worker.mjs';

// Bundle CJK maps and standard fonts so text import never depends on a CDN or installed tools.
const assetPaths = import.meta.glob('/node_modules/pdfjs-dist/{cmaps,standard_fonts}/*.{bcmap,pfb,ttf}', { eager: true, query: '?url&inline', import: 'default' }) as Record<string, string>;
const assets = new Map(Object.entries(assetPaths).map(([path, url]) => [path.split('/').at(-1), url]));
// PDF text markup can carry a reviewer's comment outside the text stream.
const noteTypes = new Set(['Text', 'FreeText', 'Highlight', 'Underline', 'StrikeOut', 'Squiggly']);
class PdfData {
  async fetch({ filename }: { filename: string }) {
    const url = assets.get(filename);
    if (!url) throw new Error('PDF 글꼴 문자표를 찾지 못했습니다.');
    if (url.startsWith('data:')) return Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), char => char.charCodeAt(0));
    const response = await fetch(url);
    if (!response.ok) throw new Error('PDF 글꼴 문자표를 읽지 못했습니다.');
    return new Uint8Array(await response.arrayBuffer());
  }
}

// 복구 중 건너뛴 내용은 반환값에 없고 워커의 경고로만 전달됩니다.
// 앱은 문서마다 워커를 만들지만 같은 워커에서 호출하면 경고 수집이 겹치지 않게 합니다.
const partialWarnings = [
  'getTextContent - ignoring ', 'getContentStream - ignoring sub-stream', 'Invalid stream:',
  'ensureStateFont:', 'loadFont - preEvaluateFont failed:', 'loadFont - translateFont failed:',
  'readToUnicode - ignoring ToUnicode data:', 'Skipping command ":', 'Unterminated string',
];
let pending = Promise.resolve();
export function pdfText(bytes: Uint8Array, warnings: string[]): Promise<JSONContent> {
  const result = pending.then(async () => {
    const warn = console.warn;
    let partial = false;
    console.warn = (...args) => {
      const message = args[0];
      if (typeof message === 'string' && partialWarnings.some(prefix => message.startsWith(`Warning: ${prefix}`))) {
        partial = true;
        return;
      }
      warn.apply(console, args);
    };
    try {
      const doc = await readPdf(bytes, warnings);
      if (partial) warnings.push('PDF 오류로 일부 내용이 빠졌을 수 있습니다. 원본과 비교해 주세요.');
      return doc;
    } finally { console.warn = warn; }
  });
  pending = result.then(() => {}, () => {});
  return result;
}

async function readPdf(bytes: Uint8Array, warnings: string[]): Promise<JSONContent> {
  if (!new TextDecoder().decode(bytes.subarray(0, 1024)).includes('%PDF-')) throw new Error('PDF 형식이 올바르지 않습니다.');
  // With stopAtErrors a defective font is not reported: it is swapped for an empty one and its text vanishes.
  // Recover the way viewers do so that what can be shown is also imported.
  const task = getDocument({ data: bytes.slice(), stopAtErrors: false, disableFontFace: true, useSystemFonts: false, useWorkerFetch: false, useWasm: false, isOffscreenCanvasSupported: false, isImageDecoderSupported: false, disableWorkerRendering: true, enableXfa: false, BinaryDataFactory: PdfData, verbosity: VerbosityLevel.WARNINGS });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 300) throw new Error('PDF 가져오기는 300쪽까지 지원합니다. 필요한 쪽만 별도 저장해 주세요.');
    const metadata = await pdf.getMetadata();
    const info = metadata.info as Record<string, unknown>;
    if (info.EncryptFilterName || await pdf.getPermissions() !== null) throw new Error('암호화·보호된 PDF는 가져올 수 없습니다. 보호를 해제한 PDF로 별도 저장해 주세요.');
    const formWarning = 'PDF 양식에 입력한 값은 가져오지 않습니다. 저장하기 전에 원본과 비교해 주세요.';
    let hasForm = Boolean(info.IsAcroFormPresent || info.IsXFAPresent);
    const content: JSONContent[] = [];
    let total = 0, emptyPages = 0;
    let annotationWarning = '';
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      // Notes and page-only form widgets are stored outside the page text stream.
      // A broken annotation must not prevent extraction of the rest of the page.
      if (!hasForm || !annotationWarning) {
        try {
          const annotations = await page.getAnnotations();
          if (!hasForm && annotations.some(note => note.subtype === 'Widget')) hasForm = true;
          if (!annotationWarning && annotations.some(note => noteTypes.has(note.subtype) && note.contentsObj?.str?.trim())) {
            annotationWarning = 'PDF 주석에 적은 글은 가져오지 않습니다. 저장하기 전에 원본을 확인해 주세요.';
          }
        } catch {
          if (!annotationWarning) annotationWarning = 'PDF 주석을 확인하지 못했습니다. 빠진 메모가 있는지 원본과 비교해 주세요.';
        }
      }
      const reader = page.streamTextContent({ includeMarkedContent: false, disableNormalization: false }).getReader();
      const lines: string[] = [];
      let line = '', previous: { x: number; y: number; width: number; height: number; cos: number; sin: number } | undefined;
      let last: { str: string; x: number; y: number; width: number; matrix: number[] } | undefined;
      const flush = () => { if (line) lines.push(line); line = ''; previous = undefined; };
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const item of value.items) {
            if (!('str' in item)) continue;
            total += item.str.length;
            if (total > 2_000_000 || lines.length > 20_000) throw new Error('PDF 텍스트가 가져오기 한도를 초과했습니다.');
            // Measure along and across the run's own baseline, so rotated text breaks and spaces like upright text.
            const [a, b, , , e, f] = item.transform, scale = Math.hypot(a, b), cos = scale ? a / scale : 1, sin = scale ? b / scale : 0;
            const x = e * cos + f * sin, y = f * cos - e * sin, height = Math.abs(item.height) || 12;
            // 굵게 보이도록 같은 위치에 덧그린 글은 한 번만 가져옵니다.
            if (last && item.str.trim() && item.str === last.str
              && last.matrix.every((value, i) => value === item.transform[i])
              && (x === last.x || (x < last.x + last.width && last.x < x + item.width))
              && Math.abs(x - last.x) <= height * 0.1 && Math.abs(y - last.y) <= height * 0.1) {
              if (item.hasEOL) flush();
              continue;
            }
            last = { str: item.str, x, y, width: item.width, matrix: item.transform.slice(0, 4) };
            // A run in another direction starts a new line.
            if (previous && (Math.abs(cos - previous.cos) > 0.01 || Math.abs(sin - previous.sin) > 0.01)) flush();
            // A raised or lowered run that continues the line (footnote mark, superscript, subscript) overlaps it vertically.
            if (previous && Math.abs(y - previous.y) > Math.max(2, Math.min(height, previous.height) * 0.4)
              && !(x >= previous.x + previous.width - Math.min(height, previous.height) * 0.5 && y < previous.y + previous.height && previous.y < y + height)) flush();
            // Words can also be placed from right to left (right-to-left scripts, labels), leaving the gap before the previous word.
            const gap = previous ? Math.max(x - (previous.x + previous.width), previous.x - (x + item.width)) : 0;
            if (line && previous && item.str && gap > height * 0.2 && !/\s$/.test(line) && !/^\s/.test(item.str)) line += ' ';
            line += item.str;
            previous = { x, y, width: item.width, height, cos, sin };
            if (item.hasEOL) flush();
          }
        }
      } finally { await reader.cancel().catch(() => {}); page.cleanup(); }
      flush();
      if (!lines.some(text => text.trim())) emptyPages++;
      for (const [index, text] of (lines.length ? lines : ['']).entries()) content.push({ type: 'paragraph', ...(pageNumber > 1 && index === 0 ? { attrs: { pageBreakBefore: true } } : {}), ...(text ? { content: [{ type: 'text', text }] } : {}) });
    }
    if (!content.some(node => node.content?.some(run => run.text?.trim()))) {
      const notices = [hasForm ? formWarning : '', annotationWarning].filter(Boolean);
      throw new Error(['PDF에서 추출 가능한 텍스트가 없습니다. 스캔·그림 PDF는 OCR 처리 후 가져와 주세요.', ...notices].join(' '));
    }
    if (hasForm) warnings.push(formWarning);
    if (annotationWarning) warnings.push(annotationWarning);
    if (emptyPages) warnings.push(`텍스트를 찾지 못한 ${emptyPages}쪽은 빈 쪽으로 남겼습니다. 스캔·그림 내용은 가져오지 못했습니다.`);
    return { type: 'doc', content };
  } catch (error) {
    if (error instanceof Error && error.name === 'PasswordException') throw new Error('암호로 보호된 PDF는 가져올 수 없습니다. 암호를 해제한 PDF로 별도 저장해 주세요.');
    // Only this module's own notices are shown as is; engine messages (e.g. "Invalid PDF structure.") also contain "PDF".
    throw new Error(error instanceof Error && /PDF/.test(error.message) && /[\uac00-\ud7a3]/.test(error.message) ? error.message : 'PDF 텍스트를 읽지 못했습니다. 문서가 손상되었거나 지원하지 않는 형식입니다.');
  } finally { await task.destroy(); }
}
