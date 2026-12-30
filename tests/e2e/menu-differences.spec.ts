import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1200, height: 820 } });
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any;
    w.hancraft = { platform: 'darwin', onCommand: (cb: any) => { w.__nativeCommand = cb; return () => {}; },
      listFonts: async () => ['함초롬바탕', '.Hidden System Font', 'sans-serif', '정상 공개 글꼴'] };
  });
  await page.goto('/');
});

// 1.0부터 위쪽 도구 위치는 2026-12-30에 정한 묶음 화면 기준이다. 상태 표시줄 값은 2026-10-16에 잰 값이다.
test('CD-01/02/18 status controls show minus for zoom out and plus for zoom in, with fixed widths and arrow cursor', async ({ page }) => {
  const footer = page.getByLabel('상태 표시줄');
  await expect(footer.getByRole('button', { name: '축소', exact: true }).locator('svg')).toHaveClass(/lucide-minus/);
  await expect(footer.getByRole('button', { name: '확대', exact: true }).locator('svg')).toHaveClass(/lucide-plus/);
  await expect(page.getByLabel('확대 비율', { exact: true })).toHaveCSS('cursor', 'default');
  const centers = await footer.locator(':scope > span, :scope > button[data-testid=character-count]').evaluateAll(nodes => nodes.slice(0, 8).map(n => {
    const r = n.getBoundingClientRect(); return r.x + r.width / 2;
  }));
  expect(centers).toEqual([32, 71.5, 106.5, 143, 183, 233.5, 290, 337.5]);
  for (const [name, x] of [['쪽 윤곽', 844], ['폭 맞춤', 875], ['쪽 맞춤', 906], ['축소', 944], ['확대', 1074]] as const) {
    const rect = (await footer.getByRole('button', { name, exact: true }).boundingBox())!;
    expect(rect.x, name).toBeCloseTo(x, 0); expect(rect.width, name).toBe(34);
  }
});

test('CD-03/05/08/09 format controls have separate arrows and the measured positions', async ({ page }) => {
  const rects = await page.evaluate(() => Object.fromEntries([
    ['new', '[aria-label="새 문서"]'], ['saveArrow', '[aria-label="저장 메뉴"]'], ['style', '.style-select'], ['scope', '.font-scope'],
    ['font', '[aria-label="글꼴"]'], ['bold', '[aria-label="굵게"]'], ['justify', '[aria-label="양쪽 정렬"]'],
  ].map(([key, selector]) => [key, document.querySelector(selector)!.getBoundingClientRect().toJSON()])));
  for (const [key, x, width] of [['new', 18, 26], ['saveArrow', 94, 18], ['style', 228, 83], ['scope', 322, 83], ['font', 414, 120], ['bold', 660, 26], ['justify', 889, 26]] as const) {
    expect(rects[key].x, key).toBeCloseTo(x, 0); expect(rects[key].width, key).toBe(width);
  }
  await expect(page.getByRole('button', { name: '밑줄 설정 — 이번 버전에서 지원하지 않습니다', exact: true })).toBeVisible();
  await expect(page.getByLabel('글꼴 범위', { exact: true })).toHaveCSS('color', 'rgb(237, 237, 237)');
  await expect(page.getByRole('button', { name: '서식 대화상자', exact: true }).locator('.lucide-chevrons-down')).toBeVisible();
});

test('CD-04/06/07 dropdown glyphs and current-color bars remain visible', async ({ page }) => {
  await expect(page.locator('.style-select .combo-chevron svg')).toBeVisible();
  await expect(page.locator('.number-steps svg').first()).toBeVisible();
  const ink = page.getByRole('button', { name: '글자색', exact: true });
  const marker = page.getByRole('button', { name: '형광펜', exact: true });
  await expect(ink.locator('.current-color')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  await expect(marker.locator('.current-color')).toHaveCSS('background-color', 'rgb(255, 255, 0)');
  for (const label of ['배분 정렬', '나눔 정렬']) {
    const button = page.getByRole('button', { name: `${label} — 이번 버전에서 지원하지 않습니다`, exact: true });
    await expect(button).toBeDisabled(); await expect(button).toHaveCSS('opacity', '1');
  }
});

test('CD-10/11 large tools and search controls keep their measured boxes', async ({ page }) => {
  for (const [prefix, x, width] of [['오려 두기', 20, 65], ['복사하기', 83, 61], ['붙이기', 142, 58], ['모양 복사', 198, 65], ['표 만들기', 285, 58], ['차트', 341, 58], ['누름틀', 533, 58], ['개체 선택', 613, 65], ['개체 보호', 676, 69], ['단 —', 743, 58]] as const) {
    const b = (await page.locator(`.main-toolbar button[aria-label^="${prefix}"]`).boundingBox())!;
    expect(b.x, prefix).toBeCloseTo(x, 0); expect(b.width, prefix).toBe(width);
  }
  const label = (await page.locator('[aria-label="붙이기"] > span:last-child').boundingBox())!;
  expect(label.y).toBe(82);
  const search = (await page.locator('.toolbar-search').boundingBox())!;
  expect(search.x).toBeCloseTo(904.5, 0); expect(search.y).toBe(50); expect(search.width).toBe(210);
  const work = (await page.getByRole('button', { name: '작업 창', exact: true }).boundingBox())!;
  expect(work.y).toBe(75); expect(work.height).toBe(26);
});

test('CD-14/15 opening a document keeps the toolbar free of hidden families and success popups', async ({ page }) => {
  const font = page.getByLabel('글꼴', { exact: true });
  await expect(font.locator('option[value="정상 공개 글꼴"]')).toHaveCount(1);
  const families = await font.locator('option').allTextContents();
  for (const hidden of ['.Hidden System Font', 'sans-serif', 'serif']) expect(families).not.toContain(hidden);
  await page.locator('input[type=file]').setInputFiles('samples/01-korean.hwpx');
  await expect(page.getByRole('textbox', { name: '문서 편집 영역' })).toContainText('안녕하세요');
  await expect(page.locator('.toast')).toHaveCount(0);
  await page.locator('input[type=file]').setInputFiles({ name: 'broken.hwpx', mimeType: 'application/hwp+zip', buffer: Buffer.from('invalid') });
  await expect(page.getByRole('alert')).toBeVisible();
});

test('CD-17 scrolling text cannot paint through the ruler gap', async ({ page }) => {
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  await editor.fill(Array.from({ length: 55 }, (_, i) => `눈금자 가림 확인 ${i}`).join('\n'));
  const canvas = page.getByLabel('문서 작업 공간', { exact: true });
  await canvas.evaluate(n => { n.scrollTop = 0; });
  const workspace = (await canvas.boundingBox())!;
  const clip = { x: 350, y: workspace.y + 32, width: 280, height: 10 };
  const emptyGap = await page.screenshot({ clip });
  await canvas.evaluate(n => { n.scrollTop = 200; });
  await expect.poll(() => canvas.evaluate(n => n.scrollTop)).toBe(200);
  await expect.poll(async () => (await page.screenshot({ clip })).equals(emptyGap)).toBe(true);
});

test('CD-02b zoom uses the observed 10–500 percent range and preserves document data', async ({ page }) => {
  const slider = page.getByLabel('확대 비율', { exact: true });
  await expect(slider).toHaveAttribute('min', '10');
  await expect(slider).toHaveAttribute('max', '500');
  await expect(slider).toHaveValue('105');
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  await editor.fill('확대 비율을 바꾸어도 보존할 한글');
  const snapshot = await editor.evaluate((n: any) => JSON.stringify(n.editor.getJSON()));
  for (const value of [10, 500, 105]) {
    await slider.fill(String(value));
    await expect(page.getByTestId('zoom-value')).toHaveText(`${value}%`);
    await expect(slider).toHaveValue(String(value));
  }
  expect(await editor.evaluate((n: any) => JSON.stringify(n.editor.getJSON()))).toBe(snapshot);
});

for (const width of [961, 1000, 1100]) test(`CD-03 toolbar controls remain reachable at ${width} point width`, async ({ page }) => {
  await page.setViewportSize({ width, height: 700 });
  const toolbar = page.getByLabel('서식 도구 상자', { exact: true });
  if (await toolbar.evaluate(n => n.scrollWidth > n.clientWidth)) {
    await toolbar.hover();
    await page.mouse.wheel(500, 0);
    await expect.poll(() => toolbar.evaluate(n => n.scrollLeft)).toBeGreaterThan(0);
  }
  const spacing = page.getByLabel('줄 간격', { exact: true });
  await spacing.scrollIntoViewIfNeeded();
  await expect(spacing).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: '줄 간격 목록', exact: true }).click();
  const option = page.getByRole('option', { name: '180 %', exact: true });
  await expect(option).toBeInViewport(); await option.click();
  await expect(spacing).toHaveValue('180');
  await page.getByRole('button', { name: '도움말', exact: true }).scrollIntoViewIfNeeded();
  await expect(page.getByRole('button', { name: '도움말', exact: true })).toBeInViewport();
});
