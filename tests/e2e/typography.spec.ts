import { expect, test } from '@playwright/test';
import type { Editor, JSONContent } from '@tiptap/core';

const selector = '[aria-label="문서 편집 영역"]';
const settle = async (page: import('@playwright/test').Page) => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
async function fixture(page: import('@playwright/test').Page, content: JSONContent[], fontSpace = false, width = 567) {
  await page.evaluate(async ({ content, fontSpace, width, selector }) => {
    const root = document.querySelector(selector) as HTMLElement & { editor: Editor };
    // Bundled fonts load asynchronously on a Mac without installed fonts. Wait
    // for the actual typography transaction rather than a fixed frame count.
    const typographyReady = new Promise<void>(resolve => root.addEventListener('hancraft-typography', () => resolve(), { once: true }));
    root.editor.unregisterPlugin('hancraftPages');
    root.style.cssText = `font:10pt HCRDotum, sans-serif;line-height:1.6;width:${width}px;white-space:break-spaces;font-kerning:none`;
    (root.closest('.paper') as HTMLElement).style.zoom = '1';
    root.editor.commands.setContent({ type: 'doc', content });
    root.editor.view.dispatch(root.editor.state.tr.setDocAttribute('hwpxDefaultStyle', { fontSpace }).setMeta('addToHistory', false));
    const historyUrl = '/node_modules/@tiptap/pm/history/index.ts';
    const { closeHistory } = await import(historyUrl);
    root.editor.view.dispatch(closeHistory(root.editor.state.tr).setMeta('addToHistory', false));
    await typographyReady;
  }, { content, fontSpace, width, selector });
  await settle(page);
}
async function geometry(page: import('@playwright/test').Page) {
  return page.evaluate(selector => {
    const root = document.querySelector(selector) as HTMLElement & { editor: Editor };
    const p = root.querySelector('p')!;
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT), characters = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      for (let i = 0; i < node.textContent!.length; i++) {
        const range = document.createRange(); range.setStart(node, i); range.setEnd(node, i + 1);
        const rect = range.getBoundingClientRect(), style = getComputedStyle(node.parentElement!);
        const context = document.createElement('canvas').getContext('2d')!; context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        characters.push({ text: node.textContent![i], left: rect.left, top: rect.top, width: rect.width, nativeSpace: context.measureText(' ').width, fontSize: parseFloat(style.fontSize) });
      }
    }
    return { characters, json: root.editor.getJSON(), html: root.editor.getHTML(), text: root.editor.state.doc.textContent, decorations: root.querySelectorAll('.hancraft-font-space').length };
  }, selector);
}
test.beforeEach(async ({ page }) => { await page.goto('/'); await page.locator(selector).waitFor(); });

test('T-01 source half-em spaces cross the 160pt tab threshold in a centered bold10/red18 title', async ({ page }) => {
  await fixture(page, [{ type: 'paragraph', attrs: { textAlign: 'center', hwpxTabStop: 40 }, content: [
    { type: 'text', text: 'HANCRAFT 편집 ', marks: [{ type: 'bold' }, { type: 'hwpxChar', attrs: { ref: 'test:1', fontSpace: false } }] },
    { type: 'text', text: '빨강 18pt\t탭', marks: [{ type: 'textStyle', attrs: { fontSize: '18pt', color: '#ff0000' } }, { type: 'hwpxChar', attrs: { ref: 'test:2', fontSpace: false } }] },
  ] }], true);
  const { characters } = await geometry(page);
  const spaces = characters.filter(character => character.text === ' ');
  expect(spaces).toHaveLength(3);
  for (const space of spaces) expect(space.width).toBeCloseTo(space.fontSize / 2, 1);
  const tab = characters.findIndex(character => character.text === '\t');
  expect(characters[tab + 1].left - characters[0].left).toBeCloseTo(200 * 96 / 72, 0);
});

test('T-02 true source runs retain intrinsic space widths while unmarked text uses the document default', async ({ page }) => {
  await fixture(page, [{ type: 'paragraph', content: [
    { type: 'text', text: '가 나', marks: [{ type: 'hwpxChar', attrs: { ref: 'test:true', fontSpace: true } }] },
    { type: 'text', text: ' 다 라', marks: [{ type: 'textStyle', attrs: { fontSize: '18pt' } }] },
  ] }]);
  const { characters } = await geometry(page), spaces = characters.filter(character => character.text === ' ');
  expect(spaces[0].width).toBeCloseTo(spaces[0].nativeSpace, 1);
  expect(spaces[0].width).toBeLessThan(spaces[0].fontSize / 2 - 1);
  for (const space of spaces.slice(1)) expect(space.width).toBeCloseTo(space.fontSize / 2, 1);
});

test('T-03 typography preserves JSON, serialized HTML, wrapping and a single edit undo/redo', async ({ page }) => {
  await fixture(page, [{ type: 'paragraph', content: [{ type: 'text', text: '밑줄 공백 한글 '.repeat(8), marks: [{ type: 'underline' }] }] }], false, 135);
  const before = await geometry(page);
  expect(new Set(before.characters.map(character => character.top)).size).toBeGreaterThan(2);
  expect(before.decorations).toBe(1);
  expect(before.html).not.toContain('hancraft-font-space');
  expect(before.html).not.toContain('word-spacing');
  await page.evaluate(selector => {
    const { editor } = document.querySelector(selector) as HTMLElement & { editor: Editor };
    editor.commands.setTextSelection(3); editor.commands.insertContent('새 글 ');
  }, selector);
  await settle(page);
  await page.evaluate(selector => (document.querySelector(selector) as HTMLElement & { editor: Editor }).editor.commands.undo(), selector);
  await settle(page);
  const undone = await geometry(page);
  expect(undone.json).toEqual(before.json); expect(undone.html).toBe(before.html);
  await page.evaluate(selector => (document.querySelector(selector) as HTMLElement & { editor: Editor }).editor.commands.redo(), selector);
  await settle(page);
  expect((await geometry(page)).text).toContain('새 글 ');
});

test('T-04 real Chromium Korean composition beside a decorated space commits complete Hangul', async ({ page }) => {
  await fixture(page, [{ type: 'paragraph', content: [{ type: 'text', text: '앞 ' }] }]);
  expect((await geometry(page)).decorations).toBe(1);
  await page.evaluate(selector => {
    const { editor } = document.querySelector(selector) as HTMLElement & { editor: Editor };
    editor.commands.focus('end', { scrollIntoView: false });
  }, selector);
  await settle(page);
  const session = await page.context().newCDPSession(page);
  for (const text of ['ㅎ', '하', '한']) await session.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await session.send('Input.insertText', { text: '한' });
  await page.keyboard.insertText('글 입력');
  await settle(page);
  const result = await geometry(page);
  expect(result.text).toBe('앞 한글 입력');
  expect(result.characters.filter(character => character.text === ' ').every(space => Math.abs(space.width - space.fontSize / 2) < 0.1)).toBe(true);
  await session.detach();
});


test('T-05 switching a source run from half-em to native removes old decorations', async ({ page }) => {
  await fixture(page, [{ type: 'paragraph', content: [{ type: 'text', text: '가 나', marks: [{ type: 'hwpxChar', attrs: { ref: 'test:false', fontSpace: false } }] }] }], true);
  expect((await geometry(page)).decorations).toBe(1);
  await page.evaluate(selector => {
    const { editor } = document.querySelector(selector) as HTMLElement & { editor: Editor };
    editor.view.dispatch(editor.state.tr.addMark(1, 4, editor.schema.marks.hwpxChar.create({ ref: 'test:true', fontSpace: true })));
  }, selector);
  await settle(page);
  const result = await geometry(page), space = result.characters.find(character => character.text === ' ')!;
  expect(result.decorations).toBe(0);
  expect(space.width).toBeCloseTo(space.nativeSpace, 1);
});

test('T-06 thousands of ordinary spaces keep decoration count bounded by text runs', async ({ page }) => {
  const content = Array.from({ length: 80 }, () => ({ type: 'paragraph', content: [{ type: 'text', text: '문서 공백 한글 '.repeat(32) }] }));
  await fixture(page, content);
  const result = await page.locator(selector).evaluate(root => ({
    decorations: root.querySelectorAll('.hancraft-font-space').length,
    textWrappers: root.querySelectorAll('span.hancraft-font-space').length,
    text: root.textContent,
  }));
  expect(result.text).toBe(content.map(p => p.content[0].text).join(''));
  expect(result.decorations).toBeLessThanOrEqual(content.length);
  expect(result.decorations).toBeGreaterThan(0);
  expect(result.textWrappers).toBe(0);
});

test('T-07 run spacing preserves native NBSP and fixed-width spaces beside ordinary spaces', async ({ page }) => {
  const content = [{ type: 'paragraph', content: [{ type: 'text', text: '가 나\u00a0다 라\u2002마 바\u2003사 아\u202f자 차\u3000카 타' }] }];
  await fixture(page, content, true, 1500);
  const native = await geometry(page);
  await fixture(page, content, false, 1500);
  const adjusted = await geometry(page);
  expect(adjusted.text).toBe(native.text);
  expect(adjusted.json.content).toEqual(native.json.content);
  adjusted.characters.forEach((character, index) => {
    expect(character.width).toBeCloseTo(character.text === ' ' ? character.fontSize / 2 : native.characters[index].width, 1);
  });
});

test('T-08 paragraph spacing does not spread into opaque inline object labels', async ({ page }) => {
  const content = [{ type: 'paragraph', content: [{ type: 'text', text: '가 나' }, { type: 'hwpxObject', attrs: { label: '그림 안 글', hwpxRef: 'probe' } }] }];
  await fixture(page, content, true, 1500);
  const native = await geometry(page);
  await fixture(page, content, false, 1500);
  const adjusted = await geometry(page);
  adjusted.characters.forEach((character, index) => {
    expect(character.width).toBeCloseTo(index === 1 ? character.fontSize / 2 : native.characters[index].width, 1);
  });
});

test('T-09 editing a uniform paragraph to mixed fontSpace and back recalculates inherited spacing', async ({ page }) => {
  await fixture(page, [{ type: 'paragraph', content: [{ type: 'text', text: '가 나 다 라' }] }]);
  const mark = async (add: boolean) => {
    await page.evaluate(({ selector, add }) => {
      const { editor } = document.querySelector(selector) as HTMLElement & { editor: Editor };
      editor.view.dispatch(add ? editor.state.tr.addMark(4, 7, editor.schema.marks.hwpxChar.create({ ref: 'native', fontSpace: true })) : editor.state.tr.removeMark(4, 7, editor.schema.marks.hwpxChar));
    }, { selector, add });
    await settle(page);
  };
  await mark(true);
  const mixed = (await geometry(page)).characters.filter(character => character.text === ' ');
  expect(mixed[0].width).toBeCloseTo(mixed[0].fontSize / 2, 1);
  for (const space of mixed.slice(1)) expect(space.width).toBeCloseTo(space.nativeSpace, 1);
  await mark(false);
  for (const space of (await geometry(page)).characters.filter(character => character.text === ' ')) expect(space.width).toBeCloseTo(space.fontSize / 2, 1);
});

// Baseline is read with a zero-sized temporary DOM marker, then removed. It does
// not enter ProseMirror, and provides an independent browser baseline oracle.
async function baselines(page: import('@playwright/test').Page) {
  return page.evaluate(selector => {
    const root = document.querySelector(selector) as HTMLElement & { editor: Editor };
    return Array.from(root.querySelectorAll('p')).map(p => {
      const marker = document.createElement('span');
      marker.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
      const trailing = p.querySelector('br.ProseMirror-trailingBreak');
      if (trailing) p.insertBefore(marker, trailing); else p.append(marker);
      const rect = p.getBoundingClientRect();
      const baseline = marker.getBoundingClientRect().top - rect.top;
      marker.remove();
      return { height: p.getBoundingClientRect().height, baseline, font: getComputedStyle(p).fontFamily };
    });
  }, selector);
}

test('B-01 font typo ascent places the mixed18pt baseline above trailing leading without changing advance', async ({ page }) => {
  await fixture(page, [
    { type: 'paragraph', attrs: { lineSpacing: 160 }, content: [
      { type: 'text', text: '굵은 제목 ', marks: [{ type: 'bold' }] },
      { type: 'text', text: '빨강 18pt', marks: [{ type: 'textStyle', attrs: { fontSize: '18pt', color: '#ff0000' } }] },
    ] },
    { type: 'paragraph', attrs: { lineSpacing: 160 } },
    { type: 'paragraph', content: [{ type: 'text', text: '다음 문단' }] },
  ]);
  const paragraphs = await baselines(page);
  // Actual HCRDotum OS/2 sTypoAscender=830, unitsPerEm=1000.
  expect(paragraphs[0].baseline).toBeCloseTo(18 * 96 / 72 * .83, 0);
  expect(paragraphs[0].height).toBeCloseTo(18 * 96 / 72 * 1.6, 1);
  expect(paragraphs[1].height).toBeCloseTo(10 * 96 / 72 * 1.6, 1);
  expect(paragraphs[1].baseline).toBeCloseTo(10 * 96 / 72 * .83, 0);
});

test('B-02 single font aliases retain widths and paragraph flow across font sizes, bold and spacing', async ({ page }) => {
  const cases = [
    ['HCRDotum', .83], ['HCRBatang', .83], ['Apple SD Gothic Neo', .9], ['Arial', 1491 / 2048],
  ] as const;
  for (const [font, ascent] of cases) for (const size of [10, 18, 26]) for (const spacing of [100, 160, 300]) {
    await fixture(page, [{ type: 'paragraph', attrs: { lineSpacing: spacing }, content: [{ type: 'text', text: '한글 가나다 Hg 18pt', marks: [{ type: 'bold' }, { type: 'textStyle', attrs: { fontSize: `${size}pt`, fontFamily: font } }] }] }], true, 600);
    const current = await geometry(page), paragraphs = await baselines(page);
    expect(Math.abs(paragraphs[0].baseline - size * 96 / 72 * ascent), `${font}/${size}/${spacing}; integer font metric rounding`).toBeLessThan(1);
    expect(paragraphs[0].height, `${font}/${size}/${spacing} advance`).toBeCloseTo(size * 96 / 72 * spacing / 100, 0);
    const widths = await page.evaluate(async ({ selector, font, size }) => {
      const root = document.querySelector(selector) as HTMLElement;
      const native = document.createElement('span'); native.textContent = '한글 가나다 Hg 18pt';
      native.style.cssText = `font-family:"${font}";font-size:${size}pt;font-weight:700;white-space:break-spaces;font-kerning:none`;
      // The CSS face and the loaded baseline alias are distinct FontFaces.
      // Measure the native oracle only after its own bundled face is ready.
      await document.fonts.load(`700 ${size}pt "${font}"`, native.textContent);
      document.body.append(native); const range = document.createRange(); range.selectNodeContents(native);
      const width = range.getBoundingClientRect().width; native.remove(); return width;
    }, { selector, font, size });
    const first = current.characters[0], last = current.characters.at(-1)!;
    expect(last.left + last.width - first.left).toBeCloseTo(widths, 0);
  }
});

test('B-03 baseline aliases preserve wrapping, table top, selection and JSON/HTML through typography updates', async ({ page }) => {
  await fixture(page, [
    { type: 'paragraph', content: [{ type: 'text', text: '한글 공백 '.repeat(25), marks: [{ type: 'underline' }] }] },
    { type: 'paragraph' },
    { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '표 셀' }] }] }] }] },
  ], false, 150);
  const before = await page.evaluate(selector => {
    const root = document.querySelector(selector) as HTMLElement & { editor: Editor };
    root.editor.commands.setTextSelection({ from: 2, to: 8 });
    return { json: root.editor.getJSON(), html: root.editor.getHTML(), selection: root.editor.state.selection.toJSON(), tableTop: root.querySelector('table')!.getBoundingClientRect().top - root.getBoundingClientRect().top };
  }, selector);
  await page.evaluate(selector => (document.querySelector(selector) as HTMLElement).dispatchEvent(new Event('compositionend')), selector);
  await settle(page);
  const after = await page.evaluate(selector => {
    const root = document.querySelector(selector) as HTMLElement & { editor: Editor };
    return { json: root.editor.getJSON(), html: root.editor.getHTML(), selection: root.editor.state.selection.toJSON(), tableTop: root.querySelector('table')!.getBoundingClientRect().top - root.getBoundingClientRect().top };
  }, selector);
  expect(after).toEqual(before);
  expect(after.html).not.toContain('hancraft-baseline');
  const paragraphs = await baselines(page);
  expect(paragraphs[0].height).toBeGreaterThan(100);
  // CSS table single-line geometry wins over the source's inherited160%.
  expect(paragraphs[2].height).toBeCloseTo(10 * 96 / 72, 0);
  expect(paragraphs[2].baseline).toBeCloseTo(10 * 96 / 72 * .83, 0);
});

test('B-04 mixed sizes and soft/hard lines keep natural flow and caret mapping after metric overrides', async ({ page }) => {
  await fixture(page, [
    { type: 'paragraph', attrs: { lineSpacing: 160 }, content: [
      { type: 'text', text: '한글 문장 '.repeat(5), marks: [{ type: 'bold' }] },
      { type: 'text', text: '큰 글자 '.repeat(6), marks: [{ type: 'textStyle', attrs: { fontSize: '18pt' } }] },
      { type: 'hardBreak' },
      { type: 'text', text: '둘째 줄 영어 Han '.repeat(5), marks: [{ type: 'textStyle', attrs: { fontFamily: 'Arial', fontSize: '18pt' } }] },
    ] },
    { type: 'paragraph' },
    { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '흐름 확인' }] }] }] }] },
  ], true, 180);
  const result = await page.evaluate(selector => {
    const root = document.querySelector(selector) as HTMLElement & { editor: Editor };
    const { editor } = root;
    const measure = () => ({ paragraphHeight: root.querySelector('p')!.getBoundingClientRect().height, tableTop: root.querySelector('table')!.getBoundingClientRect().top - root.getBoundingClientRect().top });
    editor.commands.setTextSelection({ from: 3, to: 14 });
    const json = editor.getJSON(), html = editor.getHTML(), selection = editor.state.selection.toJSON();
    const coordinates = [2, 6, 13].map(position => {
      const point = editor.view.coordsAtPos(position);
      return { position, returned: editor.view.posAtCoords({ left: point.left + .5, top: (point.top + point.bottom) / 2 })?.pos };
    });
    const overridden = measure();
    editor.unregisterPlugin('hancraftTypography');
    return { overridden, native: measure(), coordinates, jsonUnchanged: JSON.stringify(json) === JSON.stringify(editor.getJSON()), htmlUnchanged: html === editor.getHTML(), selectionUnchanged: JSON.stringify(selection) === JSON.stringify(editor.state.selection.toJSON()) };
  }, selector);
  expect(result.jsonUnchanged && result.htmlUnchanged && result.selectionUnchanged).toBe(true);
  for (const coordinate of result.coordinates) expect(coordinate.returned).toBe(coordinate.position);
  expect(result.overridden.paragraphHeight).toBeCloseTo(result.native.paragraphHeight, 1);
  expect(result.overridden.tableTop).toBeCloseTo(result.native.tableTop, 1);
});

test('B-05 an unknown local font leaves the browser baseline unchanged', async ({ page }) => {
  await fixture(page, [{ type: 'paragraph', content: [{ type: 'text', text: '알 수 없는 글꼴', marks: [{ type: 'textStyle', attrs: { fontFamily: 'Courier New, HCRDotum', fontSize: '18pt' } }] }] }], true);
  const result = await page.evaluate(selector => {
    const root = document.querySelector(selector) as HTMLElement & { editor: Editor };
    return { aliased: root.querySelectorAll('.hancraft-baseline').length, text: root.editor.state.doc.textContent };
  }, selector);
  expect(result.aliased).toBe(0);
  expect(result.text).toBe('알 수 없는 글꼴');
});

test('B-06 a delayed old font measurement cannot overwrite a newer CSS-only family change', async ({ page }) => {
  await fixture(page, [{ type: 'paragraph', content: [{ type: 'text', text: 'HANCRAFT' }] }]);
  const original = await page.locator(`${selector} .hancraft-baseline`).first().evaluate(element => getComputedStyle(element).fontFamily);
  await page.evaluate(selector => {
    const state = window as typeof window & { delayedFontLoads: number };
    state.delayedFontLoads = 0;
    const NativeFontFace = window.FontFace;
    window.FontFace = new Proxy(NativeFontFace, { construct(Target, args: ConstructorParameters<typeof FontFace>) {
      const face = new Target(...args);
      if (String(args[1]).includes('Arial')) {
        const load = face.load.bind(face);
        face.load = async () => {
          state.delayedFontLoads++;
          const loaded = await load();
          await new Promise(resolve => setTimeout(resolve, 400));
          return loaded;
        };
      }
      return face;
    } });
    (document.querySelector(selector) as HTMLElement).style.fontFamily = 'Arial';
  }, selector);
  await expect.poll(() => page.evaluate(() => (window as typeof window & { delayedFontLoads: number }).delayedFontLoads)).toBeGreaterThan(0);
  await page.evaluate(selector => { (document.querySelector(selector) as HTMLElement).style.fontFamily = 'HCRDotum, sans-serif'; }, selector);
  await page.waitForTimeout(650);
  const result = await page.locator(`${selector} .hancraft-baseline`).first().evaluate(element => getComputedStyle(element).fontFamily);
  expect(result).toBe(original);
});

test('B-07 print restores each source font family while screen baseline and document data remain intact', async ({ page }) => {
  await fixture(page, [{ type: 'paragraph', content: [
    { type: 'text', text: '기본 한글 ' },
    { type: 'text', text: 'Arial bold', marks: [{ type: 'bold' }, { type: 'textStyle', attrs: { fontFamily: 'Arial' } }] },
  ] }], true);
  const read = () => page.locator(selector).evaluate((root: HTMLElement) => {
    const editor = (root as HTMLElement & { editor: Editor }).editor;
    return { fonts: Array.from(root.querySelectorAll('.hancraft-baseline')).map(element => getComputedStyle(element).fontFamily),
      paragraph: getComputedStyle(root.querySelector('p')!).fontFamily, json: editor.getJSON(), html: editor.getHTML() };
  });
  await expect.poll(async () => (await read()).fonts.length).toBe(2);
  const before = await read();
  expect(before.fonts.every(font => font.includes('hancraft-baseline-'))).toBe(true);
  await page.emulateMedia({ media: 'print' });
  const printed = await read();
  expect(printed.fonts).toEqual(['HCRDotum, sans-serif', 'Arial']);
  expect(printed.paragraph).toBe('HCRDotum, sans-serif');
  expect(printed.json).toEqual(before.json);
  expect(printed.html).toBe(before.html);
  await page.emulateMedia({ media: 'screen' });
  expect((await read()).fonts).toEqual(before.fonts);
});
