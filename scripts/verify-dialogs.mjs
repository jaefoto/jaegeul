// 포장한 앱에서 편집 용지(F7), 글자 모양, 문단 모양, 찾아 바꾸기를 실제로 적용하고 저장 파일로 확인한다.
// 사용: HANCRAFT_TEST_EXECUTABLE="<포장한 앱>/Contents/MacOS/재글" node scripts/verify-dialogs.mjs
// 단축키는 등록된 메뉴 항목으로 부르며 실제 키보드 전달은 확인하지 않는다.
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect as baseExpect } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';

// Rosetta나 바쁜 Mac에서는 저장이 기본 5초를 넘는다. 빠르기가 아니라 결과를 확인한다.
const expect = baseExpect.configure({ timeout: 30000 });

const executablePath = process.env.HANCRAFT_TEST_EXECUTABLE;
assert.ok(executablePath, 'HANCRAFT_TEST_EXECUTABLE에 포장한 앱의 실행 파일을 지정하세요.');
const out = path.resolve(process.env.HANCRAFT_TEST_OUTPUT || 'artifacts/dialogs'); await mkdir(out, { recursive: true });
const profile = await mkdtemp('/private/tmp/jaegeul-dialogs-verify-');
const doc = path.join(out, '대화상자 검증.hwpx'), other = path.join(out, '다른 문서.hwpx');
await cp('samples/02-mixed-format.hwpx', other);

const attrs = tag => Object.fromEntries([...tag.matchAll(/([\w:]+)="([^"]*)"/g)].map(m => [m[1], m[2]]));
// 저장 파일에서 사용자가 보는 값만 뽑는다: 용지와 여백, 문단마다 글·정렬·줄 간격·왼쪽 여백·글자 크기와 굵기.
async function state(file = doc) {
  const zip = unzipSync(await readFile(file)), header = strFromU8(zip['Contents/header.xml']), sections = Object.keys(zip).filter(n => /^Contents\/section\d+\.xml$/.test(n)).sort().map(n => strFromU8(zip[n]));
  const table = (name, pick) => Object.fromEntries([...header.matchAll(new RegExp(`<hh:${name} [^>]*?(?:/>|>[\\s\\S]*?</hh:${name}>)`, 'g'))].map(m => [attrs(m[0].slice(0, m[0].indexOf('>'))).id, pick(m[0])]));
  const chars = table('charPr', x => ({ height: Number(attrs(x.slice(0, x.indexOf('>'))).height), bold: /<hh:bold\b/.test(x) }));
  const paras = table('paraPr', x => ({ align: /<hh:align [^>]*horizontal="(\w+)"/.exec(x)?.[1], line: Number(/<hh:lineSpacing [^>]*value="(-?\d+)"/.exec(x)?.[1]), left: Number(/<hc:left [^>]*value="(-?\d+)"/.exec(x)?.[1] ?? 0) }));
  const pages = sections.map(section => { const page = attrs(/<hp:pagePr [^>]*>/.exec(section)[0]), margin = attrs(/<hp:margin [^>]*header=[^>]*>/.exec(section)[0]);
    return { width: Number(page.width), height: Number(page.height), landscape: page.landscape, left: Number(margin.left), right: Number(margin.right), top: Number(margin.top) }; });
  // 표 안 문단까지 문서에 적힌 순서대로 훑는다. 글자마다 가장 가까운 문단과 글자 모양을 따른다.
  const paragraphs = [];
  for (const section of sections) { const stack = []; let run;
    for (const m of section.matchAll(/<hp:p [^>]*>|<\/hp:p>|<hp:run [^>]*>|<hp:t>([^<]*(?:<(?!\/hp:t>)[^<]*)*)<\/hp:t>/g)) {
      if (m[0].startsWith('<hp:p ')) { stack.push({ ...paras[attrs(m[0]).paraPrIDRef], runs: [] }); paragraphs.push(stack.at(-1)); }
      else if (m[0] === '</hp:p>') stack.pop();
      else if (m[0].startsWith('<hp:run')) { run = chars[attrs(m[0]).charPrIDRef]; stack.at(-1).run = run; }
      else { const { run: shape, runs } = stack.at(-1); const value = m[1].replace(/<[^>]+>/g, ''); const last = runs.at(-1); if (last && last.height === shape.height && last.bold === shape.bold) last.text += value; else if (value) runs.push({ text: value, ...shape }); }
    } }
  return { pages, paragraphs: paragraphs.map(({ run, ...rest }) => rest) };
}
const text = s => s.paragraphs.map(p => p.runs.map(r => r.text).join('')).join('\n');

const checks = []; let passed = false, page, frame;
const env = { ...process.env, HANCRAFT_DEV_URL: '' }; delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], env, timeout: 120000 });
const menu = id => app.evaluate(({ Menu }, id) => Menu.getApplicationMenu().getMenuItemById(id).click(), id);
const status = value => expect(page.getByTestId('save-status')).toContainText(value);
async function open(file) {
  await app.evaluate(({ app }, file) => { app.emit('open-file', { preventDefault() {} }, file); }, file);
  await expect.poll(async () => (await page.title()).normalize('NFC'), { timeout: 120000 }).toBe(path.basename(file).normalize('NFC'));
  await expect(page.locator('.rhwp-area iframe')).toBeVisible({ timeout: 120000 });
  frame = await (await page.locator('.rhwp-area iframe').elementHandle()).contentFrame();
  await frame.locator('.document-page-canvas').first().waitFor(); await status('변경사항 없음');
}
// 실패한 항목의 고친 내용은 버리고 다음 항목으로 간다.
async function discard() { await page.keyboard.press('Escape'); if (await page.getByTestId('save-status').innerText().then(t => t.includes('있음'))) { await cp(other, doc); await menu('file.save').catch(() => {}); await page.waitForTimeout(1500); } }
async function save() { await status('변경사항 있음'); await menu('file.save'); await status('변경사항 없음'); return state(); }
const box = (dialog, label) => dialog.locator('div:visible').filter({ hasText: label }).last();
// 취소는 그대로, 적용은 저장되고, 되돌리기 한 번에 원래대로, 다시 실행과 다시 열기 뒤에도 같은 값이어야 한다.
async function check(name, { source = 'samples/04-multiple-paragraphs.hwpx', cancel, apply, expected, steps = 1 }) {
  try {
    await open(other); await cp(source, doc); await open(doc); const original = await state();
    if (cancel) { await cancel(); await status('변경사항 없음'); }
    await apply(); const changed = await save(); expected(changed, original);
    for (let i = 0; i < steps; i++) { await menu('edit.undo'); await page.waitForTimeout(150); } const undone = await save(); assert.deepEqual(undone, original, '되돌리기 한 번에 원래대로 돌아오지 않음');
    for (let i = 0; i < steps; i++) { await menu('edit.redo'); await page.waitForTimeout(150); } assert.deepEqual(await save(), changed, '다시 실행한 값이 다름');
    await open(other); await open(doc); assert.deepEqual(await state(), changed);
    checks.push({ name, passed: true }); console.log('PASS', name);
  } catch (error) {
    checks.push({ name, passed: false, error: String(error.message).slice(0, 1500) }); console.log('FAIL', name, '\n', String(error.message).slice(0, 1500));
    await page.screenshot({ path: path.join(out, `failure-${checks.length}.png`) }).catch(() => {});
    await discard();
  }
}
try {
  await app.evaluate(({ app, BrowserWindow }) => { app.dock?.hide(); for (const w of BrowserWindow.getAllWindows()) { w.setFocusable(false); w.webContents.focus = () => {}; w.setOpacity(0); w.setIgnoreMouseEvents(true); w.webContents.setBackgroundThrottling(false); } });
  page = await app.firstWindow(); page.setDefaultTimeout(8000); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await expect.poll(() => page.evaluate(async () => (await window.hancraft.licenseStatus?.())?.status ?? 'active'), { timeout: 120000 }).toBe('active');
  const dialog = title => frame.locator('.dialog-wrap, .find-dialog').filter({ hasText: title });
  const confirm = d => d.locator('.dialog-btn-primary').click();
  const dismiss = d => d.getByRole('button', { name: '취소', exact: true }).click();

  const pageSetup = async (left, done, scope) => { await menu('page.setup'); const d = dialog('편집 용지'); await expect(d).toBeVisible();
    await box(d, '왼쪽').locator('input').nth(2).fill(left); if (scope) await d.locator('select').last().selectOption({ label: scope }); await done(d); await expect(d).toBeHidden(); };
  const margins = (s, o, changed, mm = 30) => { assert.deepEqual(s.pages.map((p, i) => Math.abs(p.left - mm * 7200 / 25.4) < 3 ? '바뀜' : p.left === o.pages[i].left ? '그대로' : p.left), changed.map(c => c ? '바뀜' : '그대로')); assert.deepEqual(s.pages.map(p => p.top), o.pages.map(p => p.top)); assert.deepEqual(s.paragraphs, o.paragraphs); };
  await check('F7 편집 용지: 왼쪽 여백', { cancel: () => pageSetup('45', dismiss), apply: () => pageSetup('30', confirm),
    expected: (s, o) => { margins(s, o, [true]); } });
  await check('F7 편집 용지: 여러 구역 중 현재 구역만', { source: 'samples/09-mixed-page-sizes.hwpx', apply: () => pageSetup('33', confirm, '현재 구역'), expected: (s, o) => margins(s, o, [true, false, false], 33) });
  await check('F7 편집 용지: 문서 전체', { source: 'samples/09-mixed-page-sizes.hwpx', apply: () => pageSetup('33', confirm, '문서 전체'), expected: (s, o) => margins(s, o, [true, true, true], 33) });

  // 모두 선택은 다른 경로로 늦게 끝난다. 선택이 없으면 글자 모양 명령이 조용히 끝나므로 선택된 뒤에 다음 명령을 보낸다.
  const selectAll = async () => { await menu('edit.selectAll'); await expect(page.getByRole('button', { name: '복사하기', exact: true })).toBeEnabled(); };
  const charShape = async (size, done) => { await selectAll(); await menu('format.font'); const d = dialog('글자 모양'); await expect(d).toBeVisible();
    await box(d, '기준 크기').locator('input').first().fill(size); await d.getByTitle('굵게', { exact: true }).click(); await done(d); await expect(d).toBeHidden(); };
  await check('글자 모양: 크기 18pt와 굵게', { cancel: () => charShape('30', dismiss), apply: () => charShape('18', confirm),
    expected: (s, o) => { const runs = s.paragraphs.flatMap(p => p.runs); assert.ok(runs.length && runs.every(r => r.height === 1800 && r.bold), JSON.stringify(runs)); assert.equal(text(s), text(o)); assert.deepEqual(s.pages, o.pages); } });

  const paraShape = async (line, left, done) => { await selectAll(); await menu('format.paragraph'); const d = dialog('문단 모양'); await expect(d).toBeVisible();
    await box(d, '줄 간격(S)').locator('input').first().fill(line); await box(d, '왼쪽(E)').locator('input').first().fill(left); await d.getByTitle('가운데 정렬', { exact: true }).click(); await done(d); await expect(d).toBeHidden(); };
  await check('문단 모양: 줄 간격 200%, 왼쪽 12pt, 가운데', { cancel: () => paraShape('300', '40', dismiss), apply: () => paraShape('200', '12', confirm),
    expected: (s, o) => { assert.ok(s.paragraphs.every(p => p.line === 200 && p.align === 'CENTER' && p.left > 0), JSON.stringify(s.paragraphs.map(({ runs, ...p }) => p))); assert.equal(text(s), text(o)); } });

  const replace = async (find, to, ...buttons) => { await menu('edit.replace'); const d = dialog('찾아 바꾸기'); await expect(d).toBeVisible();
    await d.locator('.find-dialog-input').nth(0).fill(find); await d.locator('.find-dialog-input').nth(1).fill(to);
    for (const button of buttons) await d.getByRole('button', { name: button, exact: true }).click(); await page.waitForTimeout(300); await d.locator('.dialog-close').click(); await expect(d).toBeHidden(); };
  const word = '문단';
  await check('찾아 바꾸기: 모두 바꾸기', { cancel: () => replace(word, '바뀜'), apply: () => replace(word, '단락', '모두 바꾸기'),
    expected: (s, o) => { assert.equal(text(s), text(o).replaceAll(word, '단락')); assert.deepEqual(s.pages, o.pages); } });
  await check('찾아 바꾸기: 하나만 바꾸기', { apply: () => replace(word, '단락', '바꾸기', '바꾸기'), expected: (s, o) => assert.equal(text(s), text(o).replace(word, '단락')) });
  // 찾기 창은 띄운 채 본문을 고칠 수 있다. 찾은 뒤 글자가 밀려도 다른 글자를 바꾸면 안 된다.
  await check('찾아 바꾸기: 찾은 뒤 본문을 고치고 바꾸기', { steps: 2, apply: async () => { const secondLine = async () => { await frame.locator('#scroll-container').click({ position: { x: 350, y: 150 } }); await page.keyboard.press('Home'); }; await secondLine(); await menu('edit.replace'); const d = dialog('찾아 바꾸기'); await d.locator('.find-dialog-input').nth(0).fill(word); await d.locator('.find-dialog-input').nth(1).fill('단락');
    await d.getByRole('button', { name: '바꾸기', exact: true }).click(); await secondLine(); await page.keyboard.insertText('밀림'); await page.waitForTimeout(300); for (let i = 0; i < 2; i++) await d.getByRole('button', { name: '바꾸기', exact: true }).click(); await d.locator('.dialog-close').click(); },
    expected: (s, o) => assert.equal(text(s), text(o).replace('왼쪽 문단', '밀림왼쪽 단락')) });
  await check('찾아 바꾸기: 찾은 뒤 찾을 내용을 고치고 바꾸기', { apply: async () => { await menu('edit.replace'); const d = dialog('찾아 바꾸기'); await d.locator('.find-dialog-input').nth(0).fill('왼쪽'); await d.locator('.find-dialog-input').nth(1).fill('동쪽');
    await d.getByRole('button', { name: '바꾸기', exact: true }).click(); await d.locator('.find-dialog-input').nth(0).fill('오른쪽'); for (let i = 0; i < 2; i++) await d.getByRole('button', { name: '바꾸기', exact: true }).click(); await d.locator('.dialog-close').click(); },
    expected: (s, o) => assert.equal(text(s), text(o).replace('오른쪽', '동쪽')) });
  await check('찾아 바꾸기: 표 안의 글', { source: 'samples/03-table.hwpx', apply: () => replace('사과', '풋사과', '모두 바꾸기'), expected: (s, o) => assert.equal(text(s), text(o).replaceAll('사과', '풋사과')) });
  await check('찾아 바꾸기: 특수 문자와 대소문자', { source: 'samples/02-mixed-format.hwpx', apply: () => replace('<xml>', '$& (A&B)', '모두 바꾸기'), expected: (s, o) => assert.equal(text(s), text(o).replace('&lt;XML&gt;', () => '$&amp; (A&amp;B)')) });
  await check('글자 모양: 표 안의 글', { source: 'samples/03-table.hwpx', apply: () => charShape('18', confirm), expected: (s, o) => { assert.equal(text(s), text(o)); assert.notDeepEqual(s.paragraphs, o.paragraphs); } });
  assert.deepEqual(errors, []); passed = checks.every(c => c.passed);
} finally {
  await writeFile(path.join(out, 'verification.json'), JSON.stringify({ passed, checks }, null, 2));
  const child = app.process();
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await Promise.race([app.close().catch(() => {}), new Promise(done => setTimeout(done, 3000))]); if (child.exitCode === null) child.kill('SIGKILL');
  await rm(profile, { recursive: true, force: true });
}
if (!passed) process.exitCode = 1;
