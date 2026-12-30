'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hancraft', Object.freeze({
  platform: process.platform,
  productInfo: () => ipcRenderer.invoke('hancraft:productInfo'),
  sendFeedback: value => ipcRenderer.invoke('hancraft:sendFeedback', value),
  openFile: () => ipcRenderer.invoke('hancraft:open'),
  takeOpenFile: () => ipcRenderer.invoke('hancraft:takeOpenFile'),
  onOpenFileAvailable(callback) {
    if (typeof callback !== 'function') throw new TypeError('문서 열기 콜백이 필요합니다.');
    const listener = () => callback();
    ipcRenderer.on('hancraft:openFileAvailable', listener);
    return () => ipcRenderer.removeListener('hancraft:openFileAvailable', listener);
  },
  saveFile: (bytes, suggestedName, options) => ipcRenderer.invoke('hancraft:save', bytes, suggestedName, options),
  recoveryList: () => ipcRenderer.invoke('hancraft:recoveryList'),
  recoveryRead: id => ipcRenderer.invoke('hancraft:recoveryRead', id),
  recoveryUse: id => ipcRenderer.invoke('hancraft:recoveryUse', id),
  recoveryWrite: (id, name, bytes, previous) => ipcRenderer.invoke('hancraft:recoveryWrite', id, name, bytes, previous),
  recoveryRemove: id => ipcRenderer.invoke('hancraft:recoveryRemove', id),
  reportError(kind, stack) {
    void ipcRenderer.invoke('hancraft:reportError', kind === 'unhandledrejection' ? kind : 'error',
      typeof stack === 'string' ? stack.slice(0, 4096) : '').catch(() => {});
  },
  exportPdf: () => ipcRenderer.invoke('hancraft:pdf'),
  printDocument: () => ipcRenderer.invoke('hancraft:print'),
  listFonts: () => ipcRenderer.invoke('hancraft:fonts'),
  closeAfterSave: () => ipcRenderer.invoke('hancraft:closeAfterSave'),
  quitAfterSave: () => ipcRenderer.invoke('hancraft:quitAfterSave'),
  quitForUpdate: () => ipcRenderer.invoke('hancraft:quitForUpdate'),
  takeUpdatePrompt: () => ipcRenderer.invoke('hancraft:takeUpdatePrompt'),
  answerUpdate: (id, accepted) => ipcRenderer.invoke('hancraft:answerUpdate', id, accepted),
  onUpdateAvailable(callback) {
    if (typeof callback !== 'function') throw new TypeError('업데이트 알림 콜백이 필요합니다.');
    const listener = () => callback();
    ipcRenderer.on('hancraft:updateAvailable', listener);
    return () => ipcRenderer.removeListener('hancraft:updateAvailable', listener);
  },
  editAction: (action) => ipcRenderer.invoke('hancraft:edit', action),
  studioEditAction: action => ipcRenderer.invoke('hancraft:studioEdit', action),
  onCommand(callback) {
    if (typeof callback !== 'function') throw new TypeError('명령 콜백이 필요합니다.');
    const listener = (_event, id) => callback(id);
    ipcRenderer.on('hancraft:command', listener);
    return () => ipcRenderer.removeListener('hancraft:command', listener);
  },
}));
