'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const APP_ENTRY = 'https://jaegeul.local/index.html';
const STUDIO_ORIGIN = 'https://studio.jaegeul.local';
const fonts = new Set(require('./webfonts.json'));
const { hancomFontCatalog, readHancomFace, readAppFile } = require('./hancom-fonts.cjs');
const HOST_FACE_LIMIT = 64 * 1024 * 1024; // local 한글 app fonts reach 45 MB (함초롬); remote web fonts stay at 10 MB
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.hwpx': 'application/octet-stream' };
function createPrivateHttpsHandler(distDirectory, fetch) {
  return async request => {
    try {
      if (request.method !== 'GET') return new Response('method not allowed', { status: 405 });
      const url = new URL(request.url);
      if (fonts.has(url.href)) {
        const response = await fetch(url.href, { bypassCustomProtocolHandlers: true, redirect: 'error', signal: AbortSignal.timeout(15000) });
        if (!response.ok || Number(response.headers.get('content-length')) > 10 * 1024 * 1024 || !response.body) {
          await response.body?.cancel();
          return new Response('font unavailable', { status: 502 });
        }
        const reader = response.body.getReader(), chunks = [];
        let length = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.byteLength;
            if (length > 10 * 1024 * 1024) {
              await reader.cancel();
              return new Response('invalid font', { status: 502 });
            }
            chunks.push(value);
          }
        } finally { reader.releaseLock(); }
        const bytes = Buffer.concat(chunks, length);
        const magic = Buffer.from(bytes.subarray(0, 4)).toString('latin1');
        if (bytes.length > 10 * 1024 * 1024 || !['wOFF', 'wOF2', 'OTTO', '\x00\x01\x00\x00'].includes(magic)) return new Response('invalid font', { status: 502 });
        return new Response(bytes, { headers: { 'content-type': MIME[path.extname(url.pathname)], 'access-control-allow-origin': STUDIO_ORIGIN } });
      }
      // 재글 0.7.1: fonts of the installed 한글 app, read-only, for the studio document area only.
      if (url.origin === STUDIO_ORIGIN && url.pathname.startsWith('/__host-fonts/') && !url.username && !url.password) {
        if (url.pathname === '/__host-fonts/catalog.json') {
          return new Response(JSON.stringify(await hancomFontCatalog()), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
        }
        const face = /^\/__host-fonts\/face\/([0-9a-f]{24})$/.exec(url.pathname);
        if (!face) return new Response('not found', { status: 404 });
        try {
          const { bytes, faceIndex } = await readHancomFace(face[1], url.searchParams.get('revision') ?? '');
          if (bytes.length > HOST_FACE_LIMIT) return new Response('font too large', { status: 413 });
          return new Response(bytes, { headers: { 'content-type': 'font/ttf', 'x-face-index': String(faceIndex), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
        } catch { return new Response('font unavailable', { status: 404 }); }
      }
      const root = url.origin === 'https://jaegeul.local' ? distDirectory : url.origin === STUDIO_ORIGIN ? path.join(distDirectory, 'rhwp-studio') : null;
      if (!root || url.username || url.password) return new Response('blocked', { status: 403 });
      let file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
      if (file !== root && !file.startsWith(root + path.sep)) return new Response('blocked', { status: 403 });
      // A missing NAME.ttf may be stored as NAME.ttf.zst; readAppFile still reports ENOENT when neither exists.
      if ((await fs.stat(file).catch(() => null))?.isDirectory()) file = path.join(file, 'index.html');
      return new Response(await readAppFile(file), { headers: { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'x-content-type-options': 'nosniff' } });
    } catch (error) { return new Response('resource unavailable', { status: error.code === 'ENOENT' ? 404 : 502 }); }
  };
}
function isPrintSurfaceUrl(value) { try { return new URL(value).href === STUDIO_ORIGIN + '/print.html'; } catch { return false; } }
function allowsStudioPermission(permission, requestingUrl, active) {
  if (!active || !['clipboard-read', 'clipboard-sanitized-write', 'deprecated-sync-clipboard-read'].includes(permission)) return false;
  try {
    const url = new URL(requestingUrl);
    return url.origin === STUDIO_ORIGIN && ['/', '/index.html'].includes(url.pathname) && !url.username && !url.password;
  } catch { return false; }
}
module.exports = { APP_ENTRY, STUDIO_ORIGIN, createPrivateHttpsHandler, isPrintSurfaceUrl, allowsStudioPermission };
