import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
const metadata = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

test('AC-53 app information shows our version and owner without changing the document', async ({ page }) => {
  await page.addInitScript(version => {
    (window as any).hancraft = {
      platform: 'darwin', onCommand: (callback: any) => { (window as any).__nativeCommand = callback; return () => {}; },
      productInfo: async () => ({ version, copyright: 'jaefoto' }),
    };
  }, metadata.version);
  await page.goto('/');
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  await editor.fill('정보 창을 열고 닫아도 보존할 한글');
  const before = await editor.evaluate((n: any) => JSON.stringify(n.editor.getJSON()));
  await page.evaluate(() => (window as any).__nativeCommand('help.about'));
  const about = page.getByRole('dialog', { name: '재글 정보', exact: true });
  await expect(about).toBeVisible();
  await expect(about).toContainText('재글');
  await expect(about).toContainText(metadata.version);
  await expect(about).toContainText('jaefoto');
  await expect(about).not.toContainText('단축키');
  await page.keyboard.press('Escape'); await expect(about).toBeHidden();
  expect(await editor.evaluate((n: any) => JSON.stringify(n.editor.getJSON()))).toBe(before);
  await page.getByTitle('재글 정보', { exact: true }).click();
  await expect(about).toBeVisible();
  await about.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(about).toBeHidden();
  await expect(page.getByTitle('재글 정보', { exact: true })).toBeFocused();
  await page.keyboard.press('F1');
  await expect(page.getByRole('dialog', { name: '재글 안내', exact: true })).toBeVisible();
});

