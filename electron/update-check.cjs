'use strict';
const { createPublicKey, verify } = require('node:crypto');

const MAX_RESPONSE_BYTES = 128 * 1024;
const MAX_PAYLOAD_BYTES = 64 * 1024;
const TIMEOUT_MS = 8000;

function invalid() { throw new Error('업데이트 정보를 확인할 수 없습니다.'); }
function versionParts(value, system = false) {
  if (typeof value !== 'string' || !(system ? /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5}))?$/
    : /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/).test(value)) invalid();
  const parts = value.split('.').map(Number);
  return parts.length === 2 ? [...parts, 0] : parts;
}
function compareVersions(a, b, system = false) {
  const left = versionParts(a, system), right = versionParts(b, system);
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return Math.sign(left[i] - right[i]);
  return 0;
}
function decodeBase64(value, maxBytes) {
  if (typeof value !== 'string' || value.length > Math.ceil(maxBytes / 3) * 4 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) invalid();
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > maxBytes || bytes.toString('base64') !== value) invalid();
  return bytes;
}

function verifyFeed(text, config) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_RESPONSE_BYTES) invalid();
  const feedURL = new URL(config.feedURL);
  if (feedURL.protocol !== 'https:' || feedURL.username || feedURL.password || feedURL.search || feedURL.hash ||
      !/^\/updates\/(?:(?:arm64|x86_64)\/)?stable\.json$/.test(feedURL.pathname)) invalid();
  const envelope = JSON.parse(text);
  const payload = decodeBase64(envelope.payload, MAX_PAYLOAD_BYTES);
  const signature = decodeBase64(envelope.signature, 64);
  const rawKey = decodeBase64(config.publicKey, 32);
  if (signature.length !== 64 || rawKey.length !== 32) invalid();
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: rawKey.toString('base64url') }, format: 'jwk' });
  if (!verify(null, payload, key, signature)) invalid();
  const release = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload));
  if (release?.schema !== 1) invalid();
  versionParts(release.version);
  versionParts(release.minimumSystemVersion, true);
  if (!Array.isArray(release.supportedVersions) || release.supportedVersions.length < 1 || release.supportedVersions.length > 2000 ||
      new Set(release.supportedVersions).size !== release.supportedVersions.length ||
      release.supportedVersions.some(version => compareVersions(version, release.version) >= 0)) invalid();
  const artifact = release.artifact;
  const expectedURL = new URL(`${release.version}/payload.zip`, feedURL).href;
  if (!artifact || artifact.url !== expectedURL || !Number.isSafeInteger(artifact.size) || artifact.size < 1 ||
      artifact.size > 2 * 1024 * 1024 * 1024 || typeof artifact.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(artifact.sha256)) invalid();
  if (!Array.isArray(release.history) || release.history.length < 1 || release.history.length > 100) invalid();
  const versions = new Set();
  for (const item of release.history) {
    if (!item || compareVersions(item.version, release.version) > 0 || versions.has(item.version) ||
        (item.date != null && typeof item.date !== 'string') ||
        !Array.isArray(item.notes) || item.notes.length < 1 || item.notes.length > 20 ||
        item.notes.some(note => typeof note !== 'string' || !note.trim() || note.length > 1000 || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(note))) invalid();
    versions.add(item.version);
  }
  if (!versions.has(release.version)) invalid();
  return release;
}

async function fetchFeed(config, fetchImpl) {
  const controller = new AbortController();
  let reader, timer;
  async function read() {
    const url = config.feedURL;
    const response = await fetchImpl(url, { signal: controller.signal, redirect: 'error', cache: 'no-store', credentials: 'omit' });
    if (controller.signal.aborted) {
      void response.body?.cancel().catch(() => {});
      invalid();
    }
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) invalid();
    reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (controller.signal.aborted) invalid();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) invalid();
      chunks.push(Buffer.from(value));
    }
    return verifyFeed(Buffer.concat(chunks).toString('utf8'), config);
  }
  // Release the shared check even if the transport ignores AbortSignal.
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('업데이트 확인 시간이 초과되었습니다.')), TIMEOUT_MS);
  });
  try { return await Promise.race([read(), deadline]); }
  finally {
    clearTimeout(timer);
    controller.abort();
    void reader?.cancel().catch(() => {});
  }
}

// 0.8.6+: each CPU type has its own feed and payload (/updates/arm64/, /updates/x86_64/). The shared
// /updates/stable.json stays for updaters 1.1.0 and older, which cannot choose a CPU type.
function channelConfig(config, arch = process.arch) {
  return { ...config, feedURL: new URL(`${arch === 'arm64' ? 'arm64' : 'x86_64'}/stable.json`, config.feedURL).href };
}

// Newest first. `topics` is optional and runs parallel to `notes`. A malformed list only loses its headings:
// rejecting the feed here would hide the update itself.
function updateEntries(release, currentVersion) {
  return release.history.filter(item => compareVersions(item.version, currentVersion) > 0)
    .sort((a, b) => compareVersions(b.version, a.version))
    .map(({ version, date, notes, topics }) => ({ version, date: date ?? undefined, notes,
      topics: Array.isArray(topics) && topics.length === notes.length &&
        topics.every(topic => typeof topic === 'string' && topic.trim() && topic.length <= 20) ? topics : undefined }));
}
// The plain text is for the native alert, which main uses only when the document window cannot show its own.
function updateDetail(entries, release, currentVersion) {
  const notes = entries.flatMap(item => item.notes.map(note => `${item.version} · ${note}`));
  const brief = notes.slice(0, 6).map(note => `• ${note}`).join('\n').slice(0, 1500);
  return `${currentVersion} → ${release.version}\n\n${brief}${notes.length > 6 ? '\n\n전체 변경 내용은 업데이트 창에서 확인할 수 있습니다.' : ''}`;
}

function createStartupUpdateCheck({ config, currentVersion, systemVersion, fetchImpl = fetch,
  showMessageBox, openUpdater, quit, isActive: active, windowId = () => undefined, loadPostponed = async () => undefined, savePostponed = async () => {} }) {
  let checked = false;
  let pending;
  const showResult = (message, detail, type = 'info') => showMessageBox({ type, title: '재글 업데이트',
    message, detail, buttons: ['확인'], defaultId: 0, cancelId: 0, noLink: true });
  async function check(request) {
    const isActive = () => request.owner === windowId() && active();
    try {
      const release = await fetchFeed(config, fetchImpl);
      if (!isActive()) return;
      const comparison = compareVersions(release.version, currentVersion);
      if (comparison <= 0) {
        if (request.manual) await showResult(comparison === 0
          ? '최신 버전의 재글을 사용하고 있습니다.'
          : '설치된 재글이 서버에서 제공하는 버전보다 최신입니다.',
        `설치된 버전: ${currentVersion}\n서버 최신 버전: ${release.version}`);
        return;
      }
      if (compareVersions(systemVersion, release.minimumSystemVersion, true) < 0) {
        if (request.manual) await showResult(`이 업데이트에는 macOS ${release.minimumSystemVersion} 이상이 필요합니다.`,
          `현재 macOS: ${systemVersion}\n재글 ${release.version}을 설치하려면 macOS를 먼저 업데이트해 주세요.`);
        return;
      }
      if (!release.supportedVersions.includes(currentVersion)) {
        if (request.manual) await showResult('현재 버전에서는 바로 업데이트할 수 없습니다.',
          `${currentVersion} → ${release.version}\n최신 전체 설치본으로 설치해 주세요.`);
        return;
      }
      // '나중에' postpones that version until a newer one appears; only the menu asks again.
      const postponed = request.manual ? undefined : await loadPostponed().catch(() => undefined);
      if (!isActive() || (!request.manual && postponed === release.version)) return;
      const entries = updateEntries(release, currentVersion);
      const choice = await showMessageBox({ type: 'info', title: '재글 업데이트',
        update: { version: release.version, currentVersion, entries },
        message: `재글 ${release.version} 업데이트가 있습니다.`, detail: updateDetail(entries, release, currentVersion),
        buttons: ['업데이트', '나중에'], defaultId: 1, cancelId: 1, noLink: true });
      // A closed window cannot approve or postpone an update for its successor.
      if (!choice) return;
      if (choice.response !== 0) {
        // The prompt has closed. Clicks during the write need their own result.
        request.manual = false;
        await savePostponed(release.version).catch(() => {});
        if (request.manual && isActive()) return check(request);
        return;
      }
      if (!isActive()) return;
      try {
        const error = await openUpdater();
        if (error) throw new Error(error);
      } catch (error) {
        if (error?.code === 'UPDATE_CANCELED') return;
        if (isActive()) await showMessageBox({ type: 'warning', title: '재글 업데이트',
          message: '업데이트를 시작하지 못했습니다. 문서 편집은 계속할 수 있습니다.',
          detail: 'GitHub의 재글 릴리스 페이지에서 직접 내려받아 주세요.', buttons: ['계속 편집'], noLink: true });
        return;
      }
      // Preparation never launches the updater. Normal Quit retains save/discard/cancel;
      // main schedules the updater only from will-quit, after all close guards succeed.
      if (isActive()) quit();
    } catch {
      // Automatic failures stay silent; even a failed native dialog must not reject a void caller.
      if (request.manual && isActive()) {
        try {
          await showResult('업데이트 정보를 확인하지 못했습니다.',
            '인터넷 연결이나 업데이트 정보 검증에 문제가 있습니다. 잠시 후 다시 시도해 주세요. 문서 편집은 계속할 수 있습니다.', 'warning');
        } catch { /* The window may have closed while showing the result. */ }
      }
    }
  }
  return function checkUpdate({ manual = false, periodic = false } = {}) {
    if (!manual && !periodic) {
      if (checked) return pending?.promise;
      checked = true;
    }
    // Only clicks in the same window can join its pending check. A late
    // dialog from a closed window cannot satisfy or clear its successor.
    const owner = windowId();
    if (!pending || pending.owner !== owner) {
      const request = { owner, manual };
      pending = request;
      request.promise = check(request).finally(() => { if (pending === request) pending = undefined; });
    } else if (manual) pending.manual = true;
    return pending.promise;
  };
}

module.exports = { verifyFeed, channelConfig, createStartupUpdateCheck };
