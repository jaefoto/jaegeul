// @vitest-environment node
import type { JSONContent } from '@tiptap/core';
import { strToU8, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { openHwpx } from '../src/core/hwpx';
import { importOffice } from '../src/core/office-import';

const text = (node: JSONContent): string => node.text ?? (node.content ?? []).map(text).join('');
const run = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const checkbox = (id: number, state: string) => `
  <w:r><w:fldChar w:fldCharType="begin"><w:ffData>
    <w:name w:val="check${id}"/><w:enabled/><w:calcOnExit w:val="0"/>
    <w:checkBox><w:sizeAuto/>${state}</w:checkBox>
  </w:ffData></w:fldChar></w:r>
  <w:r><w:instrText xml:space="preserve"> FORMCHECKBOX </w:instrText></w:r>
  <w:r><w:fldChar w:fldCharType="end"/></w:r>`;

async function reopen(content: string) {
  const bytes = zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    'word/document.xml': strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${content}</w:p></w:body></w:document>`),
  });
  const result = await importOffice(bytes, '동의서.docx');
  return { value: text(openHwpx(result.bytes).content), warnings: result.warnings.filter(w => /체크|확인란|선택 상자/.test(w)) };
}

it.each([
  ['current', '<w:default w:val="0"/><w:checked w:val="1"/>', '<w:default w:val="1"/><w:checked w:val="0"/>'],
  ['default', '<w:default w:val="true"/>', '<w:default w:val="false"/>'],
  ['implicit true', '<w:checked/>', '<w:checked w:val="off"/>'],
])('keeps both choices of legacy DOCX checkboxes as static text (%s)', async (_, yes, no) => {
  const result = await reopen(checkbox(1, yes) + run('동의 ') + checkbox(2, no) + run('거부'));
  expect(result.value).toBe('☑동의 ☐거부');
  expect(result.warnings).toHaveLength(1);
});

it('keeps an ordinary field result and plain checkbox characters exactly once', async () => {
  const result = await reopen(`<w:fldSimple w:instr=" DOCPROPERTY Title ">${run('동의서')}</w:fldSimple>` + run(' ☑동의 ☐거부'));
  expect(result).toEqual({ value: '동의서 ☑동의 ☐거부', warnings: [] });
});

it('does not repeat the visible result of a checkbox field', async () => {
  const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const cached = checkbox(1, '<w:checked w:val="1"/>').replace(end,
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' + run('☑') + end);
  const result = await reopen(cached + run('동의 ') + checkbox(2, '<w:checked w:val="0"/>') + run('거부'));
  expect(result.value).toBe('☑동의 ☐거부');
  expect(result.warnings).toHaveLength(1);
});

it('restores legacy checkbox state when Word stores a blank placeholder result', async () => {
  const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const blankCached = (id: number, state: string, placeholder = run(' ')) =>
    checkbox(id, state).replace(end, '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' + placeholder + end);
  const result = await reopen(
    blankCached(1, '<w:checked w:val="1"/>') + run('동의 ') +
    blankCached(2, '<w:checked w:val="0"/>', run(' ') + run('\u00a0')) + run('거부'),
  );
  expect(result.value).toBe('☑동의 ☐거부');
  expect(result.warnings).toHaveLength(1);
  // A field that already has a visible glyph next to whitespace must not duplicate it.
  const spacedGlyph = await reopen(blankCached(1, '<w:checked w:val="1"/>', run(' ') + run('☑')) + run('동의'));
  expect(spacedGlyph.value).toBe(' ☑동의');
  expect(spacedGlyph.warnings).toHaveLength(1);
});

it('확인란의 기호가 공백이면 원래 선택을 복원하고 실제 기호는 중복하지 않습니다', async () => {
  const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const cached = (font: string, code: string) => checkbox(1, '<w:checked/>').replace(end,
    `<w:r><w:fldChar w:fldCharType="separate"/><w:sym w:font="${font}" w:char="${code}"/></w:r>` + end);
  expect((await reopen(cached('Wingdings', 'F0FC'))).value).toBe('\uf0fc');
  expect((await reopen(cached('Symbol', 'F020'))).value).toBe('☑');
});

it.each(['20', 'F020'])('Wingdings 공백 %s가 확인란의 선택을 가리지 않습니다', async code => {
  const cached = (id: number, state: string) => {
    const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
    return checkbox(id, state).replace(end, `<w:r><w:fldChar w:fldCharType="separate"/><w:sym w:font="Wingdings" w:char="${code}"/></w:r>` + end);
  };
  const result = await reopen(cached(1, '<w:checked/>') + run('동의 ') + cached(2, '<w:checked w:val="0"/>') + run('거부'));
  expect(result.value).toBe('☑동의 ☐거부');
  expect(result.warnings).toHaveLength(1);
});
