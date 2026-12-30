'use strict';

const MAX_FILE_BYTES = 32 * 1024 * 1024;

function validateBytes(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_FILE_BYTES) {
    throw new Error('문서는 0바이트보다 크고 32MB 이하여야 합니다.');
  }
  for (const byte of value) {
    if (!Number.isInteger(byte) || byte < 0 || byte > 255) {
      throw new Error('문서 데이터가 올바르지 않습니다.');
    }
  }
  return Buffer.from(value);
}

function safeSuggestedName(value) {
  const name = typeof value === 'string'
    ? value.split(/[\\/]/).pop().replace(/[\u0000-\u001f:]/g, '')
    : '';
  if (!name || name === '.' || name === '..') return '새 문서.hwpx';
  // Truncate only the stem, keeping the format and any generated copy label.
  const extension = name.match(/\.hwpx$/i)?.[0] ?? '';
  const stem = name.slice(0, name.length - extension.length);
  const label = stem.match(/ \((?:복구본|보정 사본|암호 없는 사본|HWP 변환|(?:DOCX|PDF) 가져오기)\)$/)?.[0] ?? '';
  const prefix = stem.slice(0, Math.min(stem.length, 180) - label.length).replace(/[\ud800-\udbff]$/, '');
  return prefix + label + (extension || '.hwpx');
}

function isTrustedUrl(candidate, entry) {
  try {
    const url = new URL(candidate);
    const expected = new URL(entry);
    url.hash = '';
    expected.hash = '';
    return url.href === expected.href;
  } catch {
    return false;
  }
}

function validateEditAction(action) {
  if (!['cut', 'copy', 'paste'].includes(action)) throw new Error('허용되지 않은 편집 명령입니다.');
  return action;
}

function resolveSaveTarget(options, authorizedPaths) {
  // Old bridge callers keep their dialog behavior until renderer integration.
  if (options === undefined) return null;
  if (!options || typeof options !== 'object' || !['save', 'saveAs'].includes(options.mode)) {
    throw new Error('저장 방식이 올바르지 않습니다.');
  }
  if (options.mode === 'saveAs') return null;
  if (options.path === undefined) return null;
  if (typeof options.path !== 'string' || !authorizedPaths.has(options.path)) {
    throw new Error('사용자가 파일 대화상자에서 선택한 경로에만 저장할 수 있습니다.');
  }
  return options.path;
}

module.exports = { MAX_FILE_BYTES, validateBytes, safeSuggestedName, isTrustedUrl, validateEditAction, resolveSaveTarget };
