import { expect, test } from '@playwright/test';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const canvas = (page: import('@playwright/test').Page) => page.getByRole('textbox', { name: '문서 편집 영역' });
test.beforeEach(async ({ page }) => { await page.goto('/'); });

test('AC-17 Korean menus, ribbon, editable paper and status are accessible', async ({ page }) => {
  await expect(page.locator('.titlebar .brand')).toBeVisible();
  await expect(canvas(page)).toHaveText('');
  await expect(page.getByRole('complementary', { name: '문서 탐색' })).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: '문서 정보' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: '기본 도구 상자' })).toBeVisible();
  await expect(page.getByRole('region', { name: '서식 도구 상자' })).toBeVisible();
  for (const label of ['파일', '편집', '보기', '입력', '서식', '쪽', '도구', '도움말']) await expect(page.getByRole('navigation', { name: '주 메뉴' }).getByRole('button', { name: label, exact: true })).toBeVisible();
  await expect(canvas(page)).toBeVisible();
  await expect(page.getByLabel('글꼴', { exact: true })).toBeVisible();
  await expect(page.getByLabel('글자 크기', { exact: true })).toBeVisible();
  await mkdir(path.join(root, 'artifacts'), { recursive: true });
  await page.screenshot({ path: path.join(root, 'artifacts', 'editor-overview.png'), fullPage: true });
});

test('AC-01/03/07 Korean input, newline, undo and redo all use the real editor', async ({ page }) => {
  await page.getByRole('button', { name: '새 문서', exact: true }).first().click();
  await canvas(page).fill('한글 문서 편집');
  await canvas(page).press('End');
  await canvas(page).press('Enter');
  await page.keyboard.insertText('두 번째 문단입니다.');
  await expect(canvas(page)).toContainText('두 번째 문단입니다.');
  await page.getByRole('button', { name: '되돌리기', exact: true }).first().click();
  await expect(canvas(page)).not.toContainText('두 번째 문단입니다.');
  await page.getByRole('button', { name: '다시 실행', exact: true }).first().click();
  await expect(canvas(page)).toContainText('두 번째 문단입니다.');
});

test('AC-03 real Chromium IME composition commits complete Hangul syllables', async ({ page }) => {
  await page.getByRole('button', { name: '새 문서', exact: true }).first().click();
  await canvas(page).click();
  const session = await page.context().newCDPSession(page);
  for (const text of ['ㅎ', '하', '한']) await session.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await session.send('Input.insertText', { text: '한' });
  await page.keyboard.insertText('글 입력이 됩니다.');
  await expect(canvas(page)).toHaveText('한글 입력이 됩니다.');
  await session.detach();
});

test('AC-02/08/10 a real sample opens and unedited download is byte identical', async ({ page }) => {
  await page.locator('input[type=file]').setInputFiles(path.join(root, 'samples/03-table.hwpx'));
  await expect(canvas(page).locator('table')).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '저장', exact: true }).first().click();
  const download = await downloadPromise;
  const savedPath = await download.path();
  expect(await readFile(savedPath!)).toEqual(await readFile(path.join(root, 'samples/03-table.hwpx')));
});

test('AC-04/05/06/09 format, save and reopen through UI retain styling', async ({ page }) => {
  await page.getByRole('button', { name: '새 문서', exact: true }).first().click();
  await canvas(page).fill('한국어 서식 테스트');
  await canvas(page).press('ControlOrMeta+a');
  await page.getByRole('button', { name: '굵게', exact: true }).first().click();
  await page.getByRole('button', { name: '기울임', exact: true }).first().click();
  await page.getByRole('button', { name: '밑줄', exact: true }).first().click();
  await page.getByLabel('글자 크기', { exact: true }).fill('16');
  await page.getByLabel('글자 크기', { exact: true }).press('Enter');
  await page.getByRole('button', { name: '가운데 정렬', exact: true }).first().click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '저장', exact: true }).first().click();
  const downloaded = await downloadPromise;
  await page.locator('input[type=file]').setInputFiles((await downloaded.path())!);
  await expect(canvas(page).locator('strong em u, strong u em, em strong u, u em strong, em u strong, u strong em')).toContainText('한국어 서식 테스트');
  await expect(canvas(page).locator('p').first()).toHaveCSS('text-align', 'center');
  await expect(canvas(page).locator('[style*="16pt"]').first()).toBeVisible();
});

test('AC-08/07 table insertion and cell editing participate in undo', async ({ page }) => {
  await page.getByRole('button', { name: '새 문서', exact: true }).first().click();
  await page.getByRole('button', { name: '표 만들기', exact: true }).first().click();
  await expect(canvas(page).locator('table')).toBeVisible();
  await page.keyboard.insertText('표 안의 한글');
  await expect(canvas(page).locator('table')).toContainText('표 안의 한글');
  await page.getByRole('button', { name: '되돌리기', exact: true }).first().click();
  await expect(canvas(page).locator('table')).not.toContainText('표 안의 한글');
});

test('AC-13/14/15 zoom, find and statistics do not edit the document', async ({ page }) => {
  await page.getByRole('button', { name: '새 문서', exact: true }).first().click();
  await canvas(page).fill('한글 문서 한글');
  await page.getByRole('button', { name: '확대', exact: true }).click();
  await expect(page.getByTestId('zoom-value')).toHaveText('115%');
  await page.getByRole('button', { name: '찾기', exact: true }).first().click();
  await page.getByPlaceholder('문서에서 찾기').fill('한글');
  await expect(page.getByTestId('find-count')).toContainText('2');
  await expect(canvas(page)).toHaveText('한글 문서 한글');
  await expect(page.getByTestId('character-count')).toContainText('8');
});

test('AC-16 official Alt shortcuts route to the same visible commands', async ({ page }) => {
  await page.keyboard.press('Alt+n');
  await expect(canvas(page)).toHaveText('');
  await canvas(page).fill('단축키');
  await canvas(page).press('Control+a');
  await page.keyboard.press('Control+b');
  await expect(canvas(page).locator('strong')).toContainText('단축키');
  await page.keyboard.press('Control+Shift+c');
  await expect(canvas(page).locator('p').first()).toHaveCSS('text-align', 'center');
});

test('unsaved new document is protected and discard is explicit', async ({ page }) => {
  await page.getByRole('button', { name: '새 문서', exact: true }).first().click();
  await canvas(page).fill('아직 저장하지 않은 중요한 내용');
  await page.getByRole('button', { name: '새 문서', exact: true }).first().click();
  await expect(page.getByRole('dialog', { name: '저장하지 않은 변경사항' })).toBeVisible();
  await page.getByRole('button', { name: '계속 편집', exact: true }).click();
  await expect(canvas(page)).toContainText('중요한 내용');
});


test('Mac Cmd+L/T and forward/backward find follow the installed application', async ({ page }) => {
  await canvas(page).fill('한글 첫째 한글 둘째 한글');
  await canvas(page).press('Meta+l');
  await expect(page.getByRole('dialog', { name: '글자 모양', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '취소', exact: true }).click();
  await canvas(page).click();
  await page.keyboard.press('Meta+t');
  await expect(page.getByRole('dialog', { name: '문단 모양', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '취소', exact: true }).click();
  await canvas(page).click();
  await page.keyboard.press('Meta+f');
  await page.getByPlaceholder('문서에서 찾기').fill('한글');
  await page.keyboard.press('Meta+g');
  await expect(page.getByTestId('find-count')).toHaveText('2 / 3');
  await page.keyboard.press('Meta+Shift+g');
  await expect(page.getByTestId('find-count')).toHaveText('1 / 3');
});
