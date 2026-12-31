import { test, expect } from '@playwright/test';

test('native feedback command opens a popup, sends a draft, and preserves the document', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__feedbackRequests = [];
    (window as any).hancraft = {
      platform: 'darwin', onCommand: (callback: any) => { (window as any).__nativeCommand = callback; return () => {}; },
      sendFeedback: async (value: any) => {
        (window as any).__feedbackRequests.push(value);
        return { status: 'accepted', feedbackId: value.requestId };
      },
    };
  });
  await page.goto('/');
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  await editor.fill('피드백을 보내도 보존할 문서');
  const before = await editor.evaluate((node: any) => JSON.stringify(node.editor.getJSON()));
  await page.evaluate(() => (window as any).__nativeCommand('help.feedback'));
  const dialog = page.getByRole('dialog', { name: '피드백 보내기', exact: true });
  await expect(dialog).toBeVisible();
  const text = dialog.getByLabel('피드백 내용');
  await expect(text).toBeFocused();
  await expect(dialog.getByRole('button', { name: '보내기', exact: true })).toBeDisabled();
  await text.fill('표 너비를 조절할 때 더 편하게 바꿀 수 있으면 좋겠습니다.');
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: '보내기', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(text).toBeFocused();
  await dialog.screenshot({ path: 'artifacts/feedback-20261108/feedback-popup.png' });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.evaluate(() => (window as any).__nativeCommand('help.feedback'));
  await expect(text).toHaveValue('표 너비를 조절할 때 더 편하게 바꿀 수 있으면 좋겠습니다.');
  await dialog.getByRole('button', { name: '보내기', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('피드백을 보냈습니다.');
  await dialog.screenshot({ path: 'artifacts/feedback-20261108/feedback-success.png' });
  const requests = await page.evaluate(() => (window as any).__feedbackRequests);
  expect(requests).toHaveLength(1);
  expect(Object.keys(requests[0]).sort()).toEqual(['message', 'requestId']);
  await dialog.getByRole('button', { name: '닫기' }).click();
  expect(await editor.evaluate((node: any) => JSON.stringify(node.editor.getJSON()))).toBe(before);
});
