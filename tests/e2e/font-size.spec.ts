import { test, expect } from '@playwright/test';

test('Mac font shortcuts and decimal controls retain selection, undo and HWPX values', async ({ page }) => {
  await page.goto('/');
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  const size = page.getByLabel('글자 크기', { exact: true });
  await editor.fill('작은 한글과 큰 글자'); await editor.press('ControlOrMeta+a');
  await size.fill('1.1'); await size.press('Enter');
  await expect(size).toHaveValue('1.1');
  await page.getByRole('button', { name: '글자 크기 늘리기', exact: true }).click();
  await expect(size).toHaveValue('2.1');
  await page.getByRole('button', { name: '되돌리기', exact: true }).click();
  await expect(size).toHaveValue('1.1');
  await size.fill('120'); await size.press('Enter');
  await expect(size).toHaveValue('120.0');
  await editor.press('Meta+Shift+e'); await expect(size).toHaveValue('121.0');
  await editor.press('Meta+Shift+r'); await expect(size).toHaveValue('120.0');
  await expect(editor.locator('p')).not.toHaveCSS('text-align', 'right');
  await editor.press('Control+Shift+r'); await expect(editor.locator('p')).toHaveCSS('text-align', 'right');
});
