import { mkdir, mkdtemp, copyFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';

// 재글 로고: 띠 세 개를 접어 만든 ㅈ. 2026-12-30 사용자가 시안 네 개 중에서 골랐다.
// 같은 날 사용자 요청으로 바탕을 보라에서 하늘색으로 바꿨다.
// 모양·색·비율 모두 여기서 새로 정한 값이며 다른 앱의 아이콘을 재거나 따라 그리지 않았다.
const root = path.resolve(import.meta.dirname, '..');
const tile = 'M100 325C100 160 160 100 325 100H699C864 100 924 160 924 325V699C924 864 864 924 699 924H325C160 924 100 864 100 699Z';
// 16·32px은 바깥 여백과 그림자를 줄여야 ㅈ이 또렷하다.
const icon = (small) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${small ? '64 64 896 896' : '0 0 1024 1024'}">
  <defs>
    <clipPath id="tile"><path d="${tile}"/></clipPath>
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="125%"><feDropShadow dx="0" dy="12" stdDeviation="14" flood-opacity=".28"/></filter>
    <linearGradient id="back" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#55BDFF"/><stop offset="1" stop-color="#1787E6"/></linearGradient>
    <linearGradient id="left" x1="1" y1="0" x2="0" y2="1"><stop stop-color="#B4DEFF"/><stop offset=".45" stop-color="#fff"/></linearGradient>
    <linearGradient id="right" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#7CC5FC"/><stop offset=".6" stop-color="#D6EDFF"/></linearGradient>
  </defs>
  ${small ? '' : `<path d="${tile}" fill="#1787E6" filter="url(#shadow)"/>`}
  <g clip-path="url(#tile)">
    <path d="M0 0H1024V1024H0Z" fill="url(#back)"/>
    <path d="M470 470L576 420L770 738H640Z" fill="url(#right)"/>
    <path d="M462 382H588C580 540 500 672 372 750L272 668C392 596 452 500 462 382Z" fill="url(#left)"/>
    <path d="M286 286H738V392H286Z" fill="#fff"/>
  </g>
</svg>
`;

const cft = path.join(os.homedir(), '.local/share/chrome-devtools-mcp/chrome-for-testing');
const executablePath = process.env.HANCRAFT_CHROME || (existsSync(cft) ? readdirSync(cft).sort()
  .map(v => path.join(cft, v, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')).filter(existsSync).at(-1) : undefined);
const work = await mkdtemp(path.join(os.tmpdir(), 'jaegeul-brand-'));
const iconset = path.join(work, 'jaecom.iconset');
await mkdir(iconset);
const browser = await chromium.launch({ executablePath, headless: true });
try {
  for (const size of [16, 32, 64, 128, 256, 512, 1024]) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:100vw;height:100vh}</style>${icon(size <= 32)}`);
    const png = path.join(work, `${size}.png`);
    await page.screenshot({ path: png, omitBackground: true });
    if (size !== 64 && size !== 1024) await copyFile(png, path.join(iconset, `icon_${size}x${size}.png`));
    if (size >= 32 && size !== 128) await copyFile(png, path.join(iconset, `icon_${size / 2}x${size / 2}@2x.png`));
    await page.close();
  }
  if ((await readdir(iconset)).length !== 10) throw new Error('아이콘 크기 열 개가 모두 만들어지지 않았습니다.');
  await writeFile(path.join(root, 'public/assets/jaecom-icon.svg'), icon(false));
  await copyFile(path.join(work, '512.png'), path.join(root, 'electron/jaecom.png'));
  await copyFile(path.join(work, '128.png'), path.join(root, 'public/assets/jaecom-icon.png'));
  execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', path.join(root, 'electron/jaecom.icns')]);
} finally {
  await browser.close();
  await rm(work, { recursive: true, force: true });
}
process.stdout.write('재글 ㅈ 로고 SVG·PNG·ICNS를 만들었습니다.\n');
