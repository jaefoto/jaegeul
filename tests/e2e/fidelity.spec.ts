import { expect, test } from '@playwright/test';

const canvas = (page: import('@playwright/test').Page) => page.getByRole('textbox', { name: '문서 편집 영역' });
test.beforeEach(async ({ page }) => { await page.goto('/'); });

test('F-01 installed Mac formatting tools are present in their observed order', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 820 });
  const toolbar = page.getByRole('region', { name: '서식 도구 상자' });
  for (const name of ['굵게', '기울임', '밑줄', '취소선', '글자색', '형광펜']) await expect(toolbar.getByRole('button', { name, exact: true })).toBeVisible();
  await expect(toolbar.getByLabel('줄 간격', { exact: true })).toBeVisible();
  const labels = await toolbar.locator('button[aria-label]').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')));
  expect(labels.indexOf('취소선')).toBeGreaterThan(labels.indexOf('밑줄'));
  expect(labels.indexOf('글자색')).toBeGreaterThan(labels.indexOf('취소선'));
  expect(labels.indexOf('형광펜')).toBeGreaterThan(labels.indexOf('글자색'));
  await expect(page.getByRole('button', { name: '단 — 이번 버전에서 지원하지 않습니다', exact: true })).toBeVisible();
  const paste = page.getByRole('button', { name: '붙이기', exact: true }).locator('.native-tool-icon');
  await expect(paste).toHaveClass(/lucide-clipboard-paste/);
  expect(await paste.evaluate(icon => icon.getBoundingClientRect().width)).toBe(32);
  expect(await page.locator('.native-tool-icon').count()).toBe(38);
  await expect(page.locator('img[src*="mac-toolbar"]')).toHaveCount(0);
  await expect(toolbar.getByLabel('줄 간격', { exact: true })).toBeInViewport();
  await page.screenshot({ path: 'artifacts/fidelity-browser-1200x820.png' });
});

test('1.0 every toolbar button stays inside a 1000px window', async ({ page }) => {
  for (const width of [1000, 1100, 1200]) {
    await page.setViewportSize({ width, height: 820 });
    for (const bar of ['.main-toolbar', '.format-toolbar']) {
      const right = await page.locator(`${bar} :is(button, select, input):visible`).evaluateAll(items => Math.max(...items.map(item => item.getBoundingClientRect().right)));
      expect(right, `${bar} ${width}px`).toBeLessThanOrEqual(width);
    }
  }
});

test('F-02 Cmd+L opens a character dialog, cancel is unchanged and apply is one undo', async ({ page }) => {
  await canvas(page).fill('글자 모양 확인');
  await canvas(page).press('ControlOrMeta+a');
  await page.keyboard.press('Meta+l');
  const dialog = page.getByRole('dialog', { name: '글자 모양', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('글자 크기', { exact: true }).fill('18');
  await dialog.getByLabel('진하게', { exact: true }).check();
  await dialog.getByRole('button', { name: '취소', exact: true }).click();
  await expect(canvas(page).locator('strong')).toHaveCount(0);
  await canvas(page).press('Meta+l');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('글자 크기', { exact: true }).fill('18');
  await dialog.getByLabel('진하게', { exact: true }).check();
  await dialog.getByRole('button', { name: '설정', exact: true }).click();
  await expect(canvas(page).locator('strong')).toContainText('글자 모양 확인');
  await expect(canvas(page).locator('[style*="18pt"]').first()).toBeVisible();
  await page.getByRole('button', { name: '되돌리기', exact: true }).first().click();
  await expect(canvas(page)).toHaveText('글자 모양 확인');
  await expect(canvas(page).locator('strong')).toHaveCount(0);
  await expect(canvas(page).locator('[style*="18pt"]')).toHaveCount(0);
});

test('F-03 paragraph dialog applies line spacing and margins together and saves them', async ({ page }) => {
  await canvas(page).fill('문단 간격 확인');
  await canvas(page).press('Meta+t');
  const dialog = page.getByRole('dialog', { name: '문단 모양', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('줄 간격', { exact: true }).fill('180');
  await dialog.getByLabel('왼쪽 여백', { exact: true }).fill('12');
  await dialog.getByRole('button', { name: '설정', exact: true }).click();
  await expect(canvas(page).locator('p').first()).toHaveCSS('line-height', '24px');
  await expect(canvas(page).locator('p').first()).toHaveCSS('margin-left', '16px');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '저장', exact: true }).first().click();
  const download = await downloadPromise;
  await page.locator('input[type=file]').setInputFiles((await download.path())!);
  await expect(canvas(page).locator('p').first()).toHaveCSS('margin-left', '16px');
  await expect(canvas(page).locator('p').first()).toHaveCSS('line-height', '24px');
});

test('F-04 Cmd+Shift+H replaces every original Korean match and one undo restores them', async ({ page }) => {
  await canvas(page).fill('한글 문서 한글');
  await canvas(page).press('Meta+Shift+h');
  const dialog = page.getByRole('dialog', { name: '찾아 바꾸기', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('찾을 내용', { exact: true }).fill('한글');
  await dialog.getByLabel('바꿀 내용', { exact: true }).fill('우리 한글');
  await dialog.getByRole('button', { name: '모두 바꾸기', exact: true }).click();
  await expect(canvas(page)).toHaveText('우리 한글 문서 우리 한글');
  await dialog.getByRole('button', { name: '닫기', exact: true }).click();
  await page.getByRole('button', { name: '되돌리기', exact: true }).first().click();
  await expect(canvas(page)).toHaveText('한글 문서 한글');
});

test('F-05 F7 edits page orientation and margins as document data with undo', async ({ page }) => {
  await canvas(page).press('F7');
  const dialog = page.getByRole('dialog', { name: '편집 용지', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('가로', { exact: true }).check();
  await dialog.getByLabel('왼쪽 여백', { exact: true }).fill('20');
  await dialog.getByRole('button', { name: '설정', exact: true }).click();
  await expect(page.locator('.paper')).toHaveAttribute('data-orientation', 'landscape');
  await expect(page.getByTestId('save-status')).toContainText('변경사항 있음');
  await page.getByRole('button', { name: '되돌리기', exact: true }).first().click();
  await expect(page.locator('.paper')).toHaveAttribute('data-orientation', 'portrait');
  await expect(page.getByTestId('save-status')).toContainText('변경사항 없음');
});

test('F-01 plain table headers match the source without added fill or bold and use compact rows', async ({ page }) => {
  await page.getByRole('button', { name: '표 만들기', exact: true }).click();
  const header = canvas(page).locator('th').first();
  await expect(header).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(header).toHaveCSS('font-weight', '400');
  const height = await header.evaluate(element => element.getBoundingClientRect().height);
  expect(height).toBeGreaterThan(14);
  expect(height).toBeLessThan(23);
  await header.click();
  await page.keyboard.insertText('표 내용');
  await expect(header).toContainText('표 내용');
});
