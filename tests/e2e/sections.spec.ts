import { test, expect } from '@playwright/test';
import type { Editor } from '@tiptap/core';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles('samples/09-mixed-page-sizes.hwpx');
  await expect(page.locator('.document-content')).toContainText('3구역 용지·여백 시험');
  await expect(page.getByTestId('page-status')).not.toHaveText('쪽 계산 오류');
});

test('S-01 each section wraps inside its own physical body width without entering document data', async ({ page }) => {
  const original = await page.locator('.document-content').evaluate((element: HTMLElement) => JSON.stringify((element as HTMLElement & { editor: Editor }).editor.getJSON()));
  await page.getByRole('button', { name: '확대', exact: true }).click();
  await page.getByRole('button', { name: '축소', exact: true }).click();
  const result = await page.locator('.document-content').evaluate(async (element: HTMLElement) => {
    const editor = (element as HTMLElement & { editor: Editor }).editor;
    await new Promise(resolve => setTimeout(resolve, 150));
    const source = JSON.stringify(editor.getJSON());
    const paper = element.closest('.paper') as HTMLElement;
    const scale = Number.parseFloat(getComputedStyle(paper).zoom);
    const paragraphs = [0, 1, 2].map(i => element.querySelector<HTMLElement>(`p[data-hwpx-id*=":s${i}."]`)!);
    const widths = paragraphs.map(p => p.getBoundingClientRect().width / scale);
    const url = '/src/editor/pages.ts'; const { measuredPages } = await import(url);
    const layout = measuredPages(editor);
    const lines = [0, 1, 2].map(i => layout.pages.filter((p: { section: string }) => p.section === `s${i}`)
      .flatMap((p: { fragments: { blockId: string; lines: unknown[] }[] }) => p.fragments)
      .filter((f: { blockId: string }) => f.blockId === element.querySelectorAll(`p[data-hwpx-id*=":s${i}."]`)[1].getAttribute('data-hwpx-id'))
      .flatMap((f: { lines: unknown[] }) => f.lines).length);
    return { widths, lines, source, after: JSON.stringify(editor.getJSON()), html: editor.getHTML() };
  });
  // Physical source widths: 210−30−30, 297−40−15, 148−20−20 mm.
  [150, 242, 108].forEach((mm, i) => expect(result.widths[i]).toBeCloseTo(mm * 96 / 25.4, 0));
  expect(result.lines[1]).toBeLessThan(result.lines[0]);
  expect(result.lines[2]).toBeGreaterThan(result.lines[0]);
  expect(result.after).toBe(original);
  expect(result.html).not.toMatch(/section-view|data-view-section|page-surface|page-gap/);
});

test('S-02 every page paints its own size and the first text starts at that section margin', async ({ page }) => {
  await expect.poll(() => page.locator('.page-surface').count()).toBeGreaterThanOrEqual(3);
  const result = await page.evaluate(() => {
    const root = document.querySelector('.document-content') as HTMLElement;
    const paper = root.closest('.paper') as HTMLElement;
    const scale = Number.parseFloat(getComputedStyle(paper).zoom);
    return [0, 1, 2].map(i => {
      const surface = document.querySelector<HTMLElement>(`.page-surface[data-page-section="s${i}"]`)!;
      const rect = surface.getBoundingClientRect();
      const block = root.querySelector<HTMLElement>(`p[data-hwpx-id*=":s${i}."]`)!;
      const text = document.createTreeWalker(block, NodeFilter.SHOW_TEXT).nextNode()!;
      const range = document.createRange(); range.selectNodeContents(text);
      return { width: rect.width / scale, height: rect.height / scale,
        center: (rect.left + rect.right) / 2, x: (block.getBoundingClientRect().left - rect.left) / scale,
        y: (block.getBoundingClientRect().top - rect.top) / scale,
        textTop: (range.getClientRects()[0].top - rect.top) / scale };
    });
  });
  [[210, 297, 30, 30], [297, 210, 40, 20], [148, 210, 20, 20]].forEach(([w, h, x, y], i) => {
    expect(result[i].width).toBeCloseTo(w * 96 / 25.4, 0);
    expect(result[i].height).toBeCloseTo(h * 96 / 25.4, 0);
    expect(result[i].center).toBeCloseTo(result[0].center, 0);
    expect(result[i].x).toBeCloseTo(x * 96 / 25.4, 0);
    // Section breaks are inline view gaps in the first paragraph. Glyphs,
    // rather than that paragraph's gap-inclusive box, must start in the body.
    expect(result[i].textTop).toBeGreaterThanOrEqual(y * 96 / 25.4 - 10);
    expect(result[i].textTop).toBeLessThan(y * 96 / 25.4 + 30);
  });
});

test('S-03 a later section ruler aligns with its centred page while source table widths remain intact', async ({ page }) => {
  await page.locator('.document-content').evaluate((element: HTMLElement) => {
    const editor = (element as HTMLElement & { editor: Editor }).editor;
    editor.state.doc.forEach((node, position) => {
      if (node.isTextblock && String(node.attrs.hwpxId).includes(':s2.')) editor.commands.setTextSelection(position + 1);
    });
  });
  await expect(page.getByLabel('상태 표시줄')).toContainText('3/3구역');
  const result = await page.evaluate(() => {
    const root = document.querySelector('.document-content') as HTMLElement;
    const paper = root.closest('.paper') as HTMLElement;
    const scale = Number.parseFloat(getComputedStyle(paper).zoom);
    const ruler = document.querySelector('.ruler') as HTMLElement;
    const tick = ruler.querySelector('[data-ruler-mm="0"]')!;
    return { zero: ruler.getBoundingClientRect().left + Number(tick.getAttribute('x1')),
      textLeft: root.querySelector<HTMLElement>('p[data-hwpx-id*=":s2."]')!.getBoundingClientRect().left,
      tables: Array.from(root.querySelectorAll('table')).map(table => table.getBoundingClientRect().width / scale) };
  });
  expect(result.zero).toBeCloseTo(result.textLeft, 0);
  [140, 200, 90].forEach((mm, i) => expect(result.tables[i]).toBeCloseTo(mm * 96 / 25.4, 0));
});

test('S-04 later-section input, undo, save and reopen preserve all section geometry', async ({ page }) => {
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  const original = await editor.evaluate((element: HTMLElement) => JSON.stringify((element as HTMLElement & { editor: Editor }).editor.getJSON()));
  await editor.evaluate((element: HTMLElement) => {
    const editor = (element as HTMLElement & { editor: Editor }).editor;
    editor.state.doc.forEach((node, position) => {
      if (node.isTextblock && String(node.attrs.hwpxId).includes(':s2.')) editor.commands.setTextSelection(position + 1);
    });
    editor.commands.insertContent('구역 편집 확인 ');
  });
  await expect(editor).toContainText('구역 편집 확인');
  await page.getByRole('button', { name: '되돌리기', exact: true }).click();
  expect(await editor.evaluate((element: HTMLElement) => JSON.stringify((element as HTMLElement & { editor: Editor }).editor.getJSON()))).toBe(original);
  await page.getByRole('button', { name: '다시 실행', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '저장', exact: true }).click();
  const saved = await (await download).path();
  await page.locator('input[type=file]').setInputFiles(saved!);
  await expect(editor).toContainText('구역 편집 확인');
  await expect.poll(() => page.locator('.page-surface').count()).toBeGreaterThanOrEqual(3);
  const settings = await editor.evaluate((element: HTMLElement) => (element as HTMLElement & { editor: Editor }).editor.state.doc.attrs.hwpxSections.map((s: { pageSettings: unknown }) => s.pageSettings));
  expect(settings[0]).toMatchObject({ width: 210, height: 297, marginLeft: 30 });
  expect(settings[1]).toMatchObject({ width: 297, height: 210, marginLeft: 40 });
  expect(settings[2]).toMatchObject({ width: 148, height: 210, marginLeft: 20 });
});

test('S-05 print removes screen positioning and page paint while keeping named section pages', async ({ page }) => {
  await expect.poll(() => page.locator('.page-surface').count()).toBeGreaterThanOrEqual(3);
  await expect(page.locator('.section-gap')).toHaveCount(2);
  const gaps = await page.locator('.section-gap').evaluateAll(elements => elements.map(element => (element as HTMLElement).style.page));
  expect(gaps).toEqual(['hancraft-s1', 'hancraft-s2']);
  await page.emulateMedia({ media: 'print' });
  const result = await page.locator('.document-content').evaluate((element: HTMLElement) =>
    [0, 1, 2].map(i => element.querySelector<HTMLElement>(`p[data-hwpx-id*=":s${i}."]`)!).map(block => ({
      left: getComputedStyle(block).left, page: getComputedStyle(block).page, width: block.getBoundingClientRect().width,
    })));
  for (const [i, block] of result.entries()) {
    expect(['auto', '0px']).toContain(block.left);
    expect(block.page).toBe(`hancraft-s${i}`);
    expect(block.width).toBeCloseTo([150, 242, 108][i] * 96 / 25.4, 0);
  }
  await expect(page.locator('.page-surface').first()).toBeHidden();
});

test('S-06 adjacent section paragraph margins stay independent across the page boundary', async ({ page }) => {
  const result = await page.locator('.document-content').evaluate(async (element: HTMLElement) => {
    const editor = (element as HTMLElement & { editor: Editor }).editor;
    const change = (section: number, first: boolean, attrs: Record<string, number>) => {
      const blocks: { pos: number; attrs: Record<string, unknown> }[] = [];
      editor.state.doc.forEach((node, pos) => {
        if (node.isTextblock && String(node.attrs.hwpxId).includes(`:s${section}.`)) blocks.push({ pos, attrs: node.attrs });
      });
      const block = first ? blocks[0] : blocks.at(-1)!;
      editor.view.dispatch(editor.state.tr.setNodeMarkup(block.pos, undefined, { ...block.attrs, ...attrs }));
    };
    const top = async () => {
      await new Promise(resolve => setTimeout(resolve, 200));
      const block = element.querySelector<HTMLElement>('p[data-hwpx-id*=":s2."]')!;
      const text = document.createTreeWalker(block, NodeFilter.SHOW_TEXT).nextNode()!;
      const range = document.createRange(); range.selectNodeContents(text);
      const surface = document.querySelector('.page-surface[data-page-section="s2"]')!;
      return (range.getBoundingClientRect().top - surface.getBoundingClientRect().top) / 1.05;
    };
    const original = await top();
    change(2, true, { spaceBefore: 20 });
    const before = await top();
    change(1, false, { spaceAfter: 30 });
    const both = await top();
    return { original, before, both };
  });
  expect(result.before - result.original).toBeCloseTo(20 * 96 / 72, 0);
  expect(result.both).toBeCloseTo(result.before, 0);
});

test('S-07 print media preserves the measured screen pages and restores them after printing', async ({ page }) => {
  await expect(page.locator('.section-gap')).toHaveCount(2);
  const before = await page.locator('.document-content').evaluate(async (element: HTMLElement) => {
    const editor = (element as HTMLElement & { editor: Editor }).editor;
    const url = '/src/editor/pages.ts'; const { measuredPages } = await import(url);
    return { json: JSON.stringify(editor.getJSON()), layout: JSON.stringify(measuredPages(editor)) };
  });
  await page.emulateMedia({ media: 'print' });
  await page.waitForTimeout(250);
  const during = await page.locator('.document-content').evaluate(async (element: HTMLElement) => {
    const editor = (element as HTMLElement & { editor: Editor }).editor;
    const url = '/src/editor/pages.ts'; const { measuredPages, pageLayoutError } = await import(url);
    return { json: JSON.stringify(editor.getJSON()), layout: JSON.stringify(measuredPages(editor)), error: pageLayoutError(editor) };
  });
  expect(during.error).toBeUndefined();
  expect(during.layout).toBe(before.layout);
  expect(during.json).toBe(before.json);
  await page.emulateMedia({ media: 'screen' });
  await expect(page.locator('.section-gap')).toHaveCount(2);
});

test('S-08 the selected-section horizontal ruler remains visible while the document scrolls', async ({ page }) => {
  const top = await page.locator('.ruler').evaluate(element => element.getBoundingClientRect().top);
  for (const scroll of [20, 100, 900]) {
    await page.locator('.canvas-scroll').evaluate((element, value) => { element.scrollTop = value; }, scroll);
    await expect.poll(() => page.locator('.ruler').evaluate(element => element.getBoundingClientRect().top)).toBeCloseTo(top, 0);
  }
});

test('S-09 two short sections retain the boundary widget after repeated layout passes', async ({ page }) => {
  await page.locator('input[type=file]').setInputFiles('samples/08-two-sections.hwpx');
  await expect(page.getByTestId('page-status')).toHaveText('1/2쪽');
  await expect(page.locator('.section-gap')).toHaveCount(1);
  await page.waitForTimeout(200);
  await expect(page.locator('.section-gap')).toHaveCount(1);
  const position = await page.locator('.document-content').evaluate(root => {
    const paragraphs = root.querySelectorAll('p');
    const surfaces = document.querySelectorAll('.page-surface');
    return paragraphs[1].getBoundingClientRect().top - surfaces[1].getBoundingClientRect().top;
  });
  expect(position).toBeCloseTo(30 * 96 / 25.4 * 1.05, 0);
});

test('S-10 printed short sections contain each original paragraph once on exactly two pages', async ({ page }) => {
  test.skip(process.platform !== 'darwin', 'PDFKit text and page inspection requires macOS');
  await page.locator('input[type=file]').setInputFiles('samples/08-two-sections.hwpx');
  await expect(page.locator('.section-gap')).toHaveCount(1);
  await expect.poll(() => page.locator('.hancraft-baseline').count()).toBeGreaterThan(0);
  mkdirSync('artifacts/sections05', { recursive: true });
  const file = 'artifacts/sections05/browser-two-sections.pdf';
  await page.pdf({ path: file, preferCSSPageSize: true, printBackground: true });
  const parsed = spawnSync('swift', ['scripts/inspect-pdf.swift', file], { encoding: 'utf8' });
  expect(parsed.status, parsed.stderr).toBe(0);
  const result = JSON.parse(parsed.stdout);
  expect(result.pages).toBe(2);
  expect(result.pageDetails.map((detail: { text: string }) => detail.text.replace(/\s/g, ''))).toEqual([
    '첫번째구역입니다.', '두번째구역입니다.구역별내용이유지됩니다.',
  ]);
});

test('S-11 Enter at a section opening keeps both split paragraphs after its page boundary through undo and save', async ({ page }) => {
  const editor = page.locator('.document-content');
  const before = await editor.evaluate((element: HTMLElement) => {
    const editor = (element as HTMLElement & { editor: Editor }).editor;
    const before = { json: editor.getJSON(), text: editor.state.doc.textContent };
    editor.state.doc.forEach((node, pos) => {
      if (node.isTextblock && String(node.attrs.hwpxId).endsWith(':s2.p0')) editor.commands.setTextSelection(pos + 6);
    });
    editor.commands.focus(undefined, { scrollIntoView: false });
    return before;
  });
  // Tiptap은 다음 애니메이션 프레임에서 편집기에 초점을 줍니다.
  await expect(editor).toBeFocused();
  await page.keyboard.press('Enter');
  const halves = editor.locator('p[data-hwpx-id$=":s2.p0"]');
  await expect(halves).toHaveCount(2);
  await expect.poll(() => halves.first().evaluate(element => element.previousElementSibling?.classList.contains('section-gap'))).toBe(true);
  const positions = await halves.evaluateAll(elements => {
    const surface = document.querySelector('.page-surface[data-page-section="s2"]')!.getBoundingClientRect();
    return elements.map(element => element.getBoundingClientRect().top - surface.top);
  });
  expect(positions[0]).toBeGreaterThanOrEqual(0);
  expect(positions[1]).toBeGreaterThan(positions[0]);
  await page.getByRole('button', { name: '되돌리기', exact: true }).click();
  expect(await editor.evaluate((element: HTMLElement) => (element as HTMLElement & { editor: Editor }).editor.getJSON())).toEqual(before.json);
  await page.getByRole('button', { name: '다시 실행', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '저장', exact: true }).click();
  await page.locator('input[type=file]').setInputFiles((await (await download).path())!);
  expect(await editor.evaluate((element: HTMLElement) => (element as HTMLElement & { editor: Editor }).editor.state.doc.textContent)).toBe(before.text);
  await expect(editor.locator('[data-view-section="s2"]').first()).toContainText('3구역 용');
});

test('S-12 mixed-size PDF pages retain physical 11pt body and 10pt table text without global shrinking', async ({ page }) => {
  test.skip(process.platform !== 'darwin', 'Physical PDF font inspection requires PDFKit');
  await expect(page.locator('.section-gap')).toHaveCount(2);
  await expect.poll(() => page.locator('.hancraft-baseline').count()).toBeGreaterThan(0);
  mkdirSync('artifacts/sections05', { recursive: true });
  const file = 'artifacts/sections05/browser-mixed-unscaled.pdf';
  await page.pdf({ path: file, preferCSSPageSize: true, printBackground: true });
  const parsed = spawnSync('swift', ['scripts/inspect-pdf.swift', file], { encoding: 'utf8' });
  expect(parsed.status, parsed.stderr).toBe(0);
  const result = JSON.parse(parsed.stdout);
  for (const detail of result.pageDetails) {
    expect(detail.fontSizes.some((pt: number) => Math.abs(pt - 11) < .1)).toBe(true);
    for (const pt of detail.fontSizes) expect(Math.min(Math.abs(pt - 10), Math.abs(pt - 11))).toBeLessThan(.1);
  }
  expect(result.pages).toBe(7);
});
