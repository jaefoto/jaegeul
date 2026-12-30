// @vitest-environment node
import { expect, it } from 'vitest';
import { strToU8 } from 'fflate';
import type { JSONContent } from '@tiptap/core';
import { importOffice } from '../src/core/office-import';
import { openHwpx } from '../src/core/hwpx';

const text = (node: JSONContent): string => node.text ?? (node.content ?? []).map(text).join('');

// The page text and the value of the editable field are stored separately.
function pdfWithBody(form: boolean, { acroForm = form, bodyText = true } = {}) {
  const stream = bodyText ? 'BT /F1 12 Tf 20 800 Td (Body) Tj ET' : '0 0 100 100 re f';
  const fields = '/AcroForm << /Fields [6 0 R] /DA (/F1 12 Tf 0 g) /DR << /Font << /F1 3 0 R >> >> /NeedAppearances true >>';
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${acroForm ? fields : ''} >>`,
    '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R ${form ? '/Annots [6 0 R]' : ''} >>`,
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  if (form) objects.push('<< /Type /Annot /Subtype /Widget /FT /Tx /T (Memo) /V (Submitted) /P 4 0 R /Rect [20 750 210 770] >>');
  let out = '%PDF-1.7\n';
  const offsets = objects.map((object, index) => {
    const offset = out.length;
    out += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return strToU8(out);
}

it.each([true, false])('warns when PDF fields are omitted alongside readable body text (form=%s)', async form => {
  const result = await importOffice(pdfWithBody(form), '신청서.pdf');
  const body = text(openHwpx(result.bytes).content);
  expect(body).toContain('Body');
  const warnings = result.warnings.join(' ');
  if (form && !body.includes('Submitted')) expect(warnings).toMatch(/양식|입력란|입력값|폼 필드/);
  if (!form) expect(warnings).not.toMatch(/양식|입력란|입력값|폼 필드/);
});

it('warns when a page Widget field exists without a Catalog AcroForm entry', async () => {
  const result = await importOffice(pdfWithBody(true, { acroForm: false, bodyText: true }), '추출양식.pdf');
  const body = text(openHwpx(result.bytes).content);
  expect(body).toContain('Body');
  expect(result.warnings.join(' ')).toMatch(/PDF 양식에 입력한 값은 가져오지 않습니다/);
});

it.each([true, false])('includes the form notice when a PDF has only form values and no body text (acroForm=%s)', async acroForm => {
  await expect(importOffice(pdfWithBody(true, { acroForm, bodyText: false }), '양식전용.pdf'))
    .rejects.toThrow(/PDF 양식에 입력한 값은 가져오지 않습니다/);
});
