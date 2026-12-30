import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import type { Editor } from '@tiptap/core';

test.use({ viewport: { width: 1200, height: 820 } });
// The edited sample is generated, not committed; a disk cleanup removed it once (2026-12-18 e2e run).
const FIXTURE = 'artifacts/core-roundtrip/new-edited.hwpx';
test.beforeAll(() => { if (!existsSync(FIXTURE)) execFileSync(process.execPath, ['scripts/generate-roundtrip.mjs'], { stdio: 'inherit' }); });

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles(FIXTURE);
  await expect(page.locator('.document-content table')).toBeVisible();
});

test('F-01 the Mac canvas reserves its rulers and scrollbars without changing document geometry', async ({ page }) => {
  const result = await page.evaluate(() => {
    const canvas = document.querySelector('.canvas-scroll') as HTMLElement;
    const paper = document.querySelector('.paper') as HTMLElement;
    const rect = paper.getBoundingClientRect();
    return { scrollbar: canvas.offsetWidth - canvas.clientWidth, center: (rect.left + rect.right) / 2,
      width: rect.width, expectedWidth: 210 * 96 / 25.4 * 1.05 };
  });
  expect(result.scrollbar).toBe(15);
  // Native reference: center x615.5 in the same 1200-point window. The
  // 31-point ruler rail and 15-point scrollbar are UI, never document margins.
  expect(result.center).toBeCloseTo(615.5, 0);
  expect(result.width).toBeCloseTo(result.expectedWidth, 0);
});

test('F-06 horizontal scrolling starts after the ruler rail and moves the page and ruler together', async ({ page }) => {
  const canvas = page.locator('.canvas-scroll');
  expect(await canvas.evaluate(n => n.getBoundingClientRect().left)).toBe(31);
  await page.getByRole('slider', { name: '확대 비율' }).fill('200');
  const snapshot = await page.locator('.document-content').evaluate((n: any) => JSON.stringify(n.editor.getJSON()));
  const positions = () => page.evaluate(() => {
    const canvas = document.querySelector('.canvas-scroll')!;
    return { scroll: canvas.scrollLeft, paper: document.querySelector('.paper')!.getBoundingClientRect().left,
      ruler: document.querySelector('.ruler')!.getBoundingClientRect().left };
  });
  await expect.poll(() => canvas.evaluate(n => n.scrollWidth - n.clientWidth)).toBeGreaterThan(100);
  const before = await positions();
  await canvas.hover(); await page.mouse.wheel(150, 0);
  await expect.poll(() => canvas.evaluate(n => n.scrollLeft)).toBeGreaterThan(before.scroll);
  const after = await positions();
  expect(before.paper - after.paper).toBeCloseTo(after.scroll - before.scroll, 0);
  expect(before.ruler - after.ruler).toBeCloseTo(after.scroll - before.scroll, 0);
  expect(await page.locator('.document-content').evaluate((n: any) => JSON.stringify(n.editor.getJSON()))).toBe(snapshot);
});

test('F-02 ruler centimetres and margin shading share the actual text origin', async ({ page }) => {
  const result = await page.evaluate(() => {
    const paper = document.querySelector('.paper') as HTMLElement;
    const editor = document.querySelector('.document-content') as HTMLElement;
    const ruler = document.querySelector('.ruler') as HTMLElement;
    const tick = document.querySelector('.ruler [data-ruler-mm="0"]') as SVGLineElement;
    const centimetre = document.querySelector('.ruler [data-ruler-cm="1"]') as HTMLElement;
    const track = document.querySelector('.ruler-track') as HTMLElement;
    const margin = document.querySelector('.ruler-margin') as HTMLElement;
    return { zero: ruler.getBoundingClientRect().left + Number(tick.getAttribute('x1')),
      textLeft: editor.getBoundingClientRect().left, centimetre: centimetre.getBoundingClientRect().left + centimetre.getBoundingClientRect().width / 2,
      margin: margin.getBoundingClientRect().width, expectedMargin: Number.parseFloat(getComputedStyle(paper).paddingLeft) * 1.05,
      trackTop: track.getBoundingClientRect().top - ruler.getBoundingClientRect().top, trackHeight: track.getBoundingClientRect().height };
  });
  expect(result.zero).toBeCloseTo(result.textLeft, 0);
  expect(result.centimetre - result.zero).toBeCloseTo(10 * 96 / 25.4 * 1.05, 1);
  expect(result.margin).toBeCloseTo(result.expectedMargin, 1);
  expect(result.trackTop).toBe(7);
  expect(result.trackHeight).toBe(15);
});

test('F-03 the vertical ruler counts from the text origin and follows document scrolling', async ({ page }) => {
  const result = await page.evaluate(() => {
    const ruler = document.querySelector('.vertical-ruler') as HTMLElement;
    const zero = ruler.querySelector('[data-ruler-mm="0"]') as SVGLineElement;
    const editor = document.querySelector('.document-content') as HTMLElement;
    const scale = ruler.querySelector('.vertical-ruler-scale') as HTMLElement;
    return { zero: ruler.getBoundingClientRect().top + Number(zero.getAttribute('y1')),
      textTop: editor.getBoundingClientRect().top, initial: scale.getBoundingClientRect().top };
  });
  expect(result.zero).toBeCloseTo(result.textTop, 0);
  await page.locator('.canvas-scroll').evaluate(element => { element.scrollTop = 100; element.dispatchEvent(new Event('scroll')); });
  await expect.poll(() => page.locator('.vertical-ruler-scale').evaluate(element => element.getBoundingClientRect().top))
    .toBeCloseTo(result.initial - 100, 0);
});

test('F-04 page and paragraph changes update ruler origins while zoom leaves source measurements intact', async ({ page }) => {
  const expected = await page.locator('.document-content').evaluate((element: HTMLElement) => {
    const root = element as HTMLElement & { editor: Editor };
    root.editor.commands.setTextSelection(1);
    root.editor.commands.setPageSettings({ marginLeft: 35, gutter: 5 });
    root.editor.commands.updateAttributes('paragraph', { marginLeft: 20, textIndent: -10 });
    return JSON.stringify(root.editor.getJSON());
  });
  await page.getByRole('button', { name: '확대', exact: true }).click();
  const result = await page.evaluate(() => {
    const root = document.querySelector('.document-content') as HTMLElement & { editor: Editor };
    const ruler = document.querySelector('.ruler') as HTMLElement;
    const zero = ruler.querySelector('[data-ruler-mm="0"]') as SVGLineElement;
    const first = ruler.querySelector('.first-indent') as SVGElement;
    const following = ruler.querySelector('.following-indent') as SVGElement;
    return { content: JSON.stringify(root.editor.getJSON()), zero: Number(zero.getAttribute('x1')),
      first: Number.parseFloat(first.style.left) + 5, following: Number.parseFloat(following.style.left) + 5,
      labels: ruler.querySelectorAll('[data-ruler-cm]').length };
  });
  expect(result.content).toBe(expected);
  expect(result.zero).toBeCloseTo(40 * 96 / 25.4 * 1.15, 2);
  expect(result.first - result.zero).toBeCloseTo(20 * 96 / 72 * 1.15, 2);
  expect(result.following - result.first).toBeCloseTo(10 * 96 / 72 * 1.15, 2);
  expect(result.labels).toBeGreaterThan(10);
});

test('F-05 the horizontal ruler follows the selected section without modifying its page settings', async ({ page }) => {
  await page.locator('input[type=file]').setInputFiles('samples/08-two-sections.hwpx');
  await expect(page.locator('.document-content')).toContainText('두 번째 구역입니다.');
  const source = await page.locator('.document-content').evaluate((element: HTMLElement) => {
    const editor = (element as HTMLElement & { editor: Editor }).editor;
    const sections = editor.state.doc.attrs.hwpxSections.map((section: { id: string; pageSettings: Record<string, number> }) =>
      section.id === 's1' ? { ...section, pageSettings: { ...section.pageSettings, marginLeft: 40, gutter: 5 } } : section);
    editor.view.dispatch(editor.state.tr.setDocAttribute('hwpxSections', sections));
    editor.state.doc.forEach((node, pos) => {
      if (String(node.attrs.hwpxId).includes(':s1.') && node.isTextblock) editor.commands.setTextSelection(pos + 1);
    });
    return { json: JSON.stringify(editor.getJSON()), firstPage: editor.state.doc.attrs.pageSettings };
  });
  await expect(page.getByLabel('상태 표시줄')).toContainText('2/2구역');
  await expect.poll(async () => Number(await page.locator('.ruler [data-ruler-mm="0"]').getAttribute('x1')))
    .toBeCloseTo(45 * 96 / 25.4 * 1.05, 4);
  expect(await page.locator('.document-content').evaluate((element: HTMLElement) =>
    JSON.stringify((element as HTMLElement & { editor: Editor }).editor.getJSON()))).toBe(source.json);
  await page.locator('.document-content').evaluate((element: HTMLElement) =>
    (element as HTMLElement & { editor: Editor }).editor.commands.setTextSelection(1));
  await expect.poll(async () => Number(await page.locator('.ruler [data-ruler-mm="0"]').getAttribute('x1')))
    .toBeCloseTo((source.firstPage.marginLeft + source.firstPage.gutter) * 96 / 25.4 * 1.05, 4);
});
