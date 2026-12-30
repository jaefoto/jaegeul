// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { JSONContent } from '@tiptap/core';
import { expect, it } from 'vitest';
import { importOffice } from '../src/core/office-import';
import { openHwpx } from '../src/core/hwpx';
import { desktopHarness } from './fixtures/desktopHarness';

const text = (n: JSONContent): string => n.text ?? (n.content ?? []).map(text).join('');

// Only the page's two lines belong to the content stream. A reviewer added
// the deadline as a separate annotation, with no AcroForm in the catalog.
function reviewedPdf(kind: 'Text' | 'FreeText' | 'Highlight' | 'Underline' | 'StrikeOut' | 'Squiggly' | 'plain', bodyText = true) {
  const body = bodyText ? 'BT /F1 12 Tf 20 800 Td (Invoice) Tj 0 -24 Td (Total 42) Tj ET' : '0 0 100 100 re f';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R ${kind === 'plain' ? '' : '/Annots [6 0 R]'} >>`,
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
  ];
  if (kind !== 'plain') {
    const style = kind === 'FreeText' ? '/DA (/F1 12 Tf 0 g) /AP << /N 7 0 R >>'
      : kind === 'Text' ? '' : '/QuadPoints [20 752 220 752 20 730 220 730]';
    objects.push(`<< /Type /Annot /Subtype /${kind} /P 4 0 R /Rect [20 730 220 752] /Contents (Due Friday) ${style} >>`);
    if (kind === 'FreeText') {
      const appearance = 'BT /F1 12 Tf 2 5 Td (Due Friday) Tj ET';
      objects.push(`<< /Type /XObject /Subtype /Form /BBox [0 0 200 22] /Resources << /Font << /F1 3 0 R >> >> /Length ${appearance.length} >>\nstream\n${appearance}\nendstream`);
    }
  }
  let raw = '%PDF-1.7\n';
  const offsets = objects.map((object, i) => {
    const start = raw.length;
    raw += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return String(start).padStart(10, '0') + ' 00000 n \n';
  });
  const xref = raw.length;
  raw += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(raw, 'ascii');
}

it.each(['Text', 'FreeText', 'Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'plain'] as const)('reports omitted notes when importing a PDF written by the output handler (%s)', async kind => {
  const dir = await mkdtemp(path.join(tmpdir(), 'jaegeul-pdf-notes-'));
  try {
    const file = path.join(dir, '검토.pdf');
    const rendered = reviewedPdf(kind);
    const { handlers, event, electron, win } = desktopHarness();
    win.webContents.printToPDF.mockResolvedValueOnce(rendered);
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: file });
    await expect(handlers.get('hancraft:pdf')!(event)).resolves.toBe(file);
    const bytes = await readFile(file);
    expect(bytes.equals(rendered)).toBe(true);
    const result = await importOffice(new Uint8Array(bytes), '검토.pdf');
    const paragraphs = openHwpx(result.bytes).content.content!.map(text);
    expect(paragraphs.slice(0, 2)).toEqual(['Invoice', 'Total 42']);
    const notices = result.warnings.filter(line => /주석|메모|댓글/.test(line));
    if (kind === 'plain') expect(notices).toHaveLength(0);
    else if (!paragraphs.join('').includes('Due Friday')) expect(notices).toHaveLength(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.each(['Text', 'FreeText'] as const)('includes the annotation notice when a PDF has only %s annotations and no body text', async kind => {
  await expect(importOffice(new Uint8Array(reviewedPdf(kind, false)), '주석전용.pdf'))
    .rejects.toThrow(/PDF 주석에 적은 글은 가져오지 않습니다/);
});
