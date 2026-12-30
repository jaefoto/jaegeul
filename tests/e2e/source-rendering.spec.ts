import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

test('R-04 multiline table cells use the source 160 percent spacing in screen and print', async ({ page }) => {
  await page.goto('/');
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  await editor.evaluate(node => {
    const editor = (node as HTMLElement & { editor: import('@tiptap/core').Editor }).editor;
    editor.commands.setContent({ type: 'doc', content: [{ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', attrs: { lineSpacing: 160, lineSpacingType: 'PERCENT' }, content: [{ type: 'text', text: '칸 안 첫째 줄' }, { type: 'hardBreak' }, { type: 'text', text: '칸 안 둘째 줄' }] }] }] }] }] });
  });
  const paragraph = editor.locator('td p').first();
  const ratio = () => paragraph.evaluate(node => { const css = getComputedStyle(node); return Number.parseFloat(css.lineHeight) / Number.parseFloat(css.fontSize); });
  await expect.poll(ratio).toBeCloseTo(1.6, 3);
  const before = await editor.evaluate(node => JSON.stringify((node as HTMLElement & { editor: import('@tiptap/core').Editor }).editor.getJSON()));
  await page.emulateMedia({ media: 'print' }); await expect.poll(ratio).toBeCloseTo(1.6, 3);
  expect(await editor.evaluate(node => JSON.stringify((node as HTMLElement & { editor: import('@tiptap/core').Editor }).editor.getJSON()))).toBe(before);
});

test('R-03 default and mixed source fonts display serif and bold gothic while preserving source names', async ({ page }) => {
  const files = unzipSync(await readFile('samples/01-korean.hwpx'));
  files['Contents/header.xml'] = strToU8(strFromU8(files['Contents/header.xml']).replace(/face="[^"]*"/g, 'face="HY신명조"'));
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles({ name: '명조.hwpx', mimeType: 'application/hwp+zip', buffer: Buffer.from(zipSync(files)) });
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  await expect.poll(() => editor.evaluate(node => getComputedStyle(node).fontFamily)).toContain('HCRBatang');
  await editor.evaluate(node => {
    const editor = (node as HTMLElement & { editor: import('@tiptap/core').Editor }).editor;
    editor.commands.setTextSelection({ from: 1, to: 5 }); editor.commands.setFontFamily('견고딕');
  });
  const title = editor.locator('[data-source-font="견고딕"]').first();
  await expect(title).toHaveCSS('font-weight', '700');
  await expect.poll(() => title.evaluate(node => getComputedStyle(node).fontFamily)).toContain('HCRDotum');
  await page.emulateMedia({ media: 'print' });
  await expect(title).toHaveCSS('font-weight', '700');
  await page.emulateMedia({ media: 'screen' });
  const download = page.waitForEvent('download'); await page.getByRole('button', { name: '저장', exact: true }).click();
  const saved = await (await download).path();
  const header = strFromU8(unzipSync(await readFile(saved!))['Contents/header.xml']);
  expect(header).toContain('face="HY신명조"'); expect(header).toContain('face="견고딕"'); expect(header).not.toContain('face="HCRDotum"');
});

test('R-02 embedded raster pictures decode at source size in screen and print and survive reopening', async ({ page }) => {
  const files = unzipSync(await readFile('samples/01-korean.hwpx'));
  files['BinData/button.png'] = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');
  files['Contents/content.hpf'] = strToU8('<opf:package xmlns:opf="http://www.idpf.org/2007/opf"><opf:manifest><opf:item id="button" href="BinData/button.png" media-type="image/png"/></opf:manifest></opf:package>');
  const pic = '<hp:pic id="77"><hp:sz width="9000" height="2250"/><hc:img binaryItemIDRef="button"/><hp:pos treatAsChar="1"/></hp:pic>';
  files['Contents/section0.xml'] = strToU8(strFromU8(files['Contents/section0.xml']).replace('</hp:run>', pic + '</hp:run>'));
  const bytes = Buffer.from(zipSync(files));
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles({ name: '그림.hwpx', mimeType: 'application/hwp+zip', buffer: bytes });
  await page.locator('.paper').evaluate(node => (node as HTMLElement).style.zoom = '1');
  const image = page.locator('.document-content .source-picture img');
  await expect(image).toHaveCount(1);
  await expect.poll(() => image.evaluate(async node => { await (node as HTMLImageElement).decode(); return (node as HTMLImageElement).naturalWidth; })).toBe(1);
  await expect(image).toHaveCSS('width', '120px');
  await expect(image).toHaveCSS('height', '30px');
  await page.emulateMedia({ media: 'print' });
  await expect(image).toBeVisible();
  await expect(image).toHaveCSS('width', '120px');
  await page.emulateMedia({ media: 'screen' });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '저장', exact: true }).click();
  const saved = await (await download).path();
  expect(await readFile(saved!)).toEqual(bytes);
  await page.locator('input[type=file]').setInputFiles(saved!);
  await expect(image).toHaveCount(1);
});

test('R-01 source cell fills show white text on grey in screen and print and save byte-exact', async ({ page }) => {
  const files = unzipSync(await readFile('samples/03-table.hwpx'));
  files['Contents/header.xml'] = strToU8(strFromU8(files['Contents/header.xml'])
    .replace(/(<hh:borderFill\b[^>]*>)/g, '$1<hc:fillBrush><hc:winBrush faceColor="#404040" hatchColor="#000000" hatchStyle="NONE" alpha="0"/></hc:fillBrush>')
    .replace(/textColor="#[\da-f]{6}"/gi, 'textColor="#FFFFFF"'));
  const bytes = Buffer.from(zipSync(files));
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles({ name: '칸 색상.hwpx', mimeType: 'application/hwp+zip', buffer: bytes });
  const cell = page.locator('.document-content td').first();
  await expect(cell).toHaveCSS('background-color', 'rgb(64, 64, 64)');
  await expect(cell.locator('p').first()).toHaveCSS('color', 'rgb(255, 255, 255)');
  await page.emulateMedia({ media: 'print' });
  await expect(cell).toHaveCSS('background-color', 'rgb(64, 64, 64)');
  await expect(cell).toHaveCSS('print-color-adjust', 'exact');
  await page.emulateMedia({ media: 'screen' });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '저장', exact: true }).click();
  const saved = await (await download).path();
  expect(await readFile(saved!)).toEqual(bytes);
});
