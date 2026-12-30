import { expect, test } from '@playwright/test';

test('AC-40/42 toolbar type and cursors match native controls without changing document defaults', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: '붙이기', exact: true })).toHaveCSS('font-size', '12px');
  await expect(page.getByLabel('글꼴', { exact: true })).toHaveCSS('font-size', '12px');
  await expect(page.getByLabel('글자 크기', { exact: true })).toHaveCSS('font-size', '13px');
  await expect(page.locator('.window-title')).toHaveCSS('font-size', '14px');
  await expect(page.locator('.window-title')).toHaveCSS('font-weight', '700');
  await expect(page.locator('.statusbar')).toHaveCSS('font-size', '12px');
  for (const name of ['새 문서', '저장', '저장 메뉴']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCSS('cursor', 'default');
  }
  await expect(page.getByLabel('글자 크기', { exact: true })).toHaveCSS('cursor', 'text');
  await expect(page.getByLabel('글꼴', { exact: true })).toHaveValue('함초롬바탕');
  await expect(page.getByLabel('글자 크기', { exact: true })).toHaveValue('10.0');
  await expect(page.getByLabel('줄 간격', { exact: true })).toHaveValue('160');
});

test('AC-39 half-width viewport keeps the document and both toolbar rows accessible', async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 600 });
  await page.goto('/');
  const shell = page.locator('.app-shell');
  expect(await shell.evaluate(node => node.getBoundingClientRect().width)).toBe(700);
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  await expect(editor).toBeVisible();
  await page.getByRole('button', { name: '저장 메뉴', exact: true }).click();
  await expect(page.getByRole('menu', { name: '저장 메뉴', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByLabel('글자 크기', { exact: true }).scrollIntoViewIfNeeded();
  await expect(page.getByLabel('글자 크기', { exact: true })).toBeInViewport();
  await page.getByRole('button', { name: '글자 크기 목록', exact: true }).click();
  await expect(page.getByRole('option', { name: '18.0 pt', exact: true })).toBeInViewport();
  await page.getByRole('option', { name: '18.0 pt', exact: true }).click();
  await expect(page.getByLabel('글자 크기', { exact: true })).toHaveValue('18.0');
  expect(await shell.evaluate(node => node.clientWidth)).toBe(700);
});

test('AC-45 installed-font discovery never blocks typing and keeps fallback choices after failure', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any;
    w.hancraft = { platform: 'darwin', onCommand: () => () => {}, listFonts: () => new Promise((_, reject) => { w.__failFonts = reject; }) };
  });
  await page.goto('/');
  const font = page.getByLabel('글꼴', { exact: true });
  await expect(font).toHaveAttribute('aria-busy', 'true');
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  await editor.fill('글꼴 목록을 기다리는 중에도 입력');
  await page.evaluate(() => (window as any).__failFonts(new Error('font discovery failed')));
  await expect(font).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('alert')).toContainText('설치된 글꼴 목록을 읽지 못했습니다.');
  await expect(font).toHaveValue('함초롬바탕');
  await expect(font.locator('option', { hasText: '함초롬돋움' })).toHaveCount(1);
  await expect(editor).toHaveText('글꼴 목록을 기다리는 중에도 입력');
});

test('AC-44 save arrow opens an anchored save-only menu and dismisses by Escape/outside', async ({ page }) => {
  await page.goto('/');
  const trigger = page.getByRole('button', { name: '저장 메뉴', exact: true });
  await trigger.click();
  const menu = page.getByRole('menu', { name: '저장 메뉴', exact: true });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: '다른 이름으로 저장하기...', exact: true })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: '새 문서', exact: true })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: '불러오기', exact: true })).toHaveCount(0);
  const buttonBounds = (await trigger.boundingBox())!, menuBounds = (await menu.boundingBox())!;
  expect(menuBounds.y).toBeGreaterThanOrEqual(buttonBounds.y + buttonBounds.height - 1);
  expect(menuBounds.x).toBeLessThanOrEqual(buttonBounds.x + buttonBounds.width);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await trigger.click();
  await page.getByRole('textbox', { name: '문서 편집 영역' }).click();
  await expect(menu).toBeHidden();
});

test('AC-43 print toolbar uses the interactive print bridge while PDF remains separate', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any;
    w.__printCalls = 0; w.__pdfCalls = 0;
    w.hancraft = { platform: 'darwin', onCommand: (callback: any) => { w.__command = callback; return () => {}; },
      printDocument: async () => { w.__printCalls++; return { canceled: true }; },
      exportPdf: async () => { w.__pdfCalls++; return null; } };
  });
  await page.goto('/');
  await page.getByRole('button', { name: '인쇄', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__printCalls)).toBe(1);
  expect(await page.evaluate(() => (window as any).__pdfCalls)).toBe(0);
  await page.evaluate(() => (window as any).__command('file.print'));
  await expect.poll(() => page.evaluate(() => (window as any).__printCalls)).toBe(2);
  await page.getByRole('button', { name: '저장 메뉴', exact: true }).click();
  await page.getByRole('menuitem', { name: 'PDF로 저장하기...', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__pdfCalls)).toBe(1);
  expect(await page.evaluate(() => (window as any).__printCalls)).toBe(2);
});

test('AC-45 installed families appear in the toolbar and dialog and apply with undo', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any;
    w.hancraft = { platform: 'darwin', onCommand: () => () => {},
      saveFile: async (bytes: number[]) => { w.__savedFontBytes = bytes; return { path: '/test/installed.hwpx', name: 'installed.hwpx' }; },
      listFonts: async () => [...Array.from({ length: 120 }, (_, i) => `Installed Family ${i}`), '설치된 한글 글꼴'] };
  });
  await page.goto('/');
  const font = page.getByLabel('글꼴', { exact: true });
  await expect(font.locator('option', { hasText: '설치된 한글 글꼴' })).toHaveCount(1);
  expect(await font.locator('option').count()).toBeGreaterThan(120);
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  await editor.fill('설치된 글꼴 적용');
  await editor.press('ControlOrMeta+a');
  await font.selectOption('설치된 한글 글꼴');
  await expect(font).toHaveValue('설치된 한글 글꼴');
  await page.getByRole('button', { name: '되돌리기', exact: true }).click();
  await expect(font).toHaveValue('함초롬바탕');
  await page.evaluate(() => { (document.querySelector('[aria-label="문서 편집 영역"]') as any).editor.commands.focus(); });
  await page.getByRole('button', { name: '다시 실행', exact: true }).click();
  await expect(font).toHaveValue('설치된 한글 글꼴');
  await page.getByRole('button', { name: '저장', exact: true }).click();
  await expect(page.getByTestId('save-status')).toContainText('변경사항 없음');
  const bytes = await page.evaluate(() => (window as any).__savedFontBytes as number[]);
  await page.locator('input[type=file]').setInputFiles({ name: 'installed.hwpx', mimeType: 'application/hwp+zip', buffer: Buffer.from(bytes) });
  await expect(editor).toHaveText('설치된 글꼴 적용');
  await editor.click();
  await expect(font).toHaveValue('설치된 한글 글꼴');
  // The native shortcut is routed by Electron; the browser alias remains testable.
  await editor.press('Alt+l');
  const dialog = page.getByRole('dialog', { name: '글자 모양', exact: true });
  await expect(dialog.locator('datalist option[value="설치된 한글 글꼴"]')).toHaveCount(1);
});

for (const combo of ['number', 'style']) test(`AC-39 ${combo} popup dismisses when its toolbar scrolls or the viewport changes`, async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 600 });
  await page.goto('/');
  const trigger = combo === 'number' ? page.getByRole('button', { name: '글자 크기 목록', exact: true }) : page.getByRole('combobox', { name: '스타일', exact: true });
  const list = page.getByRole('listbox', { name: combo === 'number' ? '글자 크기 값' : '문단 스타일', exact: true });
  await trigger.click();
  await expect(list).toBeVisible();
  await page.locator('.format-toolbar').evaluate(node => { node.scrollLeft = node.scrollLeft ? 0 : 100; });
  await expect(list).toBeHidden();
  await trigger.click();
  await expect(list).toBeVisible();
  await page.setViewportSize({ width: 650, height: 600 });
  await expect(list).toBeHidden();
});

test('AC-44 save menu opens and navigates by keyboard while preserving the Korean document', async ({ page }) => {
  await page.goto('/');
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  await editor.fill('저장 메뉴를 키보드로 사용해도 유지할 한글');
  const trigger = page.getByRole('button', { name: '저장 메뉴', exact: true });
  await trigger.focus();
  await trigger.press('ArrowDown');
  const menu = page.getByRole('menu', { name: '저장 메뉴', exact: true });
  await expect(menu).toBeVisible();
  const saveAs = menu.getByRole('menuitem', { name: '다른 이름으로 저장하기...', exact: true });
  const pdf = menu.getByRole('menuitem', { name: 'PDF로 저장하기...', exact: true });
  await expect(saveAs).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(pdf).toBeFocused();
  await page.keyboard.press('Home');
  await expect(saveAs).toBeFocused();
  await page.keyboard.press('End');
  await expect(pdf).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.press('ArrowUp');
  await expect(pdf).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(menu).toBeHidden();
  await expect(page.getByRole('button', { name: '인쇄', exact: true })).toBeFocused();
  await expect(editor).toHaveText('저장 메뉴를 키보드로 사용해도 유지할 한글');
});

for (const kind of ['save', 'style', 'size']) test(`AC-44 ${kind} menu restores keyboard focus after resize`, async ({ page }) => {
  await page.goto('/');
  const trigger = kind === 'save' ? page.getByRole('button', { name: '저장 메뉴', exact: true }) : kind === 'style' ? page.getByRole('combobox', { name: '스타일', exact: true }) : page.getByRole('spinbutton', { name: '글자 크기', exact: true });
  await (kind === 'size' ? page.getByRole('button', { name: '글자 크기 목록', exact: true }) : trigger).click();
  const popup = kind === 'save' ? page.getByRole('menu', { name: '저장 메뉴', exact: true }) : page.getByRole('listbox', { name: kind === 'style' ? '문단 스타일' : '글자 크기 값', exact: true });
  await expect(popup).toBeVisible();
  if (kind === 'size') await popup.getByRole('option').first().focus();
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect(popup).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('AC-44 keyboard save-as cancellation returns focus and Shift+Tab reaches Save', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any;
    w.hancraft = { platform: 'darwin', onCommand: () => () => {}, saveFile: async (_bytes: number[], _name: string, options: any) => { w.__saveMode = options.mode; return null; } };
  });
  await page.goto('/');
  const editor = page.getByRole('textbox', { name: '문서 편집 영역' });
  await editor.fill('저장 취소 뒤 보존할 한글');
  const trigger = page.getByRole('button', { name: '저장 메뉴', exact: true });
  await trigger.focus(); await trigger.press('ArrowDown'); await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => (window as any).__saveMode)).toBe('saveAs');
  await expect(trigger).toBeFocused();
  await trigger.press('ArrowDown'); await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: '저장', exact: true })).toBeFocused();
  await expect(editor).toHaveText('저장 취소 뒤 보존할 한글');
  await expect(page.getByTestId('save-status')).toContainText('변경사항 있음');
});
