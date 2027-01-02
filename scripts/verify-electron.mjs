// 실제 앱의 창, 메뉴, 정보, 인쇄 연결, 글꼴, 저장 거부를 확인한다. 편집·저장·PDF·종료는 verify-rhwp.mjs가 확인한다.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { _electron, expect } from '@playwright/test';
import { listPackage, extractFile } from '@electron/asar';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const product = JSON.parse(await readFile(path.join(root, 'product.json'), 'utf8'));
const executablePath = process.env.HANCRAFT_TEST_EXECUTABLE;
const label = executablePath ? 'packaged' : 'production';
const output = path.resolve(root, process.env.HANCRAFT_TEST_OUTPUT || 'artifacts/electron');
await mkdir(output, { recursive: true });
const env = { ...process.env, HANCRAFT_DEV_URL: '' };
delete env.ELECTRON_RUN_AS_NODE;
const report = { label, started: new Date().toISOString(), checks: [], clipboard: 'User clipboard was not modified. Clipboard-writing operations are excluded.',
  nativeKeyboardBoundary: 'The app stays unfocused. CDP keys do not enter the macOS native menu loop; accelerator tests locate the actual registered native Menu item and invoke it. Physical OS keyboard delivery is not asserted.' };
const profile = await mkdtemp('/private/tmp/jaegeul-electron-verify-');
let application;
let page;
const storageNames = name => name === product.name;
async function check(name, action) {
  const start = Date.now();
  try {
    await action();
    report.checks.push({ name, passed: true, durationMs: Date.now() - start });
    console.log(`PASS ${name}`);
  } catch (error) {
    report.checks.push({ name, passed: false, error: String(error), durationMs: Date.now() - start });
    throw error;
  }
}
// Transparent test windows keep Chromium painting without covering the user's work.
const screenshot = options => page.screenshot(options);
async function menu(text) {
  if (text === 'PDF로 저장하기...') {
    const dismiss = page.getByRole('button', { name: '알림 닫기', exact: true });
    if (await dismiss.count()) await dismiss.click();
  }
  await application.evaluate(({ Menu, BrowserWindow }, label) => {
    const visit = (items) => {
      for (const item of items) {
        if (item.label === label && !item.submenu) return item;
        if (item.submenu) { const found = visit(item.submenu.items); if (found) return found; }
      }
    };
    const item = visit(Menu.getApplicationMenu().items);
    if (!item) throw new Error(`Native menu not found: ${label}`);
    item.click(item, BrowserWindow.getAllWindows()[0], {});
  }, text);
}
async function dialogs({ open, save, cancelOpen = false, cancelSave = false } = {}) {
  await application.evaluate(({ dialog }, value) => {
    globalThis.__hancraftSaveDialogCount = 0;
    dialog.showOpenDialog = async () => ({ canceled: value.cancelOpen, filePaths: value.open ? [value.open] : [] });
    dialog.showSaveDialog = async () => {
      globalThis.__hancraftSaveDialogCount++;
      return { canceled: value.cancelSave, filePath: value.save };
    };
    dialog.showMessageBoxSync = () => 1;
  }, { open, save, cancelOpen, cancelSave });
}

try {
  application = await _electron.launch({
    cwd: root, args: [...(executablePath ? [] : [root]), `--user-data-dir=${profile}`], executablePath, env, timeout: 30000,
  });
  page = await application.firstWindow();
  await application.evaluate(({ app, BrowserWindow }) => {
    app.dock?.hide();
    const win = BrowserWindow.getAllWindows()[0];
    win.webContents.setBackgroundThrottling(false);
    win.setFocusable(false);
    win.blur();
    win.setOpacity(0);
    win.setIgnoreMouseEvents(true); // 투명한 창이 사용자의 클릭을 받으면 커서가 옮겨져 시험이 틀어진다
  });
  await expect(page.locator('.rhwp-area iframe')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.rhwp-area iframe')).toBeVisible();
  const unchanged = () => expect(page.getByTestId('save-status')).toContainText('변경사항 없음');
  await dialogs();

  await check('AC-18 production file URL, secure preload, native app identity and button placement', async () => {
    assert.equal(page.url(), 'https://jaegeul.local/index.html');
    const native = await application.evaluate(({ app, BrowserWindow, Menu }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const prefs = win.webContents.getLastWebPreferences();
      return { name: app.getName(), appPath: app.getAppPath(), packaged: app.isPackaged, sandbox: prefs.sandbox,
        isolated: prefs.contextIsolation, node: prefs.nodeIntegration,
        menu: Menu.getApplicationMenu().items.map(item => item.label),
        shortcuts: ['edit.replace', 'format.font', 'format.paragraph', 'page.setup', 'edit.findNext', 'edit.findPrevious'].map(id => {
          const item = Menu.getApplicationMenu().getMenuItemById(id);
          return [id, item?.accelerator];
        }),
        traffic: process.platform === 'darwin' ? win.getWindowButtonPosition() : null };
    });
    assert.ok(storageNames(native.name), native.name);
    assert.equal(native.sandbox, true);
    assert.equal(native.isolated, true);
    assert.equal(native.node, false);
    assert.deepEqual(native.menu, [product.editor, '파일', '편집', '보기', '입력', '서식', '쪽', '보안', '도구', '표', '창', '도움말']);
    assert.deepEqual(native.shortcuts, [
      ['edit.replace', 'CmdOrCtrl+Shift+H'], ['format.font', 'CmdOrCtrl+L'],
      ['format.paragraph', 'CmdOrCtrl+T'], ['page.setup', 'F7'],
      ['edit.findNext', 'CmdOrCtrl+G'], ['edit.findPrevious', 'CmdOrCtrl+Shift+G'],
    ]);
    if (executablePath) {
      assert.equal(native.packaged, true);
      const entries = listPackage(native.appPath);
      assert.ok(entries.includes('/THIRD_PARTY_NOTICES.md'));
      assert.ok(entries.includes('/ASSET_NOTICES.md'));
      assert.ok(!entries.some(entry => entry.includes('mac-toolbar')));
      assert.ok(!entries.some(entry => /^\/(node_modules|tests|artifacts)\//.test(entry)));
      const notices = extractFile(native.appPath, 'THIRD_PARTY_NOTICES.md').toString();
      assert.match(notices, /React|react/);
      assert.match(notices, /Permission is hereby granted/);
      if (process.platform === 'darwin') {
        assert.deepEqual(await readFile(path.join(path.dirname(native.appPath), 'electron.icns')), await readFile(path.join(root, product.icons.mac)));
      }
    }
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
    assert.equal(await page.evaluate(() => typeof window.hancraft.openFile), 'function');
    await screenshot({ path: path.join(output, `${label}-overview.png`) });
  });

  await check('AC-53 native About shows our version and owner without editing the document', async () => {
    const metadata = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    await menu(`${product.editor} 정보`);
    const about = page.getByRole('dialog', { name: `${product.editor} 정보`, exact: true });
    await expect(about).toBeVisible();
    assert.ok((await about.innerText()).includes(metadata.version), 'About version must match this build');
    assert.ok((await about.innerText()).includes(product.copyright), 'About copyright must match the owner');
    await screenshot({ path: path.join(output, `${label}-about.png`), mask: [about.locator('.about-product-key')] });
    await about.getByRole('button', { name: '닫기', exact: true }).click();
    await unchanged();
    assert.equal(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused()), false);
  });

  await check('AC-39 native window accepts exact work-area halves and restores bounds without focus', async () => {
    const layout = await application.evaluate(({ BrowserWindow, screen }) => {
      const win = BrowserWindow.getAllWindows()[0], original = win.getBounds();
      const { x, y, width, height } = screen.getDisplayMatching(original).workArea;
      const left = Math.floor(width / 2), top = Math.floor(height / 2);
      return { original, minimum: win.getMinimumSize(), focused: win.isFocused(), halves: [
        { name: 'left', bounds: { x, y, width: left, height } },
        { name: 'right', bounds: { x: x + left, y, width: width - left, height } },
        { name: 'top', bounds: { x, y, width, height: top } },
        { name: 'bottom', bounds: { x, y: y + top, width, height: height - top } },
      ] };
    });
    assert.deepEqual(layout.minimum, [480, 320]);
    assert.equal(layout.focused, false);
    try {
      for (const half of layout.halves) {
        assert.ok(half.bounds.width >= layout.minimum[0] && half.bounds.height >= layout.minimum[1]);
        await application.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0].setBounds(bounds, false), half.bounds);
        await expect.poll(() => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())).toEqual(half.bounds);
        assert.equal(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused()), false);
        await screenshot({ path: path.join(output, `${label}-half-${half.name}.png`) });
      }
      await unchanged();
    } finally {
      await application.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0].setBounds(bounds, false), layout.original);
      await expect.poll(() => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())).toEqual(layout.original);
    }
    await writeFile(path.join(output, `${label}-half-window.json`), JSON.stringify({ ...layout, restored: true,
      boundary: 'Programmatic background bounds only; physical Fn+Control keys and macOS tiling shortcut delivery were not exercised.' }, null, 2));
  });

  await check('AC-41 macOS application menu and bundle use the product name', async () => {
    const native = await application.evaluate(({ app, Menu }) => ({ name: app.getName(), appPath: app.getAppPath(), menuName: Menu.getApplicationMenu().items[0].label }));
    assert.equal(native.menuName, product.editor);
    assert.ok(storageNames(native.name), native.name);
    if (executablePath && process.platform === 'darwin') {
      const plist = path.resolve(path.dirname(native.appPath), '..', 'Info.plist');
      for (const [key, expected] of [['CFBundleName', product.editor], ['CFBundleDisplayName', product.name], ['CFBundleExecutable', product.name]]) {
        const value = spawnSync('plutil', ['-extract', key, 'raw', '-o', '-', plist], { encoding: 'utf8' });
        assert.equal(value.status, 0, value.stderr);
        assert.equal(value.stdout.trim().normalize('NFC'), expected.normalize('NFC'));
      }
    }
  });

  await check('AC-43 Cmd+P is registered and the native print bridge reports cancellation, errors and success without a save dialog', async () => {
    await dialogs();
    await application.evaluate(({ BrowserWindow, Menu }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      globalThis.__hancraftOriginalPrint = contents.print;
      globalThis.__hancraftPrintCalls = [];
      globalThis.__hancraftPrintSuccess = false;
      globalThis.__hancraftPrintFailure = 'Print job canceled';
      contents.print = (options, callback) => {
        globalThis.__hancraftPrintCalls.push(options);
        callback(globalThis.__hancraftPrintSuccess, globalThis.__hancraftPrintFailure);
      };
      const print = Menu.getApplicationMenu().getMenuItemById('file.print');
      if (print?.accelerator !== 'CmdOrCtrl+P') throw new Error('Interactive print accelerator missing');
    });
    try {
      assert.deepEqual(await page.evaluate(() => window.hancraft.printDocument()), { canceled: true });
      const calls = await application.evaluate(() => globalThis.__hancraftPrintCalls);
      assert.deepEqual(calls, [{ silent: false, printBackground: true }]);
      assert.equal(await application.evaluate(() => globalThis.__hancraftSaveDialogCount), 0);
      await application.evaluate(() => { globalThis.__hancraftPrintFailure = 'Invalid printer settings'; });
      const failure = await page.evaluate(async () => { try { await window.hancraft.printDocument(); return ''; } catch (error) { return String(error); } });
      assert.match(failure, /Invalid printer settings/);
      await application.evaluate(() => { globalThis.__hancraftPrintSuccess = true; });
      assert.deepEqual(await page.evaluate(() => window.hancraft.printDocument()), { canceled: false });
    } finally {
      await application.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.print = globalThis.__hancraftOriginalPrint;
        delete globalThis.__hancraftOriginalPrint;
      });
    }
  });

  await check('AC-45 trusted installed-font IPC returns the native Mac font families', async () => {
    const families = await page.evaluate(() => window.hancraft.listFonts());
    assert.ok(Array.isArray(families) && families.length > 2);
    assert.equal(new Set(families).size, families.length);
    assert.ok(families.every(family => typeof family === 'string' && family.trim().length > 0));
    for (const family of ['함초롬바탕', '함초롬돋움']) assert.ok(families.includes(family));
    const options = page.getByLabel('글꼴', { exact: true }).locator('option');
    await expect.poll(() => options.count()).toBeGreaterThanOrEqual(families.length);
    const displayed = await options.allTextContents();
    assert.ok(families.every(family => displayed.includes(family)));
    await writeFile(path.join(output, `${label}-installed-fonts.json`), JSON.stringify({ families, count: families.length,
      boundary: 'Native font discovery through trusted IPC; it does not prove every face renders identically to the reference app.' }, null, 2));
  });

  await check('AC-17 Mac toolbar rows, independent suite brand and default closed panels at 1280x800', async () => {
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 800));
    await expect(page.locator('.titlebar')).toContainText(product.name);
    await expect(page.locator('.titlebar .brand')).toHaveAttribute('title', `${product.editor} 정보`);
    await expect(page.getByLabel('기본 도구 상자')).toBeVisible();
    await expect(page.getByLabel('서식 도구 상자')).toBeVisible();
    await expect(page.getByLabel('주 메뉴')).toBeHidden();
    await expect(page.locator('.window-title')).toHaveCSS('font-size', '14px');
    await expect(page.locator('.window-title')).toHaveCSS('font-weight', '700');
    await expect(page.locator('.statusbar')).toHaveCSS('font-size', '12px');
    await expect(page.getByRole('button', { name: '붙이기', exact: true })).toHaveCSS('font-size', '12px');
    await expect(page.getByRole('button', { name: '저장 메뉴', exact: true })).toHaveCSS('cursor', 'default');
    await expect(page.getByLabel('문서 탐색', { exact: true })).toHaveCount(0);
    await expect(page.locator('aside.properties-panel')).toHaveCount(0);
    await expect(page.getByTestId('character-count')).toHaveText('0글자');
    assert.equal(await page.locator('.titlebar img').evaluate(img => img.complete && img.naturalWidth > 0), true);
    const alignment = await page.getByLabel('서식 도구 상자').getByRole('button').evaluateAll(buttons => buttons
      .map(button => button.getAttribute('aria-label')).filter(name => name?.includes('정렬')));
    assert.deepEqual(alignment.slice(0, 4), ['양쪽 정렬', '왼쪽 정렬', '가운데 정렬', '오른쪽 정렬']);
    await screenshot({ path: path.join(output, `${label}-mac-1280x800.png`) });
  });

  await check('desktop rejects malformed save IPC without displaying a file dialog', async () => {
    const error = await page.evaluate(async () => {
      try { await window.hancraft.saveFile([256], 'bad.hwpx'); return ''; }
      catch (error) { return String(error); }
    });
    assert.match(error, /올바르지/);
  });

  report.passed = true;
} catch (error) {
  report.passed = false;
  report.error = String(error);
  console.error(error);
  if (page) await screenshot({ path: path.join(output, `${label}-failure.png`), mask: [page.locator('.about-product-key'), page.locator('input[type=password]')] }).catch(() => {});
  process.exitCode = 1;
} finally {
  report.finished = new Date().toISOString();
  await writeFile(path.join(output, `${label}-results.json`), JSON.stringify(report, null, 2));
  if (application) {
    await application.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
    await application.close().catch(() => application.process().kill('SIGKILL'));
  }
  await rm(profile, { recursive: true, force: true });
}
