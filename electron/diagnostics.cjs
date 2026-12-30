'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { privateDirectory } = require('./recovery-store.cjs');

const reasons = new Set(['abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure',
  'memory-eviction', 'uncaughtException', 'unhandledRejection', 'error', 'unhandledrejection', 'reload-failed']);
const sources = new Set(['main', 'renderer', 'child']);
const retention = 7 * 24 * 60 * 60 * 1000;

// Never persist a message, stack frame, URL, raw file name or process argument.
function codePosition(stack) {
  if (typeof stack !== 'string') return '';
  const match = stack.slice(0, 4096).match(/(?:\.c?js|\.tsx?):(\d{1,7}):(\d{1,8})\)?\s*$/m);
  return match ? match[1] + ':' + match[2] : '';
}
function entry(time, version, source, reason, location) {
  return {
    time, version: typeof version === 'string' && /^\d{1,5}(\.\d{1,5}){1,3}$/.test(version) ? version : '',
    source: sources.has(source) ? source : 'unknown', reason: reasons.has(reason) ? reason : 'unknown',
    location: typeof location === 'string' && /^\d{1,7}:\d{1,8}$/.test(location) ? location : '',
  };
}

function diagnostics(userData, version) {
  const directory = path.join(userData, 'Recovery');
  const file = path.join(directory, 'diagnostics.jsonl');
  // Best effort, bounded and synchronous so a fatal exception can be logged before exit.
  return (source, reason, stack) => {
    let temporary;
    try {
      if (!privateDirectory(directory, Boolean(source))) return;
      const now = Date.now();
      const records = [];
      let stat;
      try { stat = fs.lstatSync(file); } catch (error) { if (error.code !== 'ENOENT') return; }
      if (stat && (!stat.isFile() || stat.nlink !== 1)) return;
      if (stat && stat.size <= 32768) {
        for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
          if (!line) continue;
          try {
            const r = JSON.parse(line);
            if (Number.isSafeInteger(r.time) && r.time <= now && r.time > now-retention) {
              records.push(entry(r.time, r.version, r.source, r.reason, r.location));
            }
          } catch { /* Ignore an incomplete record. */ }
        }
      }
      if (source) records.push(entry(now, version, source, reason, codePosition(stack)));
      if (!records.length) { if (stat) fs.unlinkSync(file); return; }
      temporary = path.join(directory, '.report-' + randomUUID() + '.tmp');
      fs.writeFileSync(temporary, records.slice(-64).map(r => JSON.stringify(r)+'\n').join(''), {flag:'wx',mode:0o600});
      fs.renameSync(temporary, file);
    } catch {
      if (temporary) try { fs.unlinkSync(temporary); } catch { /* Never prevent startup, editing or shutdown. */ }
    }
  };
}
module.exports = { diagnostics };
