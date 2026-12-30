import { test, expect } from '@playwright/test';
import type { Editor } from '@tiptap/core';

test.beforeEach(async ({ page }) => { await page.goto('/'); });

test('P-10 page gaps do not trigger their own second measurement and external size changes still repaginate', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    await document.fonts.ready;
    root.editor.unregisterPlugin('hancraftTypography');
    const frames = () => new Promise<void>(resolve => {
      let remaining = 8;
      const tick = () => --remaining ? requestAnimationFrame(tick) : resolve();
      requestAnimationFrame(tick);
    });
    await frames();
    let measurements = 0;
    root.addEventListener('hancraft-layout', () => measurements++);
    root.editor.commands.setContent({ type: 'doc', content: Array.from({ length: 90 }, () => ({ type: 'paragraph', content: [{ type: 'text', text: '쪽계산검증문장'.repeat(4) }] })) });
    await frames();
    const first = { measurements, gaps: root.querySelectorAll('.page-gap').length, json: JSON.stringify(root.editor.getJSON()) };
    measurements = 0;
    root.style.fontSize = '20pt';
    await frames();
    return { first, resized: { measurements, gaps: root.querySelectorAll('.page-gap').length, json: JSON.stringify(root.editor.getJSON()) } };
  });
  expect(result.first.gaps).toBeGreaterThan(0);
  expect(result.first.measurements).toBe(1);
  expect(result.resized.measurements).toBe(1);
  expect(result.resized.gaps).toBeGreaterThan(result.first.gaps);
  expect(result.resized.json).toBe(result.first.json);
});

test('P-01 measured pages have visible gaps and a cursor status without changing document data', async ({ page }) => {
  const expected = await page.evaluate(() => {
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    const paragraphs = Array.from({ length: 90 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `${i + 1}번째 한글 문장과 emoji 😀` }] }));
    root.editor.commands.setContent({ type: 'doc', content: paragraphs });
    root.editor.commands.setTextSelection(root.editor.state.doc.content.size - 1);
    return JSON.stringify(root.editor.getJSON());
  });
  await expect.poll(() => page.locator('.page-gap').count()).toBeGreaterThan(0);
  const result = await page.evaluate(async () => {
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    const url = '/src/editor/pages.ts'; const { measuredPages } = await import(url);
    return { content: JSON.stringify(root.editor.getJSON()), pages: measuredPages(root.editor).pages.length };
  });
  expect(result.content).toBe(expected);
  await expect(page.getByTestId('page-status')).toHaveText(`${result.pages}/${result.pages}쪽`);
  expect(await page.locator('.page-gap').count()).toBe(result.pages - 1);
  await expect(page.getByTestId('column-status')).toHaveText(`${Array.from('90번째 한글 문장과 emoji 😀').length + 1}칸`);
});

test('P-02 one long Korean paragraph splits only at real visual lines', async ({ page }) => {
  const content = '한국어와 emoji 😀 편집 화면 '.repeat(350);
  await page.getByRole('textbox', { name: '문서 편집 영역' }).fill(content);
  await expect.poll(() => page.locator('.page-gap').count()).toBeGreaterThan(0);
  const result = await page.evaluate(async () => {
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    const url = '/src/editor/pages.ts'; const { measuredPages } = await import(url);
    const layout = measuredPages(root.editor);
    const scale = Number.parseFloat(getComputedStyle(root.closest('.paper')!).zoom);
    return { text: root.editor.getText(), pages: layout.pages.length,
      gaps: Array.from(root.querySelectorAll('.page-gap')).map(element => ({ top: element.getBoundingClientRect().top, height: element.getBoundingClientRect().height / scale })),
      positions: layout.pages.slice(1).map((page: { fragments: { from: number }[] }) => page.fragments[0].from),
      size: root.editor.state.doc.content.size };
  });
  expect(result.text).toBe(content);
  expect(result.gaps).toHaveLength(result.pages - 1);
  expect(result.gaps.every(gap => gap.height > 24)).toBe(true);
  expect(result.positions.every((position: number, i: number) => position > 0 && position < result.size && (!i || position > result.positions[i - 1]))).toBe(true);
});

test('P-03 table rows move together and pagination decorations do not enter saved HTML', async ({ page }) => {
  await page.evaluate(() => {
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    root.editor.commands.setContent(`<table><tbody>${Array.from({ length: 80 }, (_, i) => `<tr><td><p>행 ${i + 1}</p></td><td><p>한글 😀</p></td></tr>`).join('')}</tbody></table><p>끝</p>`);
  });
  await expect.poll(() => page.locator('.page-gap-row').count()).toBeGreaterThan(0);
  const result = await page.evaluate(() => {
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    const widths = () => Array.from(root.querySelectorAll('tr:not(.page-gap-row)')).flatMap(row => Array.from(row.querySelectorAll('td')).map(cell => cell.getBoundingClientRect().width));
    const decorated = widths();
    const result = { html: root.editor.getHTML(), rows: root.querySelectorAll('tr:not(.page-gap-row)').length, text: root.editor.getText() };
    root.editor.unregisterPlugin('hancraftPages');
    return { ...result, decorated, plain: widths() };
  });
  expect(result.rows).toBe(80);
  expect(result.html).not.toContain('page-gap');
  expect(result.text).toContain('행 80');
  result.decorated.forEach((width, i) => expect(width).toBeCloseTo(result.plain[i], 0));
});

test('P-04 numeric controls type, choose and step through the same undoable format commands', async ({ page }) => {
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  await editor.fill('한글 크기'); await editor.press('ControlOrMeta+a');
  await page.getByLabel('글자 크기', { exact: true }).fill('17');
  await page.getByLabel('글자 크기', { exact: true }).press('Enter');
  await expect(editor.locator('[style*="17pt"]').first()).toBeVisible();
  await page.getByRole('button', { name: '글자 크기 늘리기', exact: true }).click();
  await expect(page.getByLabel('글자 크기', { exact: true })).toHaveValue('18.0');
  await page.getByRole('button', { name: '되돌리기', exact: true }).click();
  await expect(page.getByLabel('글자 크기', { exact: true })).toHaveValue('17.0');
  await page.getByRole('button', { name: '줄 간격 목록', exact: true }).click();
  await page.getByRole('option', { name: '200 %', exact: true }).click();
  await expect(editor.locator('p').first()).toHaveAttribute('data-line-spacing', '200');
  await expect(editor.locator('[style*="17pt"]').first()).toHaveCSS('line-height', '45.3333px');
});

test('P-05 Ctrl Enter splits, displays two pages, saves and undo restores one page', async ({ page }) => {
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  await editor.fill('첫째 쪽'); await editor.press('End');
  await editor.press('Control+Enter');
  await expect(page.getByTestId('page-status')).toHaveText('2/2쪽');
  await expect(editor.locator('p[data-page-break-before=true]')).toHaveCount(1);
  await page.getByRole('button', { name: '되돌리기', exact: true }).click();
  await expect(page.getByTestId('page-status')).toHaveText('1/1쪽');
  await expect(editor.locator('p')).toHaveCount(1);
  await expect(editor).toHaveText('첫째 쪽');
  await page.getByRole('button', { name: '다시 실행', exact: true }).click();
  await expect(page.getByTestId('page-status')).toHaveText('2/2쪽');
});

test('P-06 invalid layout reports an error and recovers after undo without losing text', async ({ page }) => {
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  await editor.fill('보존할 한글');
  await page.evaluate(() => {
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    root.editor.commands.setPageSettings({ height: 1 });
  });
  await expect(page.getByTestId('page-status')).toHaveText('쪽 계산 오류');
  await expect(editor).toHaveText('보존할 한글');
  await page.getByRole('button', { name: '되돌리기', exact: true }).click();
  await expect(page.getByTestId('page-status')).toHaveText('1/1쪽');
});

test('P-07 paragraph marks do not move centred text or increase table row height', async ({ page }) => {
  const result = await page.evaluate(() => {
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    root.editor.commands.setContent('<p style="text-align:center"><span style="font-size:18pt">가운데 한글</span></p><table><tr><td><p>셀 글자</p></td><td><p>다음</p></td></tr></table>');
    const shell = root.closest('.app-shell')!;
    const measure = () => { const range = document.createRange(); range.selectNodeContents(root.querySelector('p span')!); return { left: range.getBoundingClientRect().left, height: root.querySelector('tr')!.getBoundingClientRect().height }; };
    const visible = measure(); shell.classList.remove('show-paragraph-marks'); const hidden = measure(); shell.classList.add('show-paragraph-marks');
    return { visible, hidden };
  });
  expect(result.visible.left).toBeCloseTo(result.hidden.left, 0);
  expect(result.visible.height).toBeCloseTo(result.hidden.height, 0);
});

test('P-08 source table width and outer margins survive the table view and row edits', async ({ page }) => {
  const measure = () => page.evaluate(() => {
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    const table = root.querySelector('table')!;
    const scale = Number.parseFloat(getComputedStyle(root.closest('.paper')!).zoom);
    return { width: table.getBoundingClientRect().width / scale, left: (table.getBoundingClientRect().left - root.getBoundingClientRect().left) / scale };
  });
  await page.evaluate(() => {
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    root.editor.commands.setContent({ type: 'doc', content: [{ type: 'table', attrs: { hwpxTableLayout: { width: 300, marginLeft: 4, marginRight: 6, marginTop: 2, marginBottom: 8, cellSpacing: 0 } }, content: [{ type: 'tableRow', content: [0, 1].map(i => ({ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: `셀${i}` }] }] })) }] }] });
    root.editor.commands.setTextSelection(4);
  });
  const before = await measure();
  expect(before.width).toBeCloseTo(300, 0);
  expect(before.left).toBeCloseTo(4, 0);
  await expect(page.locator('.tableWrapper')).toHaveCSS('overflow', 'visible');
  await page.getByRole('button', { name: '아래에 행 추가', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '문서 편집 영역' }).locator('tr')).toHaveCount(2);
  const after = await measure();
  expect(after.width).toBeCloseTo(300, 0);
  expect(after.left).toBeCloseTo(4, 0);
});

test('P-09 source borders paint within the cell geometry without making each row taller', async ({ page }) => {
  const height = await page.evaluate(() => {
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    const border = Object.fromEntries(['Top','Right','Bottom','Left'].flatMap(side => [[`border${side}Width`, 0.12 * 96 / 25.4], [`border${side}Style`, 'solid'], [`border${side}Color`, '#000000']]));
    root.editor.commands.setContent({ type: 'doc', content: [{ type: 'table', attrs: { hwpxTableLayout: { width: 300, cellSpacing: 0 } }, content: [{ type: 'tableRow', content: [0, 1].map(i => ({ type: 'tableCell', attrs: { hwpxCellLayout: { width: 150, height: 13.3333333333, paddingTop: 1.88, paddingBottom: 1.88, paddingLeft: 6.8, paddingRight: 6.8, ...border } }, content: [{ type: 'paragraph', content: [{ type: 'text', text: `셀${i}` }] }] })) }] }] });
    const scale = Number.parseFloat(getComputedStyle(root.closest('.paper')!).zoom);
    return root.querySelector('tr')!.getBoundingClientRect().height / scale;
  });
  expect(height).toBeCloseTo(10 * 96 / 72 + 1.88 * 2, 1);
  await expect(page.locator('td').first()).toHaveCSS('border-top-width', '0px');
  const border = await page.locator('td').first().evaluate(cell => getComputedStyle(cell, '::before').borderTopStyle);
  expect(border).toBe('solid');
});

test('AC-31 the actual source style applies, undoes once, saves and reopens through the screen', async ({ page }) => {
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  await page.locator('input[type=file]').setInputFiles('samples/02-mixed-format.hwpx');
  await expect(editor).toContainText('굵게');
  await editor.press('ControlOrMeta+a');
  await page.getByLabel('글자 크기', { exact: true }).fill('17');
  await page.getByLabel('글자 크기', { exact: true }).press('Enter');
  const before = await editor.evaluate(root => JSON.stringify((root as HTMLElement & { editor: Editor }).editor.getJSON()));
  await page.getByRole('combobox', { name: '스타일', exact: true }).click();
  await page.getByRole('option', { name: '기본', exact: true }).click();
  await expect(page.getByLabel('글자 크기', { exact: true })).toHaveValue('11.0');
  await expect(editor.locator('strong,em,u')).toHaveCount(0);
  await page.getByRole('button', { name: '되돌리기', exact: true }).click();
  expect(await editor.evaluate(root => JSON.stringify((root as HTMLElement & { editor: Editor }).editor.getJSON()))).toBe(before);
  await page.getByRole('button', { name: '다시 실행', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '저장', exact: true }).click();
  const saved = await (await download).path();
  await page.locator('input[type=file]').setInputFiles(saved!);
  await expect(editor.locator('strong,em,u')).toHaveCount(0);
  await expect(editor.locator('p').first()).toHaveAttribute('data-hwpx-style', '0');
  await expect(page.getByLabel('글자 크기', { exact: true })).toHaveValue('11.0');
});
