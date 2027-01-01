'use strict';
const product = require('../product.json');
const { app, BrowserWindow, dialog, ipcMain, Menu, session, net } = require('electron');
const fs = require('node:fs/promises');
const { Buffer } = require('node:buffer');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { inspectHwpx, isCompleteHwpx } = require('./hwpx-check.cjs');
const { atomicWrite, entryKey } = require('./atomic-write.cjs');
const { createRecoveryStore } = require('./recovery-store.cjs');
const { diagnostics } = require('./diagnostics.cjs');
const { buildMenuTemplate } = require('./menu.cjs');
const { getInstalledFonts } = require('./font-catalog.cjs');
const { installWindowControls } = require('./window-controls.cjs');
const { createLicenseClient } = require('./license-client.cjs');
const { channelConfig, createStartupUpdateCheck } = require('./update-check.cjs');
const { MAX_FILE_BYTES, validateBytes, safeSuggestedName, isTrustedUrl, validateEditAction, resolveSaveTarget } = require('./security.cjs');
const { APP_ENTRY, createPrivateHttpsHandler, isPrintSurfaceUrl, allowsStudioPermission } = require('./rhwp-host.cjs');

let window;
let quitRequested = false;
let license;
let recovery;
let report;
let closing = false;
let closePending = false;
let checkStartupUpdate;
// 2026-12-19 user request: while the editor runs, check again every 1-2 hours when online.
const UPDATE_RECHECK_MS = 90 * 60 * 1000;
const UPDATE_PROMPT_MS = 5000;
let unavailableUpdateNotice;
let pendingUpdater;
let updateAttempt = 0;
let rendererGeneration = 0;
const pendingOpenPaths = [];
const authorizedDocumentPaths = new Map();
// A renamed original retains its file identity. A sync provider replacing
// it atomically retains its directory entry instead. Protect both.
const importedSources = new Set();
const importedEntries = new Set();
const changedSources = new Set();
const identity = stat => [stat.dev, stat.ino, stat.birthtimeMs].join(':');
function forgetDocuments() {
  authorizedDocumentPaths.clear();
  importedSources.clear();
  importedEntries.clear();
  changedSources.clear();
}
const entry = !app.isPackaged && process.env.HANCRAFT_DEV_URL === 'http://127.0.0.1:5173'
  ? 'http://127.0.0.1:5173/'
  : APP_ENTRY;

function requireAppFrame(event, generation = rendererGeneration) {
  if (generation !== rendererGeneration || !window || event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame ||
      !isTrustedUrl(event.senderFrame.url, entry)) {
    throw new Error(`이 요청은 ${product.name} 문서 창에서만 실행할 수 있습니다.`);
  }
}

function requireLicense(command) {
  if (!license?.allows(command)) throw new Error('온라인 실행 승인이 필요합니다. 승인 상태를 확인해 주세요.');
}

ipcMain.handle('hancraft:sendFeedback', async (event, value) => { requireAppFrame(event); return license.sendFeedback(value); });
ipcMain.handle('hancraft:productInfo', async event => {
  requireAppFrame(event);
  return { version: app.getVersion(), copyright: product.copyright };
});

// A recovery ID is never a path and never grants permission to overwrite an original.
function recoveryHandler(command, permission, handler) {
  ipcMain.handle('hancraft:' + command, async (event, ...args) => {
    requireAppFrame(event);
    if (closing) throw new Error('문서를 닫는 중입니다.');
    const generation = rendererGeneration;
    const action = typeof permission === 'function' ? permission(...args) : permission;
    if (action) requireLicense(action);
    let result;
    try { result = await handler(...args); }
    catch (error) {
      requireAppFrame(event, generation);
      if (error.code === 'RECOVERY_CONFLICT') throw error;
      throw new Error('복구본을 처리하지 못했습니다. 저장 공간과 파일 상태를 확인해 주세요.');
    }
    requireAppFrame(event, generation);
    if (command === 'recoveryList' || command === 'recoveryRead') {
      requireLicense('file.open');
    }
    return result;
  });
}
recoveryHandler('recoveryList', 'file.open', () => recovery.list());
recoveryHandler('recoveryRead', 'file.open', id => recovery.read(id));
recoveryHandler('recoveryUse', id => id === null ? null : 'file.save', id => recovery.use(id));
recoveryHandler('recoveryWrite', 'file.save', (id, name, bytes, previous) => recovery.write(id, name, bytes, previous));
recoveryHandler('recoveryRemove', id => id === recovery.current() ? 'file.save' : 'file.open', id => recovery.remove(id));
ipcMain.handle('hancraft:reportError', (event, kind, stack) => {
  requireAppFrame(event);
  report('renderer', kind === 'unhandledrejection' ? kind : 'error', stack);
});

// The renderer keeps the revision of the document actually displayed. Reading the
// same path for an open prompt that is later cancelled must not advance it.
const fileRevision = bytes => createHash('sha256').update(bytes).digest('hex');

// Preserve the chosen Finder alias in the UI. Stage beside its actual target.
async function outputPath(filePath) {
  const stat = await fs.lstat(filePath).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!stat?.isSymbolicLink()) {
    // Preserve the on-disk spelling when the volume accepts another case.
    // Never fold different directory entries on case-sensitive volumes.
    if (stat?.isFile() && process.platform === 'darwin') {
      const name = path.basename(await fs.realpath(filePath));
      const selected = path.basename(filePath);
      if (name !== selected && name.normalize('NFC').toLowerCase() === selected.normalize('NFC').toLowerCase()) {
        return path.join(path.dirname(filePath), name);
      }
    }
    return filePath;
  }
  try { return await fs.realpath(filePath); }
  catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) throw error;
    throw new Error('파일 링크의 연결이 끊겼습니다. 원본 위치를 확인하거나 다른 이름으로 저장해 주세요.');
  }
}

async function verifyTarget(filePath, target) {
  const current = await outputPath(filePath);
  if (current === target) return;
  // A case-only rename may change realpath on APFS. Compare directory
  // entries, since two hard links can have the same inode.
  if (filePath !== target && (await fs.lstat(target).catch(() => null))?.isFile() &&
      await fs.realpath(target).catch(() => null) === current) return;
  throw new Error('원본 파일이 이동했거나 변경되었습니다. 다른 이름으로 저장해 주세요.');
}

function sameFileState(a, b) {
  // Finder tags and sync metadata can change ctime without changing content.
  return a?.size === b?.size && a?.mtimeMs === b?.mtimeMs;
}

async function diskRevision(filePath, stat, conflict, lock, { allowWriteOnly, requirePlain } = {}) {
  if (!stat.isFile()) throw conflict;
  if (requirePlain && stat.size > MAX_FILE_BYTES) throw conflict;
  let file = lock;
  try {
    file ??= await fs.open(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const opened = await file.stat();
    if (stat.dev !== opened.dev || stat.ino !== opened.ino || !sameFileState(stat, opened)) throw conflict;
    // A PDF selected for replacement can be larger than the document import limit.
    const hash = createHash('sha256');
    const contents = requirePlain ? [] : null;
    let length = 0;
    for await (const chunk of file.createReadStream({ start: 0, autoClose: false })) {
      if ((length += chunk.length) > stat.size) throw conflict;
      contents?.push(chunk);
      hash.update(chunk);
    }
    if (length !== stat.size) throw conflict;
    if (contents && !isCompleteHwpx(Buffer.concat(contents))) {
      throw new Error('암호 없는 사본으로 대체할 수 있는 문서인지 확인하지 못했습니다. 다른 이름으로 저장해 주세요.');
    }
    const latest = await fs.lstat(filePath);
    if (stat.dev !== latest.dev || stat.ino !== latest.ino || !sameFileState(stat, latest)) throw conflict;
    return hash.digest('hex');
  } catch (error) {
    if (['ENOENT', 'ELOOP', 'ENOTDIR'].includes(error.code)) throw conflict;
    if (['EACCES', 'EPERM'].includes(error.code)) {
      if (allowWriteOnly && !file) return;
      throw new Error('파일을 읽을 권한이 없어 변경 여부를 확인할 수 없습니다. 다른 이름으로 저장해 주세요.');
    }
    throw error;
  } finally { if (!lock) await file?.close(); }
}

// The native dialog confirmed this particular destination. Rendering or
// staging can take long enough for a sync provider to replace it.
async function watchDestination(filePath, unprotectedCopy = false) {
  const targetKey = await entryKey(filePath);
  let selected = await fs.lstat(filePath).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  const conflict = new Error('선택한 파일이 변경되었습니다. 다른 이름으로 저장해 주세요.');
  const protectImport = stat => {
    if (stat && (importedSources.has(identity(stat)) || importedEntries.has(targetKey))) {
      throw new Error('가져온 원본을 덮어쓸 수 없습니다. 사본을 다른 이름으로 저장해 주세요.');
    }
  };
  protectImport(selected);
  let revision;
  if (selected) {
    const protection = { requirePlain: unprotectedCopy, allowWriteOnly: !unprotectedCopy };
    try {
      revision = await diskRevision(filePath, selected, conflict, undefined, protection);
    } catch (error) {
      // Reading an unallocated file may fetch it and update its mtime.
      // Only the chooser path can fall back to identity on a timed-out fetch.
      if (selected.blocks !== 0 || !selected.size) throw error;
      if (error === conflict) {
        const downloaded = await fs.lstat(filePath).catch(() => null);
        if (!downloaded?.blocks || identity(selected) !== identity(downloaded) ||
            selected.size !== downloaded.size) throw conflict;
        selected = downloaded;
        revision = await diskRevision(filePath, selected, conflict, undefined, protection);
      } else if (error.code !== 'ETIMEDOUT' || unprotectedCopy) throw error;
    }
  }
  if (selected && (changedSources.has(identity(selected)) || changedSources.has(targetKey))) {
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning', buttons: ['덮어쓰기', '취소'], defaultId: 1, cancelId: 1,
      message: '다른 곳에서 변경한 원본입니다. 덮어쓰시겠습니까?',
      detail: '덮어쓰면 다른 곳에서 수정한 내용이 사라집니다. 두 문서를 모두 보관하려면 취소한 뒤 새 이름을 선택해 주세요.',
    });
    if (response !== 0) return null;
  }
  const verify = async (current, lock) => {
    // A disconnected volume or renamed folder can leave the same empty
    // pathname in a different directory while Chromium renders the PDF.
    if (await entryKey(filePath) !== targetKey) throw conflict;
    protectImport(current);
    if (!sameFileState(selected, current)) throw conflict;
    // Without a readable revision a sync write can preserve size, inode and mtime.
    // A ctime change then requires a new confirmation, even for metadata alone.
    if (!revision && selected && (selected.ctimeMs !== current.ctimeMs ||
        (selected.blocks === 0 && current.blocks !== 0))) throw conflict;
    if (selected && (!revision || selected.size === 0) && identity(selected) !== identity(current)) throw conflict;
    if (revision) {
      if (await diskRevision(filePath, current, conflict, lock) !== revision) throw conflict;
    }
  };
  // A write-only destination can be selected explicitly, but we cannot
  // compare its contents on a later direct Save.
  return { verify, targetKey, exists: Boolean(selected), reusable: !selected || Boolean(revision) };
}

async function checkOriginal(filePath, revision, stat, lock, targetKey) {
  const conflict = new Error('원본 파일이 이동했거나 변경되었습니다. 다른 이름으로 저장해 주세요.');
  if (!stat || !revision) throw conflict;
  if (stat.size > MAX_FILE_BYTES || await diskRevision(filePath, stat, conflict, lock) !== revision) {
    changedSources.add(identity(stat));
    changedSources.add(targetKey);
    throw conflict;
  }
}

async function readDocument(filePath, event, generation, retried = false) {
  requireLicense('file.open');
  const extension = path.extname(filePath).toLowerCase();
  if (!['.hwpx', '.hwp', '.docx', '.pdf'].includes(extension)) {
    throw new Error('HWP, HWPX, DOCX 또는 PDF 문서를 선택해 주세요. 원본은 변경하지 않았습니다.');
  }
  const target = await outputPath(filePath);
  const stat = await fs.stat(target);
  if (!stat.isFile() || stat.size === 0 || stat.size > MAX_FILE_BYTES) {
    throw new Error('0바이트보다 크고 32MB 이하인 문서를 선택해 주세요.');
  }
  const targetKey = await entryKey(target);
  const bytes = await fs.readFile(target);
  if (!bytes.length) throw new Error('0바이트보다 크고 32MB 이하인 문서를 선택해 주세요.');
  if (bytes.length > MAX_FILE_BYTES) throw new Error('파일 크기가 32MB를 초과합니다.');
  await verifyTarget(filePath, target);
  const latest = await fs.lstat(target);
  if (!retried && stat.blocks === 0 && latest.blocks > 0 && stat.dev === latest.dev && stat.ino === latest.ino &&
      (bytes.length !== stat.size || !sameFileState(stat, latest))) {
    requireAppFrame(event, generation);
    return readDocument(filePath, event, generation, true);
  }
  if (bytes.length !== stat.size) throw new Error('읽는 동안 파일 크기가 바뀌었습니다. 동기화가 끝난 뒤 다시 열어 주세요.');
  if (stat.dev !== latest.dev || stat.ino !== latest.ino || !sameFileState(stat, latest)) {
    throw new Error('읽는 동안 파일이 바뀌었습니다. 동기화가 끝난 뒤 다시 열어 주세요.');
  }
  requireLicense('file.open');
  requireAppFrame(event, generation);
  // A new ZIP can have valid checksums for previously damaged contents.
  // Allow salvage as a copy, but only authorize intact originals for Save.
  const hwpx = extension === '.hwpx' && isCompleteHwpx(bytes);
  if (!closing && hwpx) authorizedDocumentPaths.set(filePath, target);
  else {
    authorizedDocumentPaths.delete(filePath);
    if (!closing) {
      importedSources.add(identity(latest));
      importedEntries.add(targetKey);
    }
  }
  return { path: filePath, name: path.basename(filePath), bytes: Array.from(bytes),
    ...(hwpx && { revision: fileRevision(bytes), targetKey }) };
}

function openDialogOptions() {
  return {
    title: '문서 열기', properties: ['openFile'],
    filters: [{ name: '지원하는 문서', extensions: ['hwpx', 'hwp', 'docx', 'pdf'] },
      { name: '한글 문서', extensions: ['hwpx', 'hwp'] },
      { name: 'Word 문서', extensions: ['docx'] }, { name: 'PDF 문서', extensions: ['pdf'] }],
  };
}

ipcMain.handle('hancraft:open', async (event) => {
  requireAppFrame(event);
  requireLicense('file.open');
  const generation = rendererGeneration;
  const result = await dialog.showOpenDialog(window, openDialogOptions());
  if (result.canceled || !result.filePaths[0]) return null;
  requireAppFrame(event, generation);
  if (closing) return null;
  return readDocument(result.filePaths[0], event, generation);
});

function notifyPendingOpen() {
  if (pendingOpenPaths.length && !closing && !closePending && window && !window.isDestroyed()) {
    window.webContents.send('hancraft:openFileAvailable');
  }
}

let readingForGeneration;
ipcMain.handle('hancraft:takeOpenFile', async event => {
  requireAppFrame(event);
  requireLicense('file.open');
  const generation = rendererGeneration;
  const filePath = pendingOpenPaths[0];
  if (closing || closePending || !filePath || readingForGeneration === generation) return null;
  readingForGeneration = generation;
  try {
    const file = await readDocument(filePath, event, generation);
    if (closing || closePending || generation !== rendererGeneration) return null;
    pendingOpenPaths.shift();
    return file;
  } catch (error) {
    if (closing || closePending || generation !== rendererGeneration) return null;
    requireAppFrame(event, generation);
    if (!license.allows('file.open')) throw error;
    pendingOpenPaths.shift();
    return { error: error.message };
  } finally {
    if (readingForGeneration === generation) readingForGeneration = undefined;
  }
});

ipcMain.handle('hancraft:save', async (event, value, suggestedName, options) => {
  requireAppFrame(event);
  requireLicense('file.save');
  const generation = rendererGeneration;
  const bytes = validateBytes(value);
  const unprotectedCopy = options?.unprotectedCopy === true;
  const existingPath = unprotectedCopy ? null : resolveSaveTarget(options, authorizedDocumentPaths);
  const checked = inspectHwpx(bytes);
  const invalid = () => new Error('저장할 HWPX 본문이나 압축 정보가 올바르지 않습니다. 원본은 변경하지 않았습니다.');
  if (!checked || (checked.missingAttachments && existingPath)) throw invalid();
  if (existingPath) {
    if (typeof options.revision !== 'string' || !/^[a-f0-9]{64}$/.test(options.revision)) {
      throw new Error('원본 파일의 버전을 확인할 수 없습니다. 다른 이름으로 저장해 주세요.');
    }
    const target = authorizedDocumentPaths.get(existingPath);
    await verifyTarget(existingPath, target);
    // A second open can update the authorized alias before the user cancels
    // it. Equal contents alone cannot identify the displayed destination.
    const targetKey = await entryKey(target);
    if (options.targetKey !== undefined && targetKey !== options.targetKey) {
      throw new Error('원본 파일의 위치가 변경되었습니다. 다른 이름으로 저장해 주세요.');
    }
    await atomicWrite(target, bytes, undefined, async (stat, lock) => {
      await checkOriginal(target, options.revision, stat, lock, targetKey);
      await verifyTarget(existingPath, target);
      if (await entryKey(target) !== targetKey) {
        throw new Error('원본 파일의 위치가 변경되었습니다. 다른 이름으로 저장해 주세요.');
      }
      requireAppFrame(event, generation);
    }, { recheckContent: true });
    return { path: existingPath, name: path.basename(existingPath), revision: fileRevision(bytes), targetKey };
  }
  const result = await dialog.showSaveDialog(window, {
    title: unprotectedCopy ? '암호 없는 HWPX 사본 저장' : 'HWPX 문서 저장', defaultPath: safeSuggestedName(suggestedName),
    ...(unprotectedCopy && { message: '사본에는 암호가 설정되지 않습니다. 원본과 다른 파일을 선택해 주세요.' }),
    filters: [{ name: 'HWPX 문서', extensions: ['hwpx'] }],
  });
  if (result.canceled || !result.filePath) return null;
  requireAppFrame(event, generation);
  if (path.extname(result.filePath).toLowerCase() !== '.hwpx') {
    throw new Error('문서는 HWPX 형식으로 저장해야 합니다. 파일 이름 끝에 .hwpx를 붙여 다시 저장해 주세요. 원본은 변경하지 않았습니다.');
  }
  const target = await outputPath(result.filePath);
  if (path.extname(target).toLowerCase() !== '.hwpx') {
    throw new Error('연결된 원본의 형식이 다릅니다. 다른 이름으로 HWPX 문서를 저장해 주세요.');
  }
  const checkDestination = await watchDestination(target, unprotectedCopy);
  if (!checkDestination) return null;
  // Salvage intact text only into a new file. verify() rechecks absence at publication.
  if (checked.missingAttachments && checkDestination.exists) throw invalid();
  const { targetKey } = checkDestination;
  const reusable = checkDestination.reusable && !checked.missingAttachments;
  requireAppFrame(event, generation);
  await atomicWrite(target, bytes, undefined, async (stat, lock) => {
    await checkDestination.verify(stat, lock);
    await verifyTarget(result.filePath, target);
    requireAppFrame(event, generation);
  }, { recheckContent: true });
  if (generation === rendererGeneration) {
    // If the original was moved away, this new entry is our own copy.
    // The moved original remains protected by its file identity.
    if (!checkDestination.exists) importedEntries.delete(targetKey);
    changedSources.delete(targetKey);
    if (reusable) authorizedDocumentPaths.set(result.filePath, target);
    else authorizedDocumentPaths.delete(result.filePath);
  }
  return { path: result.filePath, name: path.basename(result.filePath),
    ...(reusable && { revision: fileRevision(bytes), targetKey }) };
});

ipcMain.handle('hancraft:pdf', async (event) => {
  requireAppFrame(event);
  requireLicense('file.exportPdf');
  const generation = rendererGeneration;
  const result = await dialog.showSaveDialog(window, {
    title: 'PDF로 내보내기', defaultPath: `${product.name} 문서.pdf`,
    filters: [{ name: 'PDF 문서', extensions: ['pdf'] }],
  });
  if (result.canceled || !result.filePath) return null;
  requireAppFrame(event, generation);
  if (path.extname(result.filePath).toLowerCase() !== '.pdf') {
    throw new Error('PDF 파일 이름 끝에 .pdf를 붙여 다시 저장해 주세요. 원본은 변경하지 않았습니다.');
  }
  requireLicense('file.exportPdf');
  const target = await outputPath(result.filePath);
  if (path.extname(target).toLowerCase() !== '.pdf') throw new Error('PDF 파일을 선택해 주세요.');
  const checkDestination = await watchDestination(target);
  if (!checkDestination) return null;
  requireAppFrame(event, generation);
  await window.webContents.executeJavaScript('document.fonts.ready.then(() => true)');
  requireAppFrame(event, generation);
  requireLicense('file.exportPdf');
  const pdf = await window.webContents.printToPDF({
    pageSize: 'A4', printBackground: true, preferCSSPageSize: true,
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
  });
  requireLicense('file.exportPdf');
  if (!pdf?.length) throw new Error('PDF 내용이 비어 있어 저장하지 않았습니다.');
  await atomicWrite(target, pdf, undefined, async (stat, lock) => {
    await checkDestination.verify(stat, lock);
    await verifyTarget(result.filePath, target);
    requireAppFrame(event, generation);
    requireLicense('file.exportPdf');
  }, { recheckContent: true });
  if (generation === rendererGeneration && !checkDestination.exists) importedEntries.delete(checkDestination.targetKey);
  return result.filePath;
});

ipcMain.handle('hancraft:print', async (event) => {
  requireAppFrame(event);
  requireLicense('file.print');
  const generation = rendererGeneration;
  const contents = window.webContents;
  await contents.executeJavaScript('document.fonts.ready.then(() => true)');
  requireAppFrame(event, generation);
  requireLicense('file.print');
  return new Promise((resolve, reject) => {
    contents.print({ silent: false, printBackground: true }, (success, reason) => {
      try { requireAppFrame(event, generation); }
      catch (error) { reject(error); return; }
      if (success) resolve({ canceled: false });
      else if (reason === 'Print job canceled') resolve({ canceled: true });
      else reject(new Error(`인쇄하지 못했습니다. ${reason || '알 수 없는 인쇄 오류'}`));
    });
  });
});

ipcMain.handle('hancraft:edit', (event, action) => {
  requireAppFrame(event);
  const validated = validateEditAction(action);
  requireLicense(`edit.${validated}`);
  window.webContents[validated]();
});

// Chromium forgets the focused field of a cross-origin frame once focus leaves it, so closing a dialog out here
// would leave typing with nowhere to go. The document frame remembers the field and takes it back with the focus.
const KEEP_FOCUSED_FIELD = `if (!window.__jaegeulKeepsField) {
  window.__jaegeulKeepsField = true;
  let field = document.activeElement;
  document.addEventListener('focusin', event => { field = event.target; }, true);
  window.addEventListener('focus', () => {
    if (document.activeElement === document.body && field?.isConnected) field.focus({ preventScroll: true });
  });
}`;
function studioFrame() {
  return window.webContents.mainFrame.frames?.find(candidate => allowsStudioPermission('clipboard-read', candidate.url, true));
}
ipcMain.handle('hancraft:studioEdit', async (event, action) => {
  const generation = rendererGeneration;
  const requireEditing = () => {
    requireAppFrame(event, generation);
    if (closing || closePending) throw new Error('문서를 닫는 중입니다.');
  };
  requireEditing();
  const validated = ['selectAll', 'undo', 'redo'].includes(action) ? action : validateEditAction(action);
  requireLicense(`edit.${validated}`);
  const frame = studioFrame();
  if (!frame) throw new Error('문서 화면이 준비되지 않아 편집 명령을 실행하지 못했습니다.');
  // Studio reuses its focused frame when loading a different document.
  // The bundled dispatcher holds the same bridge as the document loader.
  const epoch = 'window.rhwpStudio?.automation?.options?.dispatcher?.services?.wasm?.documentGeneration';
  // Native menu commands arrive over IPC after Chromium's transient activation
  // expires. Keep the studio's own rich clipboard handlers and undo history.
  window.webContents.focus();
  const result = await frame.executeJavaScript(`(async () => {
    window.focus();
    const pasteEpoch = ${validated === 'paste' ? epoch : 'undefined'};
    const input = document.activeElement;
    if ((input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) &&
        input.getAttribute('aria-label') !== '문서 편집 입력') {
      if (${JSON.stringify(validated)} === 'selectAll') { input.select(); return { ok: true }; }
      const ok = document.execCommand(${JSON.stringify(validated)});
      if (!ok && ${JSON.stringify(validated)} === 'paste') return { ok: true, nativePaste: true, pasteEpoch };
      return { ok, reason: ok ? undefined : ${JSON.stringify(['undo', 'redo'].includes(validated) ? 'disabled' : 'clipboard-unavailable')}, message: '클립보드 명령을 실행하지 못했습니다.' };
    }
    // Composition edits are already in the document but not yet in its undo history.
    // Check inside the frame so no IME event can intervene before execution.
    if (${JSON.stringify(validated !== 'copy')} &&
        window.rhwpStudio.automation.getContext?.()?.composing) {
      return { ok: false, reason: 'disabled' };
    }
    if (${JSON.stringify(validated)} !== 'paste') return window.rhwpStudio.automation.execute(${JSON.stringify(validated === 'selectAll' ? 'edit:select-all' : `edit:${validated}`)});
    let pasted = false;
    const observe = () => { pasted = true; };
    document.addEventListener('paste', observe, true);
    try {
      const result = await window.rhwpStudio.automation.execute('edit:paste');
      return { ...result, nativePaste: result?.ok && !pasted, pasteEpoch };
    } finally { document.removeEventListener('paste', observe, true); }
  })()`, true);
  requireEditing();
  if (typeof result?.ok !== 'boolean') throw new Error('문서 화면에서 편집 결과를 확인하지 못했습니다.');
  const { nativePaste, pasteEpoch, ...response } = result;
  // execCommand('paste') is blocked by Chromium even with a user gesture.
  // Electron's native paste reaches the focused studio and its rich paste/undo handlers.
  if (nativePaste) {
    // 첫 요청과 네이티브 붙이기 사이에도 조합이 시작되거나 문서가 바뀔 수 있습니다.
    const current = await frame.executeJavaScript(
      `[${epoch}, window.rhwpStudio?.automation?.getContext?.()?.composing]`);
    requireEditing();
    if (current?.[1]) return { ok: false, reason: 'disabled' };
    if (!current || current[0] !== pasteEpoch)
      return { ok: false, reason: 'clipboard-unavailable', message: '문서가 바뀌었습니다. 붙여넣을 위치를 다시 선택해 주세요.' };
    if (!window || window.isDestroyed() || frame !== window.webContents.focusedFrame)
      return { ok: false, reason: 'clipboard-unavailable', message: '문서 본문을 누른 뒤 다시 붙여넣어 주세요.' };
    requireLicense('edit.paste');
    window.webContents.paste();
  }
  return response;
});

ipcMain.handle('hancraft:fonts', async (event) => {
  requireAppFrame(event);
  return getInstalledFonts();
});

ipcMain.handle('hancraft:closeAfterSave', async (event) => {
  requireAppFrame(event);
  requireLicense('file.saveAndClose');
  ++updateAttempt;
  pendingUpdater = undefined;
  quitRequested = false;
  // Renderer retries only after the current document has been saved unchanged.
  // Its beforeunload guard still applies if another edit occurred meanwhile.
  window.close();
});

ipcMain.handle('hancraft:quitAfterSave', async (event) => {
  requireAppFrame(event);
  requireLicense('file.saveAndQuit');
  ++updateAttempt;
  pendingUpdater = undefined;
  app.quit();
});
async function prepareUpdater() {
  const attempt = ++updateAttempt;
  const generation = rendererGeneration;
  const updater = path.join(process.resourcesPath, 'JaegeulUpdater.app');
  const checkAttempt = () => {
    if (closing || attempt !== updateAttempt || generation !== rendererGeneration || !window || window.isDestroyed()) {
      throw Object.assign(new Error('문서를 닫는 중입니다.'), { code: 'UPDATE_CANCELED' });
    }
  };
  checkAttempt();
  const executable = path.join(updater, 'Contents/MacOS/JaegeulUpdater');
  try {
    await fs.access(executable, fs.constants.X_OK);
    // A searchable directory and a truncated executable can both pass X_OK.
    const file = await fs.stat(executable);
    if (!file.isFile() || !file.size) throw new Error('업데이트 실행 파일을 확인할 수 없습니다.');
  }
  finally { checkAttempt(); }
  pendingUpdater = updater;
}
// The document window shows the update question itself. Main keeps the pending one so a view that mounts late can still take it.
let updatePrompt;
let updatePromptId = 0;
function settleUpdatePrompt(result = null) {
  const prompt = updatePrompt;
  updatePrompt = undefined;
  clearTimeout(prompt?.fallback);
  prompt?.resolve(result);
}
// A view that is hung or showing the crash page never takes the prompt. Ask natively then.
function awaitUpdateView() {
  const prompt = updatePrompt;
  if (!prompt) return;
  clearTimeout(prompt.fallback);
  prompt.fallback = setTimeout(() => {
    if (updatePrompt !== prompt) return;
    updatePrompt = undefined;
    prompt.native().then(prompt.resolve, prompt.reject);
  }, UPDATE_PROMPT_MS);
}
function askUpdate(update, native) {
  settleUpdatePrompt();
  return new Promise((resolve, reject) => {
    updatePrompt = { update: { ...update, id: ++updatePromptId }, native, resolve, reject };
    awaitUpdateView();
    window.webContents.send('hancraft:updateAvailable');
  });
}
ipcMain.handle('hancraft:takeUpdatePrompt', event => {
  requireAppFrame(event);
  clearTimeout(updatePrompt?.fallback);
  return updatePrompt?.update ?? null;
});
ipcMain.handle('hancraft:answerUpdate', (event, id, accepted) => {
  requireAppFrame(event);
  if (updatePrompt?.update.id === id) settleUpdatePrompt({ response: accepted === true ? 0 : 1 });
});
ipcMain.handle('hancraft:quitForUpdate', async event => {
  requireAppFrame(event);
  requireLicense('file.saveAndQuit');
  await prepareUpdater();
  app.quit();
});

function dispatch(id) {
  if (!window || window.isDestroyed()) {
    if (process.platform !== 'darwin' || quitRequested || !license?.allows(id)) return;
    if (id === 'file.new') return createWindow();
    // The next renderer may not have subscribed to commands yet. Use the
    // same queue as Finder and leave the app windowless on cancellation.
    if (id === 'file.open') return dialog.showOpenDialog(openDialogOptions()).then(result => {
      if (!quitRequested && !result.canceled && result.filePaths[0]) queueOpenFile(result.filePaths[0]);
    }).catch(() => report('main', 'open-dialog-failed'));
    return;
  }
  if (id === 'help.checkUpdates') {
    if (checkStartupUpdate) return checkStartupUpdate({ manual: true });
    const owner = window.id;
    if (unavailableUpdateNotice && unavailableUpdateNotice.owner === owner) return unavailableUpdateNotice.promise;
    const promise = dialog.showMessageBox(window, {
      type: 'warning', title: '재글 업데이트', message: '이 앱에서는 업데이트를 확인할 수 없습니다.',
      detail: '정식 설치본을 사용하고 있는지 확인한 뒤 다시 시도해 주세요.',
      buttons: ['확인'], defaultId: 0, cancelId: 0, noLink: true,
    }).catch(() => {}).finally(() => {
      if (unavailableUpdateNotice?.promise === promise) unavailableUpdateNotice = undefined;
    });
    unavailableUpdateNotice = { owner, promise };
    return promise;
  }
  const contents = window.webContents;
  if (license?.allows(id)) return contents.send('hancraft:command', id);
  const action = ['cut', 'copy', 'paste', 'selectAll', 'undo', 'redo'].find(value => id === `edit.${value}`);
  if (!action) return;
}
function installMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate(process.platform, dispatch)));
}

function resetRecovery() {
  // Discarded IDs and observed versions belong to one renderer. Another
  // window may have kept editing a shared draft after this one released it.
  recovery?.use(null);
  recovery = createRecoveryStore(app.getPath('userData'), undefined, { protectActive: true });
}

function createWindow() {
  // Dock activation and Finder can both arrive after the last window closed.
  if (quitRequested) return;
  forgetDocuments();
  resetRecovery();
  window = new BrowserWindow({
    width: 1440, height: 980, minWidth: 480, minHeight: 320,
    title: product.name, backgroundColor: '#ffffff', show: false,
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      webSecurity: true, allowRunningInsecureContent: false,
    },
  });
  installWindowControls(window);
  const documentWindow = window;
  closing = closePending = false;
  quitRequested = false;
  pendingUpdater = undefined;
  ++updateAttempt;
  ++rendererGeneration;
  let refreshedForClose = false;
  let crashes = [];
  // 'Don't Save' also allows a reload. Keep the old view blocked until
  // the replacement main document commits in this same window.
  documentWindow.webContents.on('did-navigate', (_event, url) => {
    if (!closing || documentWindow !== window || !isTrustedUrl(url, entry)) return;
    ++rendererGeneration;
    closing = false;
    resetRecovery();
    forgetDocuments();
  });
  documentWindow.webContents.on('did-frame-finish-load', (_event, isMainFrame) => {
    if (!isMainFrame) void studioFrame()?.executeJavaScript(KEEP_FOCUSED_FIELD).catch(() => {});
  });
  documentWindow.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit' || documentWindow.isDestroyed() || window !== documentWindow) return;
    report('renderer', details.reason);
    if (closing) return;
    ++rendererGeneration;
    awaitUpdateView();
    closePending = refreshedForClose = quitRequested = false;
    pendingUpdater = undefined;
    resetRecovery();
    forgetDocuments();
    const now = Date.now();
    crashes = crashes.filter(time => now - time < 30000);
    crashes.push(now);
    // Stop a crash loop without feeding it another document or granting a fallback page IPC access.
    const retryPage = '<!doctype html><html lang="ko"><meta charset="utf-8"><title>재글</title>' +
      '<body style="font:16px system-ui;padding:10%"><h2>문서 화면을 다시 열지 못했습니다.</h2>' +
      '<p>복구본은 삭제하지 않았습니다.</p><a href="' + entry + '">다시 시도하기</a></body></html>';
    const retry = () => documentWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(retryPage));
    const generation = rendererGeneration;
    const opening = crashes.length <= 2 ? documentWindow.loadURL(entry) : retry();
    Promise.resolve(opening).catch(() => {
      if (generation !== rendererGeneration || documentWindow.isDestroyed()) return;
      report('renderer', 'reload-failed');
      if (crashes.length <= 2) return retry();
    }).catch(() => {});
  });
  documentWindow.on('close', event => {
    if (refreshedForClose) { refreshedForClose = false; return; }
    event.preventDefault();
    if (closePending) return;
    closePending = true;
    const generation = rendererGeneration;
    // beforeunload is synchronous. Refresh the studio snapshot first, then
    // retain the existing native save/discard/cancel and Quit handling.
    let expired = false;
    const failed = () => {
      if (expired || generation !== rendererGeneration) return;
      expired = true;
      clearTimeout(timeout);
      closing = closePending = refreshedForClose = false; quitRequested = false; pendingUpdater = undefined; ++updateAttempt;
      if (!documentWindow.isDestroyed()) dialog.showMessageBoxSync(documentWindow, { type: 'warning', title: product.editor,
        message: '문서의 저장 상태를 확인하지 못했습니다. 문서를 저장한 뒤 다시 종료해 주세요.', buttons: ['계속 편집'], noLink: true });
      notifyPendingOpen();
    };
    const timeout = setTimeout(failed, 10000);
    // webContents.executeJavaScript waits for the page to finish loading, so quitting right after launch
    // on a slow Mac hit the timeout above. The frame's own call runs at once; before the editor exists
    // there is nothing to refresh, and beforeunload still guards unsaved edits.
    documentWindow.webContents.mainFrame.executeJavaScript('window.__jaegeulRefreshDirtyBeforeClose?.()')
      .then(ready => {
        clearTimeout(timeout);
        if (expired || generation !== rendererGeneration || documentWindow.isDestroyed()) return;
        if (ready === false) {
          closePending = false; quitRequested = false; pendingUpdater = undefined; ++updateAttempt;
          dialog.showMessageBoxSync(documentWindow, { type: 'info', title: product.editor,
            message: '저장이나 인쇄, PDF 내보내기가 끝난 뒤 다시 닫아 주세요.', buttons: ['확인'], noLink: true });
          notifyPendingOpen();
          return;
        }
        // The window may still receive Finder events before unload or its prompt.
        closePending = false; closing = refreshedForClose = true;
        if (quitRequested) app.quit(); else documentWindow.close();
      }).catch(failed);
  });
  window.webContents.setWindowOpenHandler(({ url }) => isPrintSurfaceUrl(url) && license?.allows('file.print')
    ? { action: 'allow', overrideBrowserWindowOptions: { webPreferences: { preload: '', contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true } } }
    : { action: 'deny' });
  window.webContents.on('did-create-window', child => {
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.webContents.on('will-navigate', (event, url) => { if (!isPrintSurfaceUrl(url)) event.preventDefault(); });
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedUrl(url, entry)) event.preventDefault();
  });
  window.webContents.on('will-prevent-unload', (event) => {
    const shouldQuit = quitRequested;
    const updater = pendingUpdater;
    // Carry this intent in the command, never across a canceled/failed save.
    quitRequested = false;
    pendingUpdater = undefined;
    ++updateAttempt;
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning', title: product.editor,
      message: `${window.getTitle()}을 저장할까요?`,
      buttons: ['저장', '저장 안 함', '취소'],
      defaultId: 0, cancelId: 2, noLink: true,
    });
    // Electron: preventing this event explicitly allows the blocked unload.
    if (choice === 1) {
      try { recovery.discardCurrent(); }
      catch {
        dialog.showMessageBoxSync(documentWindow, { type: 'warning', title: product.editor,
          message: '복구본을 지우지 못했습니다. 저장 공간과 파일 권한을 확인해 주세요.', buttons: ['계속 편집'], noLink: true });
        closing = false;
        notifyPendingOpen();
        return;
      }
      closing = true;
      quitRequested = shouldQuit;
      pendingUpdater = updater;
      event.preventDefault();
      return;
    }
    closing = false;
    // The renderer must receive the save command before resuming its Finder queue.
    if (choice === 0) dispatch(updater ? 'file.saveAndUpdate' : shouldQuit ? 'file.saveAndQuit' : 'file.saveAndClose');
    notifyPendingOpen();
  });
  window.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(contents === window?.webContents && allowsStudioPermission(permission, details?.requestingUrl, license?.allows(permission === 'clipboard-sanitized-write' ? 'edit.copy' : 'edit.paste')));
  });
  window.webContents.session.setPermissionCheckHandler((contents, permission, origin, details) =>
    contents === window?.webContents && allowsStudioPermission(permission, details?.requestingUrl || origin, license?.allows(permission === 'clipboard-sanitized-write' ? 'edit.copy' : 'edit.paste')));
  documentWindow.once('ready-to-show', () => {
    documentWindow.showInactive();
    void checkStartupUpdate?.();
  });
  window.loadURL(entry);
  documentWindow.on('closed', () => {
    if (window !== documentWindow) return;
    ++updateAttempt;
    settleUpdatePrompt();
    // Losing the window mid-check is not approval to quit or update.
    if (closePending) quitRequested = false;
    if (!quitRequested) pendingUpdater = undefined;
    ++rendererGeneration;
    recovery.use(null);
    window = null;
    forgetDocuments();
    if (!quitRequested && pendingOpenPaths.length && license?.allows('file.open')) createWindow();
  });
}

app.setName(product.name);
// macOS may deliver open-file before whenReady, the renderer, or activation.
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  queueOpenFile(filePath);
});
function queueOpenFile(filePath) {
  pendingOpenPaths.push(filePath);
  if (!app.isReady() || !license || ((closing || closePending) && window && !window.isDestroyed())) return;
  if (!window || window.isDestroyed()) createWindow();
  else window.showInactive();
  notifyPendingOpen();
}
app.on('before-quit', () => { quitRequested = true; });
app.whenReady().then(() => {
  const userData = app.getPath('userData');
  report = diagnostics(userData, app.getVersion());
  report(); // Expire old records, even when this run has no errors.
  app.on('child-process-gone', (_event, details) => {
    if (details.reason !== 'clean-exit') report('child', details.reason);
  });
  if (process.type === 'browser') {
    process.on('uncaughtExceptionMonitor', error => report('main', 'uncaughtException', error?.stack));
    process.on('unhandledRejection', error => report('main', 'unhandledRejection', error?.stack));
  }
  session.defaultSession.protocol.handle('https', createPrivateHttpsHandler(path.join(__dirname, '../dist'), (url, options) => net.fetch(url, options)));
  if (app.isPackaged && process.platform === 'darwin') {
    try {
      checkStartupUpdate = createStartupUpdateCheck({
        config: channelConfig(require('../updater/update-config.json')), currentVersion: app.getVersion(), systemVersion: process.getSystemVersion(),
        fetchImpl: (url, options) => net.fetch(url, { ...options, bypassCustomProtocolHandlers: true }),
        windowId: () => window?.id,
        isActive: () => Boolean(window && !window.isDestroyed() && !quitRequested),
        showMessageBox: ({ update, ...options }) => {
          const native = async () => {
            const attempt = updateAttempt;
            const result = await dialog.showMessageBox(window, options);
            return attempt === updateAttempt ? result : null;
          };
          return update ? askUpdate(update, native) : native();
        },
        openUpdater: prepareUpdater,
        quit: () => app.quit(),
        loadPostponed: async () => {
          const { version } = JSON.parse(await fs.readFile(path.join(app.getPath('userData'), 'update-postponed.json'), 'utf8'));
          return typeof version === 'string' ? version : undefined;
        },
        savePostponed: version => atomicWrite(path.join(app.getPath('userData'), 'update-postponed.json'), JSON.stringify({ version }), undefined, undefined, { document: false }),
      });
      setInterval(() => { if (net.isOnline()) void checkStartupUpdate({ periodic: true }); }, UPDATE_RECHECK_MS).unref();
    } catch { /* Missing update metadata must not prevent opening the editor. */ }
  }
  license = createLicenseClient({
    clientInfo: { appVersion: app.getVersion(), osVersion: process.getSystemVersion() },
    onState: state => {
      if (state.status === 'active' && pendingOpenPaths.length && !quitRequested && (!window || window.isDestroyed())) createWindow();
      if (window && !window.isDestroyed()) {
        if (state.status === 'active') notifyPendingOpen();
      }
    },
  });
  installMenu();
  createWindow();
  void license.start();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
app.on('will-quit', () => {
  license?.dispose();
  if (pendingUpdater) app.relaunch({ execPath: '/usr/bin/open', args: ['-a', pendingUpdater] });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
