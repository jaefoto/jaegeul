'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execute = promisify(execFile);
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
let installedFonts;
// CSS generic families are fallback instructions, not installed public families.
const genericFamilies = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong']);

function parseInstalledFonts(json) {
  if (typeof json !== 'string' || Buffer.byteLength(json, 'utf8') > MAX_OUTPUT_BYTES) {
    throw new Error('설치된 글꼴 정보가 올바르지 않습니다.');
  }
  const catalog = JSON.parse(json);
  if (!catalog || !Array.isArray(catalog.SPFontsDataType)) {
    throw new Error('설치된 글꼴 목록이 없습니다.');
  }
  const families = new Set();
  for (const file of catalog.SPFontsDataType) {
    if (!file || file.enabled === 'no' || file.valid === 'no' || !Array.isArray(file.typefaces)) continue;
    for (const face of file.typefaces) {
      if (!face || face.enabled === 'no' || face.valid === 'no' || typeof face.family !== 'string') continue;
      const family = face.family.trim().normalize('NFC');
      if (!family || family.length > 256 || /[\u0000-\u001f\u007f]/.test(family)) continue;
      if (family.startsWith('.') || genericFamilies.has(family.toLowerCase())) continue;
      families.add(family);
    }
  }
  if (!families.size) throw new Error('사용 가능한 설치 글꼴을 찾지 못했습니다.');
  return [...families].sort((a, b) => a.localeCompare(b, 'ko'));
}

function getInstalledFonts() {
  if (process.platform !== 'darwin') return Promise.reject(new Error('이 플랫폼의 글꼴 조회는 지원하지 않습니다.'));
  if (!installedFonts) {
    // Fixed native command only: no renderer input, shell, font-file loading, or developer tools.
    installedFonts = execute('/usr/sbin/system_profiler', ['SPFontsDataType', '-json', '-timeout', '60'], {
      encoding: 'utf8', timeout: 65_000, maxBuffer: MAX_OUTPUT_BYTES,
    }).then(({ stdout }) => parseInstalledFonts(stdout)).catch(error => {
      installedFonts = undefined;
      throw new Error('설치된 글꼴 목록을 읽지 못했습니다.', { cause: error });
    });
  }
  // Keep the session cache private even when an IPC caller changes its returned array.
  return installedFonts.then(families => [...families]);
}

module.exports = { getInstalledFonts, parseInstalledFonts };
