import { describe, expect, it } from 'vitest';
import { locateCursor, paginateSections, type MeasuredBlock, type MeasuredSection, type PageGeometry } from './pagination';

const page = { height: 25.4, marginTop: 0, marginBottom: 0 }; // 96 CSS px at 100%, independent of devicePixelRatio.
const section = (blocks: MeasuredBlock[], id = 's0', geometry: PageGeometry = page): MeasuredSection => ({ id, page: geometry, blocks });
const paragraph = (heights: number[], from = 1): MeasuredBlock => {
  let topPx = 0;
  const lines = heights.map((heightPx, i) => {
    const line = { from: from + i * 4, to: from + i * 4 + 3, topPx, heightPx, text: '한글가' };
    topPx += heightPx;
    return line;
  });
  return { id: `p${from}`, from, to: lines.at(-1)?.to ?? from, heightPx: topPx, lines };
};

describe('measured pagination without DOM or editor mutations', () => {
  it('keeps an empty document on one empty page and reports a valid first cursor location', () => {
    const layout = paginateSections([section([])]);
    expect(layout.pages).toHaveLength(1);
    expect(layout.pages[0].fragments).toEqual([]);
    expect(locateCursor(layout, 0)).toEqual({ page: 1, section: 's0', line: 1, column: 1 });
    expect(paginateSections([]).pages).toEqual([]);
  });

  it('converts physical margins, header and footer to unzoomed CSS pixels', () => {
    const layout = paginateSections([section([], 'a4', { height: 297, marginTop: 20, marginBottom: 20, header: 10, footer: 10 })]);
    expect(layout.pages[0].bodyHeightPx).toBeCloseTo(237 * 96 / 25.4, 8);
  });

  it('keeps an exact fit on one page and puts the next measured line on the next page', () => {
    const exact = paginateSections([section([paragraph([32, 32, 32])])]);
    expect(exact.pages).toHaveLength(1);
    expect(exact.pages[0].usedHeightPx).toBe(96);
    const layout = paginateSections([section([paragraph([32, 32, 32, 32])])]);
    expect(layout.pages.map(p => p.fragments.map(f => f.from))).toEqual([[1, 5, 9], [13]]);
    expect(layout.pages[1].usedHeightPx).toBe(32);
  });

  it('honors explicit page breaks without creating a leading blank page', () => {
    const first = { ...paragraph([20]), pageBreakBefore: true };
    const second = { ...paragraph([20], 10), pageBreakBefore: true };
    const layout = paginateSections([section([first, second])]);
    expect(layout.pages).toHaveLength(2);
    expect(layout.pages.map(p => p.fragments[0].blockId)).toEqual(['p1', 'p10']);
  });

  it('starts each section on its own page with its own physical body height', () => {
    const layout = paginateSections([
      section([paragraph([50, 40])], 'first'),
      section([paragraph([50, 40], 20)], 'second', { ...page, height: 12.7 }),
    ]);
    expect(layout.pages.map(p => [p.number, p.section])).toEqual([[1, 'first'], [2, 'second'], [3, 'second']]);
    layout.pages.forEach((p, i) => expect(p.bodyHeightPx).toBeCloseTo(i ? 48 : 96, 8));
    expect(layout.pages[1].fragments[0].overflow).toBe(true);
    expect(layout.pages[2].fragments[0].overflow).toBe(false);
  });

  it('splits tables at measured row boundaries and retains oversized rows visibly', () => {
    const table: MeasuredBlock = { id: 'table', from: 1, to: 30, heightPx: 160, rows: [
      { from: 2, to: 9, topPx: 0, heightPx: 30, lines: [{ from: 3, to: 6, topPx: 4, heightPx: 18, text: '첫째줄' }] },
      { from: 10, to: 19, topPx: 30, heightPx: 30 },
      { from: 20, to: 29, topPx: 60, heightPx: 100 },
    ] };
    const layout = paginateSections([section([table])]);
    expect(layout.pages.map(p => p.fragments.map(f => f.kind))).toEqual([['row', 'row'], ['row']]);
    expect(layout.pages[1].fragments[0]).toMatchObject({ from: 20, to: 29, heightPx: 100, overflow: true });
    expect(layout.pages[0].fragments[0].lines[0].topPx).toBe(4);
  });

  it('keeps a single oversized unbreakable object and every following block', () => {
    const object: MeasuredBlock = { id: 'picture', from: 1, to: 2, heightPx: 120 };
    const layout = paginateSections([section([object, paragraph([20], 3)])]);
    expect(layout.pages).toHaveLength(2);
    expect(layout.pages[0].fragments[0]).toMatchObject({ blockId: 'picture', overflow: true });
    expect(layout.pages[1].fragments[0].blockId).toBe('p3');
  });

  it('reports page-local visual lines and Unicode columns at soft wraps and hard breaks', () => {
    const block: MeasuredBlock = { id: 'wrapped', from: 1, to: 12, heightPx: 120, lines: [
      { from: 1, to: 5, topPx: 0, heightPx: 40, text: '가😀나' },
      { from: 5, to: 8, topPx: 40, heightPx: 40, text: '다라마' },
      // A hard break consumes one ProseMirror position between lines.
      { from: 9, to: 12, topPx: 80, heightPx: 40, text: '바사아' },
    ] };
    const layout = paginateSections([section([block])]);
    expect(locateCursor(layout, 4)).toEqual({ page: 1, section: 's0', line: 1, column: 3 });
    expect(locateCursor(layout, 5)).toEqual({ page: 1, section: 's0', line: 2, column: 1 });
    expect(locateCursor(layout, 10)).toEqual({ page: 2, section: 's0', line: 1, column: 2 });
  });

  it('does not mutate measured blocks and rejects invalid body geometry', () => {
    const input = [section([paragraph([30, 30])])];
    const before = JSON.stringify(input);
    paginateSections(input);
    expect(JSON.stringify(input)).toBe(before);
    expect(() => paginateSections([section([], 'bad', { ...page, marginTop: 26 })])).toThrow(/본문|용지/);
  });
});
