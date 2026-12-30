/** All measurements are unzoomed CSS pixels (96px/in), never device pixels.
 * Page geometry is physical mm. Positions are ProseMirror UTF-16 positions. */
export interface PageGeometry { height: number; marginTop: number; marginBottom: number; header?: number; footer?: number }
export interface MeasuredLine { from: number; to: number; topPx: number; heightPx: number; text?: string }
export interface MeasuredRow { from: number; to: number; topPx: number; heightPx: number; lines?: MeasuredLine[] }
export interface MeasuredBlock {
  id: string; from: number; to: number; heightPx: number; pageBreakBefore?: boolean;
  /** Paragraph lines are relative to the block. Row lines are relative to their row. */
  lines?: MeasuredLine[]; rows?: MeasuredRow[];
}
export interface MeasuredSection { id: string; page: PageGeometry; blocks: MeasuredBlock[] }
export interface PlacedLine extends MeasuredLine { line: number }
export interface PageFragment {
  blockId: string; kind: 'line' | 'row' | 'block'; from: number; to: number;
  /** sourceTopPx is the start of this slice within the original measured block. */
  sourceTopPx: number; topPx: number; heightPx: number; overflow: boolean; lines: PlacedLine[];
}
export interface MeasuredPage { number: number; section: string; bodyHeightPx: number; usedHeightPx: number; fragments: PageFragment[] }
export interface PaginatedDocument { pages: MeasuredPage[] }
export interface CursorLocation { page: number; section: string; line: number; column: number }

const EPSILON = 1e-7;
const finitePositive = (n: number) => Number.isFinite(n) && n > 0;
export function pageBodyHeightPx(page: PageGeometry): number {
  const margins = [page.marginTop, page.marginBottom, page.header ?? 0, page.footer ?? 0];
  if (!finitePositive(page.height) || margins.some(v => !Number.isFinite(v) || v < 0)) throw new RangeError('용지 높이와 여백을 확인해 주세요.');
  const body = (page.height - margins.reduce((sum, n) => sum + n, 0)) * 96 / 25.4;
  if (!finitePositive(body)) throw new RangeError('용지의 본문 높이는 0보다 커야 합니다.');
  return body;
}

/** Measured line or row boundaries are the only safe split points. A taller indivisible
 * row/object stays visible on one page and is marked overflow, never discarded or guessed apart. */
export function paginateSections(sections: readonly MeasuredSection[]): PaginatedDocument {
  const pages: MeasuredPage[] = [];
  for (const section of sections) {
    const bodyHeightPx = pageBodyHeightPx(section.page);
    const addPage = () => {
      const page: MeasuredPage = { number: pages.length + 1, section: section.id, bodyHeightPx, usedHeightPx: 0, fragments: [] };
      pages.push(page);
      return page;
    };
    let page = addPage();
    for (const block of section.blocks) {
      if (!Number.isFinite(block.heightPx) || block.heightPx < 0) throw new RangeError('실측 블록 높이를 확인해 주세요.');
      if (block.pageBreakBefore && page.fragments.length) page = addPage();
      const kind = block.rows?.length ? 'row' : block.lines?.length ? 'line' : 'block';
      const units = kind === 'row' ? block.rows! : kind === 'line' ? block.lines! : [{ ...block, topPx: 0 }];
      for (let i = 0; i < units.length; i++) {
        const unit = units[i];
        const sourceTopPx = i === 0 ? 0 : unit.topPx;
        const sourceEndPx = units[i + 1]?.topPx ?? block.heightPx;
        if (!Number.isFinite(unit.topPx) || !Number.isFinite(unit.heightPx) || unit.topPx < 0 || unit.heightPx < 0
          || sourceEndPx + EPSILON < unit.topPx + unit.heightPx || sourceTopPx > sourceEndPx)
          throw new RangeError('실측 줄·행의 순서와 높이를 확인해 주세요.');
        const heightPx = sourceEndPx - sourceTopPx;
        if (page.fragments.length && page.usedHeightPx + heightPx > bodyHeightPx + EPSILON) page = addPage();
        const topPx = page.usedHeightPx;
        const measuredLines = kind === 'line' ? [unit as MeasuredLine]
          : kind === 'row' ? ((unit as MeasuredRow).lines ?? []).map(line => ({ ...line, topPx: unit.topPx + line.topPx })) : [];
        const lines = measuredLines.map(line => ({ ...line, topPx: topPx + line.topPx - sourceTopPx, line: 0 }));
        page.fragments.push({ blockId: block.id, kind, from: unit.from, to: unit.to, sourceTopPx, topPx, heightPx,
          overflow: heightPx > bodyHeightPx + EPSILON, lines });
        page.usedHeightPx += heightPx;
      }
    }
  }
  for (const page of pages) {
    const lines = page.fragments.flatMap(fragment => fragment.lines).sort((a, b) => a.topPx - b.topPx || a.from - b.from);
    let number = 0, previousTop = -Infinity;
    for (const line of lines) {
      if (Math.abs(line.topPx - previousTop) > 0.5) { number++; previousTop = line.topPx; }
      line.line = number;
    }
  }
  return { pages };
}

/** At a shared soft-wrap position, the following line wins. Column counts Unicode
 * code points when text was measured; without text it is explicitly a UTF-16 offset. */
export function locateCursor(layout: PaginatedDocument, position: number): CursorLocation | null {
  if (!Number.isFinite(position) || !layout.pages.length) return null;
  const entries = layout.pages.flatMap(page => page.fragments.flatMap(fragment =>
    (fragment.lines.length ? fragment.lines : [{ from: fragment.from, to: fragment.to, topPx: fragment.topPx, heightPx: fragment.heightPx, line: 1 }])
      .map(line => ({ page, line }))));
  if (!entries.length) return { page: layout.pages[0].number, section: layout.pages[0].section, line: 1, column: 1 };
  const distance = (line: MeasuredLine) => Math.max(line.from - position, position - line.to, 0);
  const entry = entries.reduce((best, candidate) => distance(candidate.line) < distance(best.line)
    || (distance(candidate.line) === distance(best.line) && candidate.line.from > best.line.from) ? candidate : best);
  const offset = Math.max(0, Math.min(position, entry.line.to) - entry.line.from);
  const column = ('text' in entry.line && typeof entry.line.text === 'string' ? Array.from(entry.line.text.slice(0, offset)).length : offset) + 1;
  return { page: entry.page.number, section: entry.page.section, line: entry.line.line, column };
}
