import { test, expect } from '@playwright/test';

test('AC-37 new documents use Hamchorom Batang 10pt 160%, with both fonts, undo and saved defaults', async ({ page }) => {
  const loadedFonts = new Set<string>();
  page.on('response', response => {
    if (response.ok() && response.url().includes('/fonts/hamchorom/')) loadedFonts.add(new URL(response.url()).pathname.split('/').pop()!);
  });
  await page.goto('/');
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  const font = page.getByLabel('글꼴', { exact: true });
  await expect(font).toHaveValue('함초롬바탕');
  await expect(page.getByLabel('글자 크기', { exact: true })).toHaveValue('10.0');
  await expect(page.getByLabel('줄 간격', { exact: true })).toHaveValue('160');
  for (const name of ['함초롬바탕', '함초롬돋움']) await expect(font.locator('option', { hasText: name })).toHaveCount(1);
  await editor.fill('함초롬바탕의 한글 기본 문서');
  await expect(editor.locator('p')).toHaveAttribute('data-line-spacing', '160');
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => [...loadedFonts]).toContain('HCRBatang.ttf');
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    await expect(page.locator('.document-content .hancraft-baseline').first()).toBeVisible();
    await expect.poll(async () => {
      const { root } = await session.send('DOM.getDocument');
      const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.document-content .hancraft-baseline' });
      if (!nodeId) return [];
      try {
        const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId });
        return fonts.map(font => font.postScriptName);
      } catch (error) {
        if (String(error).includes('Could not find node with given id')) return [];
        throw error;
      }
    }).toContain('HCRBatang');
  } finally { await session.detach(); }
  await editor.press('ControlOrMeta+a');
  await font.selectOption('함초롬돋움');
  await expect(font).toHaveValue('함초롬돋움');
  await expect.poll(() => [...loadedFonts]).toContain('HCRDotum.ttf');
  await page.getByRole('button', { name: '되돌리기', exact: true }).click();
  await expect(font).toHaveValue('함초롬바탕');
  await page.getByRole('button', { name: '다시 실행', exact: true }).click();
  await expect(font).toHaveValue('함초롬돋움');
  await page.getByRole('button', { name: '되돌리기', exact: true }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '저장', exact: true }).click();
  const downloaded = await downloading;
  await page.locator('input[type=file]').setInputFiles((await downloaded.path())!);
  await expect(editor).toHaveText('함초롬바탕의 한글 기본 문서');
  await editor.click();
  await expect(font).toHaveValue('함초롬바탕');
  await expect(page.getByLabel('글자 크기', { exact: true })).toHaveValue('10.0');
  await expect(page.getByLabel('줄 간격', { exact: true })).toHaveValue('160');
  await editor.press('Meta+l');
  const dialog = page.getByRole('dialog', { name: '글자 모양', exact: true });
  await expect(dialog.getByLabel('글꼴', { exact: true })).toHaveValue('함초롬바탕');
  for (const name of ['함초롬바탕', '함초롬돋움']) await expect(dialog.locator(`datalist option[value="${name}"]`)).toHaveCount(1);
  await dialog.getByRole('button', { name: '취소', exact: true }).click();
});
