'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isUint8Array } = require('node:util').types;
const { isCompleteHwpx } = require('./hwpx-check.cjs');
const { atomicWrite } = require('./atomic-write.cjs');
const { MAX_FILE_BYTES } = require('./security.cjs');

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const validId = id => typeof id === 'string' && uuid.test(id);
const digest = bytes => createHash('sha256').update(bytes).digest();
// A UTF-16 limit may split a supplementary character between its two code units.
function titlePrefix(name) {
  // Keep the marker recognizable when a recovered draft is recovered again.
  const suffix = name.length > 180 && name.endsWith(' (복구본).hwpx') ? ' (복구본).hwpx' : '';
  return name.slice(0, 180 - suffix.length).replace(/[\ud800-\udbff]$/, '').trimEnd() + suffix;
}
const cleanName = name => typeof name === 'string' && name.length <= 4096
  ? titlePrefix(name.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim())
  : '';
function isDocument(bytes) {
  if (!isUint8Array(bytes) || bytes.length < 22 || bytes.length > MAX_FILE_BYTES) return false;
  const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (zip.readUInt32LE(0) !== 0x04034b50) return false;
  // A ZIP end record needs all 22 bytes plus its declared comment. The
  // signature can also occur inside that comment, so check earlier matches.
  const first = Math.max(4, zip.length - 22 - 0xffff);
  for (let end = zip.length - 22; end >= first; end--) {
    if (zip.readUInt32LE(end) === 0x06054b50 && end + 22 + zip.readUInt16LE(end + 20) === zip.length) return true;
  }
  return false;
}

function privateDirectory(directory, create) {
  if (create) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  let stat;
  try { stat = fs.lstatSync(directory); }
  catch (error) { if (error.code === 'ENOENT' && !create) return false; throw error; }
  if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) {
    throw new Error('복구본 폴더를 사용할 수 없습니다.');
  }
  if (stat.mode & 0o077) fs.chmodSync(directory, 0o700);
  return true;
}

// Metadata and payload are one unit, so a killed writer cannot mix names and documents.
function encode(id, name, bytes) {
  const title = cleanName(name);
  if (!title || !isCompleteHwpx(bytes)) throw new Error('저장할 복구본을 확인해 주세요.');
  const header = Buffer.from(JSON.stringify({ id, name: title, time: Date.now() }) + '\n');
  const record = Buffer.concat([Buffer.alloc(32), header, bytes]);
  digest(record.subarray(32)).copy(record);
  return record;
}

// Recovery writers replace the whole file. Identify the inode that was actually
// listed/read, including its size and modification time in case of inode reuse.
const versionOf = stat => stat && [stat.dev, stat.ino, stat.size, stat.mtimeMs].join(':');
const currentVersion = target => versionOf(fs.lstatSync(target, { throwIfNoEntry: false }));

async function decode(file, id) {
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (stat.isDirectory()) {
      throw Object.assign(new Error('복구본 경로가 폴더입니다.'), { code: 'EISDIR' });
    }
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE_BYTES + 2048 || stat.size < 64) {
      throw new Error('복구본을 읽을 수 없습니다.');
    }
    const record = await handle.readFile();
    const end = record.indexOf(10, 32);
    if (end < 33 || end > 2048 || !record.subarray(0, 32).equals(digest(record.subarray(32)))) {
      throw new Error('복구본이 손상되었습니다.');
    }
    const meta = JSON.parse(record.toString('utf8', 32, end));
    // Repair only the 180-unit boundary used by older writers, after checking the original digest.
    if (typeof meta.name === 'string' && meta.name.length === 180) meta.name = titlePrefix(meta.name);
    const bytes = record.subarray(end + 1);
    if (meta.id !== id || !meta.name || meta.name !== cleanName(meta.name) || !Number.isSafeInteger(meta.time) ||
        meta.time < 0 || meta.time > 8.64e15 || !isDocument(bytes)) throw new Error('복구본이 올바르지 않습니다.');
    return { info: { id, name: meta.name, time: meta.time, broken: false }, bytes, version: versionOf(stat) };
  } finally { await handle.close(); }
}

// A filesystem failure says nothing about the integrity of a draft. Retry
// transient failures once, including the initial lookup of the file version.
const transientErrors = new Set(['EIO', 'EAGAIN', 'EINTR', 'EBUSY', 'ESTALE', 'ETIMEDOUT', 'EMFILE', 'ENFILE']);
async function retryRead(operation) {
  try { return await operation(); }
  catch (error) {
    if (!transientErrors.has(error.code)) throw error;
    await new Promise(resolve => setTimeout(resolve, 25));
    return operation();
  }
}
async function inspectDraft(target, id) {
  let version;
  try {
    return await retryRead(() => {
      version = currentVersion(target);
      return decode(target, id);
    });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    // A link rejected by O_NOFOLLOW is an invalid entry. Never offer to
    // discard a draft on an I/O error or if the failed file was replaced.
    if (error.code && error.code !== 'ELOOP') throw error;
    if (!version || currentVersion(target) !== version) return;
    return { version, info: { id, name: '손상된 복구본', time: 0, broken: true } };
  }
}

// Darwin's open(2) flock flags (sys/fcntl.h). Lock the snapshot itself so
// there are no lock files to clean up when a process is killed.
const O_SHLOCK = 0x10, O_EXLOCK = 0x20;
function lockSnapshot(target, mode) {
  try {
    return fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | mode);
  } catch (error) {
    if (['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EINVAL', 'ENOLCK'].includes(error.code)) return;
    if (['EAGAIN', 'EWOULDBLOCK', 'EBUSY'].includes(error.code)) {
      throw Object.assign(new Error('다른 창에서 이 복구본을 사용 중입니다. 해당 창을 닫은 후 다시 시도해 주세요.'),
        { code: 'RECOVERY_CONFLICT' });
    }
    throw error;
  }
}

function createRecoveryStore(userData, writeAtomic = atomicWrite, { protectActive = false } = {}) {
  const directory = path.join(userData, 'Recovery');
  const protect = protectActive && process.platform === 'darwin';
  let activeLock;
  function setLock(next) {
    const previous = activeLock;
    activeLock = next;
    if (previous !== undefined) fs.closeSync(previous);
  }
  let active = null, session = 0, pending = Promise.resolve();
  const discarded = new Set();
  const versions = new Map();
  function changed(id, version) {
    return version !== undefined && versions.has(id) && versions.get(id) !== version;
  }
  function checkVersion(id, version) {
    if (changed(id, version)) {
      throw Object.assign(new Error('다른 창에서 복구본을 변경했습니다. 문서를 다른 이름으로 저장해 주세요.'),
        { code: 'RECOVERY_CONFLICT' });
    }
  }
  function file(id) {
    if (!validId(id)) throw new Error('복구본 번호가 올바르지 않습니다.');
    return path.join(directory, id + '.draft');
  }
  function activate(id, lock) {
    setLock(lock);
    if (id !== active) session++;
    active = id;
  }
  function use(id) {
    if (id !== null && (!validId(id) || discarded.has(id))) throw new Error('이 복구본은 더 이상 편집할 수 없습니다.');
    if (id === active) return;
    let lock;
    if (protect && id !== null && privateDirectory(directory, false)) {
      // A fresh ID and a snapshot removed since read() both have no inode to lock.
      try { lock = lockSnapshot(file(id), O_SHLOCK); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    activate(id, lock);
  }
  function unlinkSnapshot(id, target, stat) {
    const own = id === active;
    if (own) setLock();
    let lock;
    try {
      if (protect && stat.isFile()) {
        try { lock = lockSnapshot(target, O_EXLOCK); }
        catch (error) {
          // Saving or closing one restored copy only releases that editor.
          // An explicit list deletion must instead report the conflict.
          if (own && error.code === 'RECOVERY_CONFLICT') return;
          throw error;
        }
        checkVersion(id, currentVersion(target));
      }
      fs.unlinkSync(target);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      if (lock !== undefined) { fs.closeSync(lock); lock = undefined; }
      if (own && protect && stat.isFile()) setLock(lockSnapshot(target, O_SHLOCK));
      throw error;
    } finally {
      if (lock !== undefined) fs.closeSync(lock);
    }
  }
  function remove(id, closing = false) {
    const target = file(id);
    // A second removal must not touch a snapshot recreated by another editor.
    if (discarded.has(id)) return;
    // Native "Don't Save" must finish before Electron is allowed to exit.
    if (privateDirectory(directory, false)) {
      const stat = fs.lstatSync(target, { throwIfNoEntry: false });
      const version = versionOf(stat);
      // Closing this session never discards another editor's newer snapshot.
      if (!closing || !changed(id, version)) {
        checkVersion(id, version);
        if (stat) unlinkSnapshot(id, target, stat);
      }
    }
    versions.delete(id);
    discarded.add(id);
    if (id === active) use(null);
  }
  async function write(id, name, bytes, previous = id) {
    const target = file(id);
    const fork = id !== previous;
    const switched = () => new Error('편집 중인 문서가 바뀌었습니다.');
    if (!validId(previous) || active !== previous || discarded.has(id)) throw switched();
    // Returning to the same ID is a new editing session too.
    const started = session;
    const current = () => active === previous && session === started && !discarded.has(id);
    const record = encode(id, name, bytes);
    const task = pending.then(async () => {
      if (!current()) {
        if (fork) throw switched();
        return;
      }
      privateDirectory(directory, true);
      let publishedVersion, stagingLock, targetLock, released = false;
      try {
        await writeAtomic(target, record, temporary => {
          // Only a superseded session may silently cancel. A storage failure
          // must reach Recovery.poll so the same revision can be retried.
          if (!current()) return false;
          if (!privateDirectory(directory, false)) throw new Error('복구본 폴더를 찾을 수 없습니다.');
          publishedVersion = currentVersion(temporary);
          const existing = currentVersion(target);
          // A conflict may fork only into a fresh ID, never over another draft.
          if (fork && existing) throw switched();
          checkVersion(id, existing);
          // Lock before rename. Keep the old lock if publication fails.
          if (protect) {
            stagingLock = lockSnapshot(temporary, O_SHLOCK);
            // Replacing the snapshot swaps its inode, which would leave another
            // window's O_SHLOCK attached to the unlinked inode. Require an
            // exclusive lock on the existing snapshot before replacing it.
            if (existing) {
              setLock();
              released = true;
              try { targetLock = lockSnapshot(target, O_EXLOCK); }
              catch (error) { if (error.code !== 'ENOENT') throw error; }
              checkVersion(id, currentVersion(target));
            }
          }
          return true;
        });
        if (current()) {
          if (!publishedVersion) throw new Error('복구본 기록을 확인할 수 없습니다.');
          activate(id, stagingLock);
          stagingLock = undefined;
          released = false;
        } else if (fork) throw switched();
      } finally {
        if (stagingLock !== undefined) fs.closeSync(stagingLock);
        if (targetLock !== undefined) fs.closeSync(targetLock);
        if (released && current()) {
          try { setLock(lockSnapshot(target, O_SHLOCK)); }
          catch { /* Keep the original write error if the file changed or vanished. */ }
        }
      }
      if (!discarded.has(id) && publishedVersion) versions.set(id, publishedVersion);
    });
    pending = task.catch(() => {});
    return task;
  }
  let listGeneration = 0;
  async function list() {
    // The renderer can abandon a list and request another before I/O settles.
    // Only the list still eligible for display may pin versions for read/remove.
    const generation = ++listGeneration;
    await pending;
    if (!privateDirectory(directory, false)) return [];
    const results = [];
    let readError;
    for (const name of await fs.promises.readdir(directory)) {
      // A killed process can leave a private, incomplete staging file. Never offer it as a draft.
      if (name.startsWith('.hancraft-') && name.endsWith('.tmp') && validId(name.slice(10, -4))) {
        const staging = path.join(directory, name);
        try {
          const stat = await fs.promises.lstat(staging);
          if (stat.isFile() && stat.mtimeMs < Date.now() - 86400000) await fs.promises.unlink(staging);
        } catch { /* Cleanup is independent of recovering completed drafts. */ }
      }
      if (!name.endsWith('.draft') || !validId(name.slice(0, -6))) continue;
      const id = name.slice(0, -6);
      if (discarded.has(id)) continue;
      let draft;
      try {
        draft = await inspectDraft(file(id), id);
      } catch (error) {
        readError = error;
        results.push({ id, name: '읽지 못한 복구본', time: 0, broken: false, unavailable: true });
        continue;
      }
      if (!draft || discarded.has(id)) continue;
      if (generation === listGeneration && active !== id) versions.set(id, draft.version);
      results.push(draft.info);
    }
    const available = results.filter(item => !discarded.has(item.id));
    // Keep other drafts accessible. If nothing can be offered, surface the
    // failure through the existing recovery-list error notification.
    if (readError && available.length && available.every(item => item.unavailable)) throw readError;
    return available.sort((a,b) => b.time - a.time);
  }
  async function read(id) {
    const target = file(id);
    await pending;
    if (!privateDirectory(directory, false)) throw new Error('복구본이 없습니다.');
    const { bytes, version } = await retryRead(() => decode(target, id));
    if (discarded.has(id)) throw new Error('이미 삭제된 복구본입니다.');
    checkVersion(id, version);
    if (active !== id) versions.set(id, version);
    return new Uint8Array(bytes);
  }
  return { list, read, use, remove, write, current: () => active,
    discardCurrent() { if (active !== null) remove(active, true); } };
}
module.exports = { createRecoveryStore, privateDirectory };
