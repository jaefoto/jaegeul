'use strict';
const fs = require('node:fs/promises');
const { accessSync, chmodSync, lstatSync, renameSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');

const execFile = require('node:util').promisify(require('node:child_process').execFile);

const publishing = new Set();
const busy = () => new Error('다른 창에서 저장 중이거나 파일이 잠겨 있습니다. 잠시 뒤 다시 시도해 주세요.');
// Darwin's open(2) takes an advisory flock with O_EXLOCK (sys/fcntl.h).
// Bound retries for short-lived readers. Hold the lock through validation and rename.
async function lockExisting(filePath, target, attempt = 0) {
  if (process.platform !== 'darwin') return;
  const O_EXLOCK = 0x20;
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | O_EXLOCK;
  let handle;
  try {
    handle = await fs.open(filePath, flags);
  } catch (error) {
    if (['EAGAIN', 'EWOULDBLOCK', 'EBUSY'].includes(error.code)) {
      if (attempt >= 2) throw busy();
      await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
      return lockExisting(filePath, target, attempt + 1);
    }
    if (['ENOENT', 'ELOOP', 'ENOTDIR'].includes(error.code)) {
      throw new Error('원본 파일이 이동했거나 변경되었습니다. 다른 이름으로 저장해 주세요.');
    }
    // Some network volumes cannot lock, and a writable file may be write-only.
    if (['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EINVAL', 'EACCES', 'ENOLCK', 'EPERM'].includes(error.code)) return;
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (stat.dev !== target.dev || stat.ino !== target.ino) throw busy();
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

// On macOS an extended attribute can hide the '+' marker even when an ACL
// exists. -e lists the entries on separate lines and -q quotes filename controls.
async function needsAclCopy(filePath) {
  try {
    const { stdout } = await execFile('/bin/ls', ['-ldeqn', filePath]);
    return stdout.trimEnd().includes('\n');
  } catch { return true; } // Preserve permissions if the volume cannot report them.
}

// An APFS clone retains creation time and Finder tags but can omit ACLs.
async function stageDocument(filePath, temporary, bytes) {
  const source = await fs.lstat(filePath).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (source && !source.isFile()) throw new Error('저장 대상이 변경되었습니다. 다른 이름으로 저장해 주세요.');
  if (source) await fs.access(filePath, fs.constants.W_OK);
  let copied = false;
  if (source && process.platform === 'darwin') {
    let cloned = false;
    try {
      try {
        await execFile('/bin/cp', ['-cp', filePath, temporary]);
        await fs.chmod(temporary, 0o600);
        cloned = true;
      } catch {
        await fs.rm(temporary, { force: true });
      }
      if (!cloned || await needsAclCopy(filePath)) {
        try {
          await execFile('/bin/cp', ['-p', filePath, temporary]);
        } catch (error) {
          if (!cloned) throw error;
          // Retry on the same clone to keep its creation time.
          await execFile('/bin/cp', ['-p', filePath, temporary]);
        }
      }
      copied = true;
    } catch {
      // Metadata support is optional. Never publish a partial copy.
      await fs.rm(temporary, { force: true });
    }
  }
  const flag = copied ? fs.constants.O_WRONLY | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW : 'wx';
  await fs.writeFile(temporary, bytes, { flag, mode: 0o600, flush: true });
  if (source && !copied) await fs.chmod(temporary, source.mode & 0o777).catch(() => {});
}

// Permissions may change without changing the document's contents or mtime.
// Do not yield after the renderer and destination have been validated.
function refreshPermissions(filePath, temporary, target) {
  const current = lstatSync(filePath);
  // A writer that does not take our advisory lock can edit the same inode
  // while the final alias check is pending. Metadata-only changes are fine.
  if (current.dev !== target.dev || current.ino !== target.ino || !current.isFile() ||
      current.size !== target.size || current.mtimeMs !== target.mtimeMs) {
    throw new Error('저장 대상이 변경되었습니다. 다른 이름으로 저장해 주세요.');
  }
  accessSync(filePath, fs.constants.W_OK);
  const staged = lstatSync(temporary);
  if (!staged.isFile()) throw new Error('저장 중 임시 파일이 변경되었습니다.');
  const mode = current.mode & 0o777;
  if ((staged.mode & 0o777) !== mode) {
    try { chmodSync(temporary, mode); } catch { /* Some shares do not support chmod. */ }
    // A new ACL may be the only thing permitting writes now. Keep the original
    // if chmod alone would lock the user out. A retry stages the updated ACL.
    accessSync(temporary, fs.constants.W_OK);
  }
  return current;
}

// Publish an entirely new file without replacing anything that appeared after
// the last check. The two names exist only until the temporary name is removed.
async function publishNew(temporary, filePath, beforeReplace) {
  try {
    await fs.link(temporary, filePath);
  } catch (error) {
    const conflict = new Error('선택한 위치에 파일이 이미 있습니다. 다른 이름으로 저장해 주세요.');
    if (error.code === 'EEXIST') throw conflict;
    if (!['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EINVAL', 'EACCES', 'EMLINK'].includes(error.code)) throw error;
    // FAT and some network shares cannot create hard links. Check the
    // destination and renderer again immediately before the ordinary rename.
    if (beforeReplace) await beforeReplace(undefined);
    const current = await fs.lstat(filePath).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (current) throw conflict;
    // Avoid another event-loop turn between the last lookup and publication.
    return renameSync(temporary, filePath);
  }
  // The complete file is already visible. A disconnect must not turn a
  // successful publication into a failure, even if the temporary name remains.
  await fs.unlink(temporary).catch(() => {});
}

// The directory entry survives atomic replacement even though its inode
// changes. A new file and an alias of its parent also share this key.
async function entryKey(filePath) {
  const parent = await fs.stat(path.dirname(filePath));
  const name = path.basename(filePath);
  return parent.dev + ':' + parent.ino + ':' + (process.platform === 'darwin' ? name.normalize('NFC') : name);
}

// Recovery can be discarded synchronously while the bytes are still being written.
async function atomicWrite(filePath, bytes, canCommit, beforeReplace, { document = !canCommit, recheckContent = false } = {}) {
  const temporary = path.join(path.dirname(filePath), `.hancraft-${randomUUID()}.tmp`);
  let published = false, failure, lock, key;
  try {
    if (document) await stageDocument(filePath, temporary, bytes);
    else await fs.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600, flush: true });
    const target = await fs.lstat(filePath).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (document && target && !target.isFile()) {
      throw new Error('저장 대상이 변경되었습니다. 다른 이름으로 저장해 주세요.');
    }
    if (document) {
      if (target) await fs.access(filePath, fs.constants.W_OK);
      const identity = target ? target.dev + ':' + target.ino : await entryKey(filePath);
      if (publishing.has(identity)) throw busy();
      publishing.add(identity);
      key = identity;
      if (target) lock = await lockExisting(filePath, target);
    }
    if (beforeReplace) await beforeReplace(target, lock);
    if (document && target) {
      const current = refreshPermissions(filePath, temporary, target);
      // A sync tool can restore mtime after writing. Recheck readable content
      // or reject changes to an unreadable destination before publishing.
      if (recheckContent && current.ctimeMs !== target.ctimeMs) {
        await beforeReplace(current, lock);
        if (refreshPermissions(filePath, temporary, current).ctimeMs !== current.ctimeMs) {
          throw new Error('저장 대상이 변경되었습니다. 다른 이름으로 저장해 주세요.');
        }
      }
    }
    if (document && !target && !canCommit) await publishNew(temporary, filePath, beforeReplace);
    else if (!canCommit) await fs.rename(temporary, filePath);
    // No yield between checking the document identity and publishing its complete snapshot.
    else if (canCommit(temporary)) renameSync(temporary, filePath);
    else return;
    published = true;
  } catch (error) {
    failure = document && ['EACCES', 'EPERM', 'EBUSY'].includes(error.code)
      ? Object.assign(new Error('파일이 사용 중이거나 잠겨 있습니다. 쓰기 권한과 잠금 상태를 확인한 뒤 다시 시도해 주세요.', { cause: error }), { code: error.code })
      : error;
    throw failure;
  } finally {
    if (lock) await lock.close().catch(() => {});
    if (key) publishing.delete(key);
    if (!published) {
      try { await fs.rm(temporary, { force: true }); }
      catch (cleanup) {
        if (!failure) throw cleanup;
        const message = failure.message + ' 임시 파일도 지우지 못했습니다. ' + cleanup.message;
        throw Object.assign(new AggregateError([failure, cleanup], message), { code: failure.code });
      }
    }
  }
}
module.exports = { atomicWrite, entryKey };
