'use strict';
const path = require('node:path');

function installWindowControls(window) {
  if (process.platform !== 'darwin') return;
  // Electron resolves this entry to app.asar.unpacked when packaged. Never expose
  // the native NSView pointer or addon through renderer/preload/IPC.
  const native = require(path.join(__dirname, '../native/window-controls.node'));
  const controller = native.install(window.getNativeWindowHandle());
  window.once('closed', () => native.dispose(controller));
}
module.exports = { installWindowControls };
