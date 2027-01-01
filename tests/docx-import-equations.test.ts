// @vitest-environment node
import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import type { JSONContent } from '@tiptap/core';
import { importOffice, type OfficeImportOptions } from '../src/core/office-import';
import { openHwpx } from '../src/core/hwpx';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const TYPES = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
const docx = (body: string) => zipSync({
  '[Content_Types].xml': strToU8(TYPES),
  'word/document.xml': strToU8(`<w:document xmlns:w="${W}" xmlns:m="${M}"><w:body>${body}</w:body></w:document>`),
});
const r = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const frac = (num: string, den: string) => `<m:f><m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;
const section = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)['Contents/section0.xml']);
const scripts = (bytes: Uint8Array) => [...section(bytes).matchAll(/<hp:script>([^<]*)<\/hp:script>/g)].map(m => m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
const allText = (node: JSONContent): string => node.type === 'text' ? node.text! : (node.content ?? []).map(allText).join(node.type === 'doc' ? '\n' : '');

// The engine that 재글 shows documents with, as shipped in public/rhwp-studio.
async function engine(): Promise<OfficeImportOptions> {
  const rhwp = await import('../public/rhwp-studio/rhwp.js');
  rhwp.initSync({ module: readFileSync(new URL('../public/rhwp-studio/rhwp_bg.wasm', import.meta.url)) });
  const doc = rhwp.HwpDocument.createEmpty();
  return { equations: async () => (script: string, size: number) => doc.renderEquationPreview(script, size, 0) as string };
}
const options = engine();

// Word equations were left out of the imported document. They are converted
// to 한글 equation script, sized by the document engine, and kept in place.
it('imports an inline Word equation as a 한글 equation in place', async () => {
  const body = `<w:p><w:r><w:t xml:space="preserve">넓이는 </w:t></w:r><m:oMath>${r('A=π')}<m:sSup><m:e>${r('r')}</m:e><m:sup>${r('2')}</m:sup></m:sSup></m:oMath><w:r><w:t xml:space="preserve"> 입니다.</w:t></w:r></w:p>`;
  const result = await importOffice(docx(body), '수식.docx', await options);
  expect(scripts(result.bytes)).toEqual(['A = pi {r} ^{2}']);
  const xml = section(result.bytes);
  expect(xml).toMatch(/<hp:sz width="[1-9]\d*" widthRelTo="ABSOLUTE" height="[1-9]\d*"/);
  expect(xml).toMatch(/<hp:pos treatAsChar="1"/);
  const doc = openHwpx(result.bytes).content;
  expect(allText(doc)).toBe('넓이는  입니다.');
  expect(JSON.stringify(doc)).toContain('"label":"수식"');
  expect(result.warnings.filter(w => /수식/.test(w))).toHaveLength(0);
});

it('imports a display equation as its own centred paragraph', async () => {
  const body = `<w:p><m:oMathPara><m:oMath>${frac(r('a+b'), r('c'))}</m:oMath></m:oMathPara></w:p><w:p><w:r><w:t>본문</w:t></w:r></w:p>`;
  const result = await importOffice(docx(body), '수식.docx', await options);
  expect(scripts(result.bytes)).toEqual(['{{a + b} over {c}}']);
  const paragraphs = openHwpx(result.bytes).content.content!;
  expect(paragraphs[0].attrs?.textAlign).toBe('center');
});

it('imports a document that holds only equations', async () => {
  const body = `<w:p><m:oMathPara><m:oMath><m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${r('x')}</m:e></m:rad></m:oMath></m:oMathPara></w:p>`;
  const result = await importOffice(docx(body), '수식.docx', await options);
  expect(scripts(result.bytes)).toEqual(['sqrt {x}']);
});

it('writes letters apart so that no 한글 keyword forms by accident', async () => {
  const body = `<w:p><m:oMath>${r('item')}${r('+over')}</m:oMath></w:p>`;
  const result = await importOffice(docx(body), '수식.docx', await options);
  expect(scripts(result.bytes)).toEqual(['i t e m + o v e r']);
});

it('leaves out an equation that it cannot convert, and says so', async () => {
  // An underbrace has no 한글 script form that is known to read the same.
  const body = `<w:p><w:r><w:t xml:space="preserve">합 </w:t></w:r><m:oMath><m:groupChr><m:groupChrPr><m:chr m:val="⏟"/></m:groupChrPr><m:e>${r('a+b')}</m:e></m:groupChr></m:oMath></w:p>`;
  const result = await importOffice(docx(body), '수식.docx', await options);
  expect(scripts(result.bytes)).toEqual([]);
  expect(result.warnings.filter(w => /수식/.test(w))).toEqual([expect.stringMatching(/수식 1개를 가져오지 못했습니다/)]);
});

it('leaves out an equation that the engine does not draw with the same characters', async () => {
  const body = `<w:p><w:r><w:t>값</w:t></w:r><m:oMath>${r('x+1')}</m:oMath></w:p>`;
  const wrong: OfficeImportOptions = { equations: async () => () => '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><text>x</text><text>+</text></svg>' };
  const result = await importOffice(docx(body), '수식.docx', wrong);
  expect(scripts(result.bytes)).toEqual([]);
  expect(result.warnings.some(w => /수식 1개를 가져오지 못했습니다/.test(w))).toBe(true);
});

it.each([
  ['연산자가 바뀐 수식', 'x + 1'],
  ['순서만 뒤바뀐 수식', '1 - x'],
])('%s은 넣지 않고 주위 글과 올바른 수식만 남깁니다', async (_, wrong) => {
  const body = `<w:p><w:r><w:t>앞</w:t></w:r><m:oMath>${r('x−1')}</m:oMath><m:oMath>${r('2+3')}</m:oMath><w:r><w:t>뒤</w:t></w:r></w:p>`;
  const draw = (await (await options).equations!())!;
  const result = await importOffice(docx(body), '대조.docx', {
    equations: async () => (script, unit) => draw(script === 'x - 1' ? wrong : script, unit),
  });
  expect(scripts(result.bytes)).toEqual(['2 + 3']);
  expect(allText(openHwpx(result.bytes).content)).toBe('앞뒤');
  expect(result.warnings.filter(w => w.includes('수식'))).toEqual(['DOCX 수식 1개를 가져오지 못했습니다.']);
});

it.each([['∑', 'sum'], ['∏', 'prod'], ['∐', 'coprod'], ['∫', 'int']])('엔진의 %s 위아래 한계 그리기 순서를 따릅니다', async (sign, command) => {
  const body = `<w:p><m:oMath><m:nary><m:naryPr><m:chr m:val="${sign}"/></m:naryPr><m:sub>${r('i')}</m:sub><m:sup>${r('n')}</m:sup><m:e>${r('x')}</m:e></m:nary></m:oMath></w:p>`;
  expect(scripts((await importOffice(docx(body), '한계.docx', await options)).bytes)).toEqual([`${command} _{i} ^{n} {x}`]);
});

it('글자 크기가 소수인 Word 수식이 있어도 본문을 가져옵니다', async () => {
  const body = '<w:p><w:r><w:t>길이</w:t></w:r><m:oMath><m:r><w:rPr><w:sz w:val="21.333"/></w:rPr><m:t>x</m:t></m:r></m:oMath></w:p>';
  const result = await importOffice(docx(body), '크기.docx', await options);
  expect(allText(openHwpx(result.bytes).content)).toBe('길이');
  expect(scripts(result.bytes)).toEqual(['x']);
});

it('내용이 빠져 줄이 없는 Word 수식 묶음도 한 번 알립니다', async () => {
  const body = '<w:p><w:r><w:t>값</w:t></w:r><m:oMathPara/></w:p>';
  const result = await importOffice(docx(body), '빈 수식.docx', await options);
  expect(result.warnings.filter(w => w.includes('수식'))).toHaveLength(1);
});

it.each([
  ['분수선이 빠진 경우', frac(r('a'), r('b')), 'a b'],
  ['근호가 빠진 경우', `<m:rad><m:e>${r('x')}</m:e></m:rad>`, 'x'],
  ['위첨자가 아래로 옮겨진 경우', `<m:sSup><m:e>${r('x')}</m:e><m:sup>${r('2')}</m:sup></m:sSup>`, '{x} _{2}'],
  ['윗줄이 빠진 경우', `<m:bar><m:barPr><m:pos m:val="top"/></m:barPr><m:e>${r('x')}</m:e></m:bar>`, 'x'],
  ['아랫줄이 빠진 경우', `<m:bar><m:barPr><m:pos m:val="bot"/></m:barPr><m:e>${r('x')}</m:e></m:bar>`, 'x'],
  ['괄호가 빠진 경우', `<m:d><m:e>${r('x')}</m:e></m:d>`, 'x'],
])('%s에도 같은 글자만 보고 수식을 넣지 않습니다', async (_, source, wrong) => {
  const bytes = docx(`<w:p><w:r><w:t>값</w:t></w:r><m:oMath>${source}</m:oMath></w:p>`);
  const draw = (await (await options).equations!())!;
  expect(scripts((await importOffice(bytes, '원본.docx', await options)).bytes)).toHaveLength(1);
  const result = await importOffice(bytes, '오류.docx', { equations: async () => (_, unit) => draw(wrong, unit) });
  expect(scripts(result.bytes)).toEqual([]);
  expect(result.warnings.filter(w => w.includes('수식'))).toHaveLength(1);
});

it.each(['∬', '∭', '∮'])('%s가 단일 적분으로 그려지면 그 수식만 제외합니다', async sign => {
  const integral = (op: string) => `<m:oMath><m:nary><m:naryPr><m:chr m:val="${op}"/></m:naryPr><m:sub>${r('a')}</m:sub><m:sup>${r('b')}</m:sup><m:e>${r('x')}</m:e></m:nary></m:oMath>`;
  const body = `<w:p><w:r><w:t>앞</w:t></w:r>${integral(sign)}${integral('∫')}<w:r><w:t>뒤</w:t></w:r></w:p>`;
  const result = await importOffice(docx(body), '적분.docx', await options);
  expect(scripts(result.bytes)).toEqual(['int _{a} ^{b} {x}']);
  expect(allText(openHwpx(result.bytes).content)).toBe('앞뒤');
  expect(result.warnings.filter(w => w.includes('수식'))).toHaveLength(1);
});

it('같은 문서의 반복 수식은 같은 크기에서 한 번만 그려 확인합니다', async () => {
  const draw = (await (await options).equations!())!;
  const sizes: number[] = [];
  const body = [20, 24, 20, 24].map(size =>
    `<w:p><m:oMath><m:r><w:rPr><w:sz w:val="${size}"/></w:rPr><m:t>x</m:t></m:r></m:oMath></w:p>`).join('');
  const result = await importOffice(docx(body), '반복.docx', { equations: async () => (script, unit) => {
    sizes.push(unit);
    return draw(script, unit);
  } });
  expect(scripts(result.bytes)).toEqual(['x', 'x', 'x', 'x']);
  expect(sizes).toEqual([1000, 1200]);
});

it('세로 병합으로 사라지는 셀 안의 수식을 가져온 것으로 세지 않습니다', async () => {
  const cell = (merge: string, inner: string) => `<w:tc><w:tcPr>${merge}</w:tcPr><w:p>${inner}</w:p></w:tc>`;
  const text = '<w:r><w:t>본문</w:t></w:r>';
  const body = `<w:tbl><w:tr>${cell('<w:vMerge w:val="restart"/>', text)}${cell('', text)}</w:tr>`
    + `<w:tr>${cell('<w:vMerge/>', '<m:oMath>' + r('x') + '</m:oMath>')}${cell('', '<m:oMath>' + r('y') + '</m:oMath>')}</w:tr></w:tbl>`;
  const result = await importOffice(docx(body), '표.docx', await options);
  expect(scripts(result.bytes)).toEqual(['y']);
  expect(result.warnings.filter(w => w.includes('수식'))).toEqual(['DOCX 수식 1개를 가져오지 못했습니다.']);
});

it.each(['\u030c', 'ˇ', '\u0301', '´', '\u0300', '`', '\u0311', '⌒'])('가로선으로 바뀌는 Word 수식 부호 %s만 제외합니다', async sign => {
  const accent = (ch: string) => `<m:oMath><m:acc><m:accPr><m:chr m:val="${ch}"/></m:accPr><m:e>${r('x')}</m:e></m:acc></m:oMath>`;
  const result = await importOffice(docx(`<w:p>${accent(sign)}${accent('^')}</w:p>`), '부호.docx', await options);
  expect(scripts(result.bytes)).toEqual(['hat {x}']);
  expect(result.warnings.filter(w => w.includes('수식'))).toEqual(['DOCX 수식 1개를 가져오지 못했습니다.']);
});

it('기울어진 분수의 덧셈 항을 분자와 분모에 각각 묶어 두고 원래 한 줄인 분수는 유지합니다', async () => {
  const fraction = (type: string) => `<m:oMath><m:f><m:fPr><m:type m:val="${type}"/></m:fPr><m:num>${r('a+b')}</m:num><m:den>${r('c+d')}</m:den></m:f></m:oMath>`;
  const result = await importOffice(docx(`<w:p>${fraction('skw')}${fraction('lin')}</w:p>`), '기울어진 분수.docx', await options);
  const [skewed, linear] = scripts(result.bytes);
  const draw = (await (await options).equations!())!;
  const baseline = (s: string) => [...draw(s, 1000).matchAll(/<text [^>]*y="([\d.]+)"[^>]*>[abcd]<\/text>/g)].map(m => Number(m[1]));
  const [a, b, c, d] = baseline(skewed);
  expect(a).toBe(b);
  expect(c).toBe(d);
  expect(a).toBeLessThan(c);
  expect(linear).toBe('{{a + b} / {c + d}}');
  expect(new Set(baseline(linear)).size).toBe(1);
});

it('같은 식도 다음 문서에서는 다시 그리며 실패한 검사를 재사용하지 않습니다', async () => {
  const bytes = docx(`<w:p><w:r><w:t>앞</w:t></w:r><m:oMath>${r('x')}</m:oMath><m:oMath>${r('x')}</m:oMath></w:p>`);
  for (const valid of [true, false, true]) {
    let created = 0, rendered = 0;
    const result = await importOffice(bytes, '격리.docx', { equations: async () => {
      created++;
      return () => {
        rendered++;
        return `<svg width="10" height="10"><text>${valid ? 'x' : 'y'}</text></svg>`;
      };
    } });
    expect(created).toBe(1);
    expect(rendered).toBe(valid ? 1 : 2);
    expect(scripts(result.bytes)).toEqual(valid ? ['x', 'x'] : []);
    expect(result.warnings.filter(w => w.includes('수식'))).toEqual(valid ? [] : ['DOCX 수식 2개를 가져오지 못했습니다.']);
  }
});
