import { expect, test } from '@playwright/test';
import type { Editor } from '@tiptap/core';
import type { MeasuredSection, PaginatedDocument } from '../../src/editor/pagination';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.getByRole('textbox', { name: '문서 편집 영역' }).waitFor();
  // The measurement contract requires ordinary document flow without page-gap decorations.
  await page.evaluate(() => {
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    root.editor.unregisterPlugin('hancraftPages');
  });
});

test('L-01 actual DOM soft wraps Korean and emoji into measured UTF-16 ranges', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const url = '/src/editor/layout.ts';
    const { measureEditor } = await import(url);
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    root.style.width = '140px'; root.style.fontSize = '16px'; root.style.lineHeight = '1.5';
    const text = '가😀나다라'.repeat(20);
    root.editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
    await document.fonts.ready;
    const sections: MeasuredSection[] = measureEditor(root.editor);
    return { sections, text, actualHeight: root.querySelector('p')!.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(document.querySelector('.paper')!).zoom || '1') };
  });
  const block = result.sections[0].blocks[0], lines = block.lines!;
  expect(lines.length).toBeGreaterThan(3);
  expect(lines.map(line => line.text).join('')).toBe(result.text);
  expect(lines[0].from).toBe(1);
  expect(lines.at(-1)!.to).toBe(result.text.length + 1);
  for (const [index, line] of lines.entries()) {
    expect(line.to - line.from).toBe(line.text!.length);
    expect(Array.from(line.text!).some(character => character.length === 1 && /[\uD800-\uDFFF]/.test(character))).toBe(false);
    expect(line.heightPx).toBeGreaterThan(0);
    if (index) expect(line.topPx).toBeGreaterThan(lines[index - 1].topPx);
  }
  expect(block.heightPx).toBeCloseTo(result.actualHeight, 0);
});

test('L-02 real hard breaks, mixed marks and empty paragraphs retain their document positions', async ({ page }) => {
  const sections: MeasuredSection[] = await page.evaluate(async () => {
    const url = '/src/editor/layout.ts'; const { measureEditor } = await import(url);
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    root.style.width = '500px';
    root.editor.commands.setContent('<p><strong>한</strong>글😀<br>둘째</p><p></p>');
    return measureEditor(root.editor);
  });
  const [paragraph, empty] = sections[0].blocks;
  expect(paragraph.lines!.map(line => [line.from, line.to, line.text])).toEqual([[1, 5, '한글😀'], [6, 8, '둘째']]);
  expect(empty.lines).toHaveLength(1);
  expect(empty.lines![0].from).toBe(empty.lines![0].to);
  expect(empty.lines![0].text).toBe('');
  expect(empty.heightPx).toBeGreaterThan(0);
});

test('L-03 table row and cell lines come from real DOM and keep cell ProseMirror ranges', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const url = '/src/editor/layout.ts'; const { measureEditor } = await import(url);
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    root.style.width = '320px';
    root.editor.commands.setContent('<table><tbody><tr><td><p>한글😀</p></td><td><p>둘째 셀</p></td></tr><tr><td><p>다음 행</p></td><td><p>끝</p></td></tr></tbody></table><p></p>');
    const sections: MeasuredSection[] = measureEditor(root.editor);
    const table = sections[0].blocks.find(block => block.rows)!;
    return { table, texts: table.rows!.flatMap(row => row.lines!.map(line => ({ measured: line.text, actual: root.editor.state.doc.textBetween(line.from, line.to) }))) };
  });
  expect(result.table.rows).toHaveLength(2);
  expect(result.table.rows![1].topPx).toBeGreaterThan(result.table.rows![0].topPx);
  expect(result.table.rows!.every(row => row.heightPx > 0 && row.lines!.every(line => line.topPx >= 0))).toBe(true);
  expect(result.texts).toEqual([{ measured: '한글😀', actual: '한글😀' }, { measured: '둘째 셀', actual: '둘째 셀' }, { measured: '다음 행', actual: '다음 행' }, { measured: '끝', actual: '끝' }]);
});

test('L-04 each CSS zoom measures the current DOM in unzoomed units and retains sections', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const url = '/src/editor/layout.ts'; const { measureEditor } = await import(url);
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    const paper = root.closest('.paper') as HTMLElement;
    root.style.width = '200px';
    root.editor.commands.setContent({ type: 'doc', content: [
      { type: 'paragraph', attrs: { hwpxId: 'test:s0.p0' }, content: [{ type: 'text', text: '앞 구역 한글😀 '.repeat(10) }] },
      { type: 'paragraph', attrs: { hwpxId: 'test:s1.p0' }, content: [{ type: 'text', text: '뒤 구역' }] },
      { type: 'paragraph', content: [{ type: 'text', text: '같은 뒤 구역' }] },
    ] });
    await document.fonts.ready;
    root.querySelectorAll('p').forEach(p => { p.style.margin = '0'; });
    const samples = [];
    for (const zoom of [1, 1.5, 0.75]) {
      paper.style.zoom = String(zoom);
      const sections: MeasuredSection[] = measureEditor(root.editor);
      const actual = Array.from(root.querySelectorAll('p')).map(p => {
        const rect = p.getBoundingClientRect();
        // Uniform-size plain text with zero vertical padding/border: physical
        // height / line-height is independent of measureEditor's glyph grouping.
        // Full Range rects also include inline typography decoration boxes.
        const advance = Number.parseFloat(getComputedStyle(p).lineHeight);
        const height = rect.height / zoom, count = Math.round(height / advance);
        return { height, advance, text: p.textContent, lines: Array.from({ length: count })
          .map((_line, index) => ({ top: index * advance, bottom: (index + 1) * advance })) };
      });
      samples.push({ zoom, sections, actual });
    }
    return samples;
  });
  for (const { zoom, sections, actual } of result) {
    expect(sections.map(section => [section.id, section.blocks.length])).toEqual([['s0', 1], ['s1', 2]]);
    sections.flatMap(section => section.blocks).forEach((block, index) => {
      expect(block.heightPx, `paragraph height at zoom ${zoom}`).toBeCloseTo(actual[index].height, 0);
      expect(actual[index].height, `uniform paragraph flow at zoom ${zoom}`).toBeCloseTo(actual[index].lines.length * actual[index].advance, 0);
      expect(block.lines, `line count at zoom ${zoom}`).toHaveLength(actual[index].lines.length);
      expect(block.lines!.map(line => line.text).join('')).toBe(actual[index].text);
      expect(block.lines![0].from).toBe(block.from);
      expect(block.lines!.at(-1)!.to).toBe(block.to);
      block.lines!.forEach((line, i) => {
        if (i > 0) expect(line.from).toBe(block.lines![i - 1].to);
        expect(line.topPx, `line top at zoom ${zoom}`).toBeCloseTo(actual[index].lines[i].top, 0);
        expect(line.to - line.from).toBe(line.text!.length);
        expect(line.heightPx).toBeGreaterThan(0);
      });
    });
  }
});

test('L-05 first section follows undoable page edits while later sections retain source geometry', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const url = '/src/editor/layout.ts'; const { measureEditor } = await import(url);
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    root.editor.commands.setContent({ type: 'doc', content: [
      { type: 'paragraph', attrs: { hwpxId: 'test:s0.p0' }, content: [{ type: 'text', text: '첫 구역' }] },
      { type: 'paragraph', attrs: { hwpxId: 'test:s1.p0' }, content: [{ type: 'text', text: '뒤 구역' }] },
    ] });
    // setContent replaces document children; section metadata is a document attribute.
    root.editor.view.dispatch(root.editor.state.tr
      .setDocAttribute('pageSettings', { height: 297, marginTop: 20, marginBottom: 20 })
      .setDocAttribute('hwpxSections', [
        { pageSettings: { height: 280, marginTop: 20, marginBottom: 20 } },
        { pageSettings: { height: 210, marginTop: 12, marginBottom: 13 } },
      ]).setMeta('addToHistory', false));
    root.editor.commands.setPageSettings({ height: 250, marginTop: 25, marginBottom: 30 });
    const before = JSON.stringify(root.editor.getJSON()), selection = root.editor.state.selection.toJSON();
    const edited: MeasuredSection[] = measureEditor(root.editor);
    const unchanged = before === JSON.stringify(root.editor.getJSON()) && JSON.stringify(selection) === JSON.stringify(root.editor.state.selection.toJSON());
    root.editor.commands.undo();
    const undone: MeasuredSection[] = measureEditor(root.editor);
    root.editor.view.dispatch(root.editor.state.tr.setDocAttribute('pageSettings', null));
    const metadataOnly: MeasuredSection[] = measureEditor(root.editor);
    return { edited, undone, unchanged, metadataOnly };
  });
  expect(result.unchanged).toBe(true);
  const defaults = { width: 210, marginLeft: 30, marginRight: 30, gutter: 0, header: 10, footer: 10 };
  expect(result.edited.map(section => section.page)).toEqual([
    { ...defaults, height: 250, marginTop: 25, marginBottom: 30 },
    { ...defaults, height: 210, marginTop: 12, marginBottom: 13 },
  ]);
  expect(result.undone[0].page).toEqual({ ...defaults, height: 297, marginTop: 20, marginBottom: 20 });
  expect(result.metadataOnly[0].page).toMatchObject({ height: 280, marginTop: 20, marginBottom: 20 });
});

test('L-06 overlapping rowspans keep connected rows in one indivisible pagination group', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const url = '/src/editor/layout.ts'; const { measureEditor } = await import(url);
    const paginationUrl = '/src/editor/pagination.ts'; const { paginateSections } = await import(paginationUrl);
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    root.style.width = '320px';
    root.editor.commands.setContent('<table><tbody>'
      + '<tr><td><p>앞 왼쪽</p></td><td><p>앞 오른쪽</p></td></tr>'
      + '<tr><td rowspan="2"><p>병합 A</p></td><td><p>옆 B</p></td></tr>'
      + '<tr><td rowspan="2"><p>병합 C</p></td></tr>'
      + '<tr><td><p>옆 D</p></td></tr>'
      + '<tr><td><p>뒤 왼쪽</p></td><td><p>뒤 오른쪽</p></td></tr>'
      + '</tbody></table><p></p>');
    const before = JSON.stringify(root.editor.getJSON());
    const sections: MeasuredSection[] = measureEditor(root.editor);
    const measured = sections[0].blocks.find(block => block.rows)!;
    const rows = Array.from(root.querySelectorAll('tr'));
    const scale = Number.parseFloat(getComputedStyle(root.closest('.paper')!).zoom);
    const table = root.editor.state.doc.child(0), positions: { from: number; to: number }[] = [];
    table.forEach((row, offset) => { positions.push({ from: 1 + offset, to: 1 + offset + row.nodeSize }); });
    const groupTop = rows[1].getBoundingClientRect().top;
    const expectedLines = rows.slice(1, 4).flatMap(row => Array.from(row.querySelectorAll('p')).map(p => {
      // These compact single-line cells start at their paragraph line box; glyph
      // ascenders can extend above that box and are not extra table rows.
      return { text: p.textContent, top: (p.getBoundingClientRect().top - groupTop) / scale };
    }));
    const paginate = (height: number): PaginatedDocument => paginateSections([{ ...sections[0], page: { height, marginTop: 0, marginBottom: 0 }, blocks: [measured] }]);
    return { measured, positions, expectedLines, pages: paginate(12).pages, overflowPages: paginate(4).pages,
      groupHeight: (rows[3].getBoundingClientRect().bottom - groupTop) / scale,
      unchanged: before === JSON.stringify(root.editor.getJSON()) };
  });
  expect(result.unchanged).toBe(true);
  expect(result.measured.rows).toHaveLength(3);
  const [first, group, last] = result.measured.rows!;
  expect([first.from, first.to]).toEqual([result.positions[0].from, result.positions[0].to]);
  expect([group.from, group.to]).toEqual([result.positions[1].from, result.positions[3].to]);
  expect([last.from, last.to]).toEqual([result.positions[4].from, result.positions[4].to]);
  expect(group.heightPx).toBeCloseTo(result.groupHeight, 1);
  expect(group.lines).toHaveLength(result.expectedLines.length);
  group.lines!.forEach((line, index) => {
    expect(line.text).toBe(result.expectedLines[index].text);
    expect(line.topPx).toBeCloseTo(result.expectedLines[index].top, 1);
  });
  for (const pages of [result.pages, result.overflowPages]) {
    const fragments = pages.flatMap(page => page.fragments);
    expect(fragments.map(fragment => [fragment.from, fragment.to])).toEqual(
      result.measured.rows!.map(row => [row.from, row.to]));
  }
  expect(result.pages).toHaveLength(3);
  expect(result.overflowPages.flatMap(page => page.fragments).find(fragment => fragment.from === group.from)!.overflow).toBe(true);
});

test('L-07 glyph boxes outside the first line do not enlarge flow slices or lose Korean positions', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    root.style.fontFamily = 'HCRDotum'; root.style.fontSize = '10pt'; root.style.width = '180px';
    const text = '한글 조판 공백 '.repeat(20);
    root.editor.commands.setContent({ type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text }] },
      { type: 'paragraph' },
      { type: 'paragraph', content: [
        { type: 'text', text: '작은 한글 ', marks: [{ type: 'bold' }] },
        { type: 'text', text: '큰 글자 혼합 '.repeat(10), marks: [{ type: 'textStyle', attrs: { fontSize: '18pt' } }] },
      ] },
      { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '표 안 한글' }] }] }] }] },
    ] });
    await document.fonts.ready;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const layoutUrl = '/src/editor/layout.ts', paginationUrl = '/src/editor/pagination.ts';
    const { measureEditor } = await import(layoutUrl), { paginateSections } = await import(paginationUrl);
    const sections: MeasuredSection[] = measureEditor(root.editor);
    let error = ''; let pageCount = 0;
    try { pageCount = paginateSections(sections).pages.length; } catch (failure) { error = String(failure); }
    return { sections, text, error, pageCount };
  });
  expect(result.error).toBe('');
  expect(result.pageCount).toBeGreaterThan(0);
  const blocks = result.sections[0].blocks;
  expect(blocks[0].lines!.map(line => line.text).join('')).toBe(result.text);
  expect(blocks[0].lines!.length).toBeGreaterThan(3);
  for (const block of blocks.filter(block => block.lines)) {
    expect(block.lines![0].topPx).toBeGreaterThanOrEqual(0);
    const last = block.lines!.at(-1)!;
    expect(last.topPx + last.heightPx).toBeLessThanOrEqual(block.heightPx + .01);
    expect(block.lines!.every(line => line.heightPx >= 0)).toBe(true);
  }
  expect(blocks[1].lines).toHaveLength(1);
  expect(blocks[3].rows![0].lines!.map(line => line.text).join('')).toBe('표 안 한글');
});

test('L-08 overlapping native glyph boxes at 50% spacing still measure every actual line', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    root.style.cssText = 'font-family:HCRDotum;font-size:20px;line-height:.5;width:120px';
    (root.closest('.paper') as HTMLElement).style.zoom = '1';
    const text = '가나다라마바사아자차카타파하'.repeat(3);
    root.editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', attrs: { lineSpacing: 50 }, content: [{ type: 'text', text }] }] });
    await document.fonts.ready;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const p = root.querySelector('p')!;
    const range = document.createRange(); range.selectNodeContents(p);
    const nativeTops = [...new Set([...range.getClientRects()].map(rect => rect.top))];
    const url = '/src/editor/layout.ts'; const { measureEditor } = await import(url);
    const sections: MeasuredSection[] = measureEditor(root.editor);
    return { text, nativeTops, block: sections[0].blocks[0] };
  });
  expect(result.nativeTops.length).toBeGreaterThan(3);
  expect(result.block.lines).toHaveLength(result.nativeTops.length);
  expect(result.block.lines!.map(line => line.text).join('')).toBe(result.text);
  expect(result.block.lines!.every(line => line.heightPx > 0)).toBe(true);
});

test('L-09 a paragraph strut retains flow when every wrapped glyph is only 1pt', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & { editor: Editor };
    root.style.cssText = 'font-family:HCRDotum;font-size:20px;line-height:.5;width:8px';
    const text = '가나다라마바사아자차카타파하'.repeat(3);
    root.editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', attrs: { lineSpacing: 50 }, content: [{ type: 'text', text, marks: [{ type: 'textStyle', attrs: { fontSize: '1pt' } }] }] }] });
    await document.fonts.ready;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const url = '/src/editor/layout.ts'; const { measureEditor } = await import(url);
    const results = [];
    for (const zoom of [.5, 1, 2]) {
      (root.closest('.paper') as HTMLElement).style.zoom = String(zoom);
      const range = document.createRange(); range.selectNodeContents(root.querySelector('span')!);
      const lineCount = [...new Set([...range.getClientRects()].map(rect => rect.top))].length;
      // An independent unwrapped clone includes both the paragraph strut and
      // tiny inline boxes; at50% their negative leading changes the advance.
      const clone = root.cloneNode(true) as HTMLElement;
      clone.style.width = 'max-content'; root.closest('.paper')!.append(clone);
      const advance = clone.querySelector('p')!.getBoundingClientRect().height / zoom;
      clone.remove();
      const sections: MeasuredSection[] = measureEditor(root.editor);
      results.push({ text, zoom, lineCount, advance, block: sections[0].blocks[0] });
    }
    return results;
  });
  for (const result of results) {
    expect(result.lineCount).toBeGreaterThan(3);
    expect(result.block.lines).toHaveLength(result.lineCount);
    expect(result.block.lines!.map(line => line.text).join('')).toBe(result.text);
    result.block.lines!.forEach((line, index) => {
      expect(line.topPx, `zoom${result.zoom}/line${index}`).toBeCloseTo(index * result.advance, 0);
      expect(line.heightPx).toBeCloseTo(result.advance, 0);
    });
  }
});
