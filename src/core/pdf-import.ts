/// <reference types="vite/client" />
import type { JSONContent } from '@tiptap/core';
import { getDocument } from 'pdfjs-dist';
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

export async function pdfText(bytes: Uint8Array, warnings: string[]): Promise<JSONContent> {
  if (!new TextDecoder().decode(bytes.subarray(0, 1024)).includes('%PDF-')) throw new Error('PDF 형식이 올바르지 않습니다.');
  const task = getDocument({ data: bytes.slice(), stopAtErrors: true, disableFontFace: true, useSystemFonts: false, useWorkerFetch: false, useWasm: false, isOffscreenCanvasSupported: false, isImageDecoderSupported: false, disableWorkerRendering: true, enableXfa: false, BinaryDataFactory: PdfData, verbosity: 0 });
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
      let line = '', previous: { x: number; y: number; width: number; height: number } | undefined;
      const flush = () => { if (line) lines.push(line); line = ''; previous = undefined; };
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const item of value.items) {
            if (!('str' in item)) continue;
            total += item.str.length;
            if (total > 2_000_000 || lines.length > 20_000) throw new Error('PDF 텍스트가 가져오기 한도를 초과했습니다.');
            const x = item.transform[4], y = item.transform[5], height = Math.abs(item.height) || 12;
            if (previous && Math.abs(y - previous.y) > Math.max(2, Math.min(height, previous.height) * 0.4)) flush();
            if (line && previous && x > previous.x + previous.width + height * 0.2 && !/\s$/.test(line) && !/^\s/.test(item.str)) line += ' ';
            line += item.str;
            previous = { x, y, width: item.width, height };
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
    throw new Error(error instanceof Error && /PDF/.test(error.message) ? error.message : 'PDF 텍스트를 읽지 못했습니다. 문서가 손상되었거나 지원하지 않는 형식입니다.');
  } finally { await task.destroy(); }
}
