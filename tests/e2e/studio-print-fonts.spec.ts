import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

async function openDocument(page: Page, family: string, bundled?: boolean, file = '01-korean.hwpx') {
  const context = page.context();
  const host = 'http://127.0.0.1:5181';
  const studio = 'http://127.0.0.1:5182';
  // 앱과 편집기의 서로 다른 출처를 유지하고, 파일은 전부 사본에서 읽습니다.
  await context.route('**/*', route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin === host && pathname === '/') return route.fulfill({ contentType: 'text/html', body: `
      <main style="position:fixed;inset:0"></main><script type="module">
      import { createStudio } from '/index.js';
      window.studio = await createStudio(document.querySelector('main'), {studioUrl:'${studio}/?chrome=embed&hostFonts=1'});
      </script>` });
    if (![host, studio].includes(origin)) return route.abort();
    if (pathname === '/__host-fonts/catalog.json') {
      const face = { id: '123456789012345678901234', family, fullName: family, postscriptName: 'HostTest',
        style: 'Regular', weight: 400, slant: 'normal', aliases: [], bundled };
      return route.fulfill({ json: { revision: '0123456789abcdef12345678', faces: bundled === undefined ? [] : [face] } });
    }
    if (pathname.startsWith('/__host-fonts/face/')) {
      return route.fulfill({ path: 'node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf' });
    }
    const dir = origin === host ? 'rhwp-sdk' : 'rhwp-studio';
    return route.fulfill({ path: `public/${dir}${pathname === '/' ? '/index.html' : pathname}` });
  });
  await context.addInitScript(() => {
    localStorage.setItem('rhwp-settings', JSON.stringify({ dialog: { showPdfPrintGuidance: false } }));
    window.print = () => {
      parent.document.body.dataset.pdfFonts = JSON.stringify([...document.fonts].map(f => f.family));
    };
  });
  const files = unzipSync(readFileSync('samples/' + file));
  const header = 'Contents/header.xml';
  files[header] = strToU8(strFromU8(files[header]).replaceAll('face="Arial"', `face="${family}"`));
  await page.goto(host);
  await page.waitForFunction(() => !!(window as any).studio);
  await page.evaluate(bytes => (window as any).studio.loadFile(new Uint8Array(bytes), '시험.hwpx'), [...zipSync(files)]);
  const editor = page.frames().find(frame => frame.url().startsWith(studio))!;
  const run = (id: string) => page.evaluate(id =>
    (window as any).studio.commands.execute(id, undefined, { allowDialog: true }), id);
  async function pdfFonts(): Promise<string[]> {
    await run('file:print-to-pdf');
    await expect.poll(() => editor.evaluate(() => document.body.dataset.pdfFonts)).toBeDefined();
    return JSON.parse((await editor.evaluate(() => document.body.dataset.pdfFonts))!);
  }
  return { editor, run, pdfFonts };
}

test('PDF와 인쇄 미리보기는 화면에서 사용한 글꼴만 받습니다', async ({ page, context }) => {
  const { editor, run, pdfFonts } = await openDocument(page, '바탕');
  const loaded = await editor.evaluate(async () => {
    document.fonts.add(await new FontFace('미사용', 'url(/fonts/GowunBatang-Regular.woff2)').load());
    return [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family);
  });
  expect(loaded).toContain('바탕');
  expect(await pdfFonts()).toEqual(['바탕']);

  const preview = context.waitForEvent('page');
  await run('file:print');
  const output = await preview;
  await output.locator('.page svg text').first().waitFor();
  expect(await output.evaluate(() => [...document.fonts].map(f => f.family))).toEqual(['바탕']);
  await output.close();
});

test('호스트가 같은 이름으로 제공해도 동봉한 글꼴만 PDF에 넘깁니다', async ({ context }) => {
  for (const bundled of [true, false]) {
    const page = await context.newPage();
    const { editor, pdfFonts } = await openDocument(page, 'Host Test', bundled);
    const alias = await editor.evaluate(() => [...document.fonts].find(f => f.family.startsWith('__rhwp_host_face_'))?.family);
    expect(alias).toBeTruthy();
    expect(await pdfFonts()).toEqual(bundled ? [alias] : []);
    await page.close();
  }
});

test('가운데점의 검색용 글자 때문에 PDF에 별도 글꼴을 추가하지 않습니다', async ({ page, context }) => {
  const { run } = await openDocument(page, '굴림체', undefined, '02-mixed-format.hwpx');
  const preview = context.waitForEvent('page');
  await run('file:print');
  const output = await preview;
  const dots = output.locator('svg circle + text[fill-opacity="0"]').filter({ hasText: '·' });
  await expect(dots).toHaveCount(4);
  const family = await output.locator('svg text[font-family]').first().getAttribute('font-family');
  expect(family).toBeTruthy();
  expect(await dots.evaluateAll(nodes => nodes.map(n => n.getAttribute('font-family')))).toEqual(Array(4).fill(family));
  await output.close();
});
