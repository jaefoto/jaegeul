import { test, expect } from '@playwright/test';
import type { Editor } from '@tiptap/core';

test('LS-T01 toolbar keeps fixed spacing units and hundredths through input and one undo', async ({ page }) => {
  await page.goto('/');
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  await editor.fill('고정 줄 간격');
  await editor.evaluate((element: HTMLElement) => {
    (element as HTMLElement & { editor: Editor }).editor.commands.updateAttributes('paragraph', { lineSpacingType: 'FIXED', lineSpacing: 12.25 });
  });
  await expect(page.getByLabel('줄 간격', { exact: true })).toHaveValue('12.25');
  await expect(page.locator('.number-combo').filter({ has: page.getByLabel('줄 간격', { exact: true }) }).locator('.number-unit-label')).toHaveText('pt');
  await page.getByRole('button', { name: '줄 간격 늘리기', exact: true }).click();
  await expect(page.getByLabel('줄 간격', { exact: true })).toHaveValue('12.26');
  await expect(editor.locator('p')).toHaveAttribute('data-line-spacing-type', 'FIXED');
  await page.getByRole('button', { name: '되돌리기', exact: true }).click();
  await expect(page.getByLabel('줄 간격', { exact: true })).toHaveValue('12.25');
});

test('LS-T02 toolbar accepts legal zero percent and undo restores the prior value', async ({ page }) => {
  await page.goto('/');
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  await editor.fill('비례 줄 간격');
  await page.getByLabel('줄 간격', { exact: true }).fill('0');
  await page.getByLabel('줄 간격', { exact: true }).press('Enter');
  await expect(editor.locator('p')).toHaveAttribute('data-line-spacing', '0');
  await page.getByRole('button', { name: '되돌리기', exact: true }).click();
  await expect(page.getByLabel('줄 간격', { exact: true })).toHaveValue('160');
});
