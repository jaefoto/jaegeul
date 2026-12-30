// Launch a packaged app with a throwaway profile and prove the bundled 함초롬 fonts (stored as .ttf.zst
// since 0.8.6) reach both the renderer and the main-process font catalog as the official bytes.
// Usage: HANCRAFT_TEST_EXECUTABLE=".../재글.app/Contents/MacOS/재글" node scripts/verify-packaged-fonts.mjs [REPORT.json]
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const executablePath = process.env.HANCRAFT_TEST_EXECUTABLE;
assert.ok(executablePath, 'HANCRAFT_TEST_EXECUTABLE is required');
const official = JSON.parse(await readFile(path.join(root, 'public/fonts/hamchorom/manifest.json'), 'utf8')).files;
const profile = await mkdtemp(path.join(os.tmpdir(), 'jaegeul-fonts-'));
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], env, timeout: 180000 }); // Rosetta translates an Intel app on its first launch
try {
  const page = await app.firstWindow();
  await page.waitForLoadState('load');
  const arch = await app.evaluate(() => process.arch);
  const renderer = await page.evaluate(async files => Promise.all(files.map(async file => {
    const bytes = await (await fetch(`/fonts/hamchorom/${file}`)).arrayBuffer();
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
  })), official.map(font => font.file));
  assert.deepEqual(renderer, official.map(font => font.sha256), 'Renderer font bytes differ from the official files');
  const loaded = await page.evaluate(async () => {
    const faces = [];
    for (const family of ['함초롬바탕', '함초롬돋움']) for (const weight of [400, 700])
      faces.push(...(await document.fonts.load(`${weight} 16px "${family}"`, '가')).map(face => `${face.family}/${face.weight}/${face.status}`));
    return faces;
  });
  assert.ok(loaded.length >= 4 && loaded.every(face => face.endsWith('/loaded')), JSON.stringify(loaded));
  const main = await app.evaluate(async (_electron, manifest) => {
    const { createHash } = process.mainModule.require('node:crypto');
    const path = process.mainModule.require('node:path');
    const fonts = process.mainModule.require('./hancom-fonts.cjs');
    const directory = path.join(path.dirname(process.mainModule.filename), '../dist/fonts/hamchorom');
    const fs = process.mainModule.require('node:fs');
    // 0.9.5+ builds must ship exactly the metadata parsed from the restored official files.
    const generated = {}, sha256 = [];
    for (const font of manifest) {
      const bytes = await fonts.readAppFile(path.join(directory, font.file));
      sha256.push(createHash('sha256').update(bytes).digest('hex'));
      if (fonts.bundledFontEntry) generated[font.file] = await fonts.bundledFontEntry(font, bytes);
    }
    const index = fonts.bundledFontEntry ? JSON.parse(fs.readFileSync(path.join(directory, 'catalog-v1.json'), 'utf8')) : null;
    return { listing: fs.readdirSync(directory).sort(), sha256, generated, index };
  }, official);
  if (Object.keys(main.generated).length) assert.deepEqual(main.index, main.generated, 'Packaged font metadata differs from the official files');
  assert.deepEqual(main.sha256, official.map(font => font.sha256), 'Main-process font bytes differ from the official files');
  assert.ok(official.every(font => main.listing.includes(`${font.file}.zst`) && !main.listing.includes(font.file)), 'Package must hold only .ttf.zst fonts');
  const report = { passed: true, executablePath, arch, fonts: official.map(font => font.file), rendererSha256Match: true, mainSha256Match: true, indexedFaces: Object.keys(main.generated).length, loaded, listing: main.listing };
  if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} finally {
  await app.close();
  await rm(profile, { recursive: true, force: true });
}
