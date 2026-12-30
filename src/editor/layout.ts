import type { Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { MeasuredBlock, MeasuredLine, MeasuredSection, PageGeometry } from './pagination';
import { defaultPageSettings, type PageSettings } from './format';

/** Displayed mm axes, including the live first-section page edit. */
export function sectionPageSettings(attrs: Record<string, any>): PageSettings[] {
  const fallback = { ...defaultPageSettings, ...attrs.pageSettings };
  const metadata = Array.isArray(attrs.hwpxSections) && attrs.hwpxSections.length ? attrs.hwpxSections : [{}];
  return metadata.map((section: { pageSettings?: Partial<PageSettings> }, i: number) =>
    ({ ...fallback, ...section.pageSettings, ...(i === 0 ? attrs.pageSettings : {}) }));
}

/** Call after fonts/layout settle, with pagination gap decorations removed. Read-only:
 * positions come from ProseMirror, wrapping from actual DOM Ranges, units are 100% CSS px. */
export function measureEditor(editor: Editor): MeasuredSection[] {
  const { view } = editor;
  const root = view.dom;
  const style = getComputedStyle(root);
  const px = (value: string) => Number.parseFloat(value) || 0;
  const borderBox = px(style.width) + (style.boxSizing === 'border-box' ? 0
    : px(style.paddingLeft) + px(style.paddingRight) + px(style.borderLeftWidth) + px(style.borderRightWidth));
  const scale = borderBox > 0 ? root.getBoundingClientRect().width / borderBox : 1;
  if (!(scale > 0)) throw new RangeError('편집기가 표시된 뒤 쪽을 측정해 주세요.');
  const settings = sectionPageSettings(view.state.doc.attrs);
  const fallback: PageGeometry = settings[0];
  const sections: MeasuredSection[] = settings.map((page, i) => ({ id: `s${i}`, page, blocks: [] }));
  const getSection = (index: number) => {
    while (sections.length <= index) sections.push({ id: `s${sections.length}`, page: { ...fallback }, blocks: [] });
    return sections[index];
  };
  getSection(0);
  const elementAt = (position: number) => {
    const dom = view.nodeDOM(position);
    if (!(dom instanceof HTMLElement)) throw new RangeError(`문서 위치 ${position}의 화면을 측정하지 못했습니다.`);
    return dom;
  };
  const context = document.createElement('canvas').getContext('2d');
  const fontStyles = new WeakMap<HTMLElement, { font: string; advance: number }>();
  const fontMetrics = new Map<string, TextMetrics>();
  const inlineMetrics = (element: HTMLElement, text: string) => {
    if (!context) return;
    let fontStyle = fontStyles.get(element);
    if (!fontStyle) {
      const css = getComputedStyle(element);
      // Measure at the rendered size so Chromium rounds font metrics exactly
      // as it does in the zoomed Range, including fallback glyph faces.
      fontStyle = { font: `${css.fontStyle} ${css.fontWeight} ${px(css.fontSize) * scale}px ${css.fontFamily}`,
        advance: px(css.lineHeight) * scale };
      fontStyles.set(element, fontStyle);
    }
    const key = `${fontStyle.font}\0${text}`;
    let metrics = fontMetrics.get(key);
    if (!metrics) { context.font = fontStyle.font; metrics = context.measureText(text); fontMetrics.set(key, metrics); }
    if (!Number.isFinite(metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent)) return;
    const ascent = metrics.fontBoundingBoxAscent, descent = metrics.fontBoundingBoxDescent;
    return { ascent, above: ascent + ((fontStyle.advance || ascent + descent) - ascent - descent) / 2 };
  };

  const paragraphLines = (node: ProseMirrorNode, position: number, element: HTMLElement): MeasuredLine[] => {
    const paragraphTop = element.getBoundingClientRect().top;
    const strut = inlineMetrics(element, 'M');
    const groups: { from: number; to: number; top: number; glyphTop: number; bottom: number; baseline?: number; text: string }[] = [];
    let forceNew = false;
    const add = (from: number, to: number, text: string, rect: { top: number; bottom: number }, metrics?: { ascent: number; above: number }) => {
      const last = groups.at(-1);
      const baseline = metrics ? rect.top + metrics.ascent : undefined;
      const top = baseline !== undefined && metrics ? baseline - Math.max(metrics.above, strut?.above ?? metrics.above) : rect.top;
      // Glyph boxes may overlap by most of their height at legal 50% spacing.
      // Actual font baselines distinguish those lines and still align mixed
      // sizes/families on the same line. Non-text atoms retain box overlap.
      const separate = baseline !== undefined && last?.baseline !== undefined
        ? Math.abs(baseline - last.baseline) > .05
        : last && (rect.top >= last.bottom - .5 * scale || rect.bottom <= last.glyphTop + .5 * scale);
      if (!last || forceNew || separate) {
        groups.push({ from, to, text, top, glyphTop: rect.top, bottom: rect.bottom, baseline });
      } else {
        last.to = to; last.text += text; last.top = Math.min(last.top, top);
        last.glyphTop = Math.min(last.glyphTop, rect.top); last.bottom = Math.max(last.bottom, rect.bottom);
        last.baseline ??= baseline;
      }
      forceNew = false;
    };
    const caret = (position: number) => view.coordsAtPos(position);
    node.forEach((child, offset) => {
      const from = position + 1 + offset;
      if (child.type.name === 'hardBreak') {
        if (!groups.length || forceNew) add(from, from, '', caret(from));
        forceNew = true;
      } else if (child.isText) {
        let at = from;
        for (const character of child.text!) {
          const end = at + character.length;
          const startDOM = view.domAtPos(at, 1), endDOM = view.domAtPos(end, -1);
          const range = document.createRange();
          range.setStart(startDOM.node, startDOM.offset); range.setEnd(endDOM.node, endDOM.offset);
          const rect = Array.from(range.getClientRects()).find(rect => rect.height > 0 && rect.width > 0) ?? range.getBoundingClientRect();
          const parent = startDOM.node.nodeType === Node.TEXT_NODE ? startDOM.node.parentElement : startDOM.node as HTMLElement;
          add(at, end, character, rect.height > 0 ? rect : caret(at), parent && rect.height > 0 ? inlineMetrics(parent, character) : undefined);
          at = end;
        }
      } else {
        const dom = view.nodeDOM(from);
        const rect = dom instanceof HTMLElement ? dom.getBoundingClientRect() : caret(from);
        add(from, from + child.nodeSize, '\ufffc', rect);
      }
    });
    if (!groups.length || forceNew) add(position + node.nodeSize - 1, position + node.nodeSize - 1, '', caret(position + node.nodeSize - 1));
    // Range boxes describe font glyph metrics and can extend outside a line's
    // flow box (especially with source typographic ascent/trailing leading).
    // Pagination slices use the paragraph advance, not overflowing ink. Apply
    // the same clipped boundary to both top and height, retaining every range.
    const bottom = element.getBoundingClientRect().bottom;
    // Font raster rounding can shift every inferred boundary by the same
    // fraction of a pixel. Anchor the first flow line to its actual paragraph.
    const origin = paragraphTop - groups[0].top;
    const boundary = (top: number) => Math.min(bottom, Math.max(paragraphTop, top + origin));
    return groups.map((group, i) => ({ from: group.from, to: group.to, text: group.text,
      topPx: (boundary(group.top) - paragraphTop) / scale,
      heightPx: Math.max(0, ((groups[i + 1] ? boundary(groups[i + 1].top) : bottom) - boundary(group.top)) / scale) }));
  };

  let sectionIndex = 0;
  const records: { element: HTMLElement; block: MeasuredBlock; section: MeasuredSection }[] = [];
  view.state.doc.forEach((node, position) => {
    const original = /:s(\d+)\./.exec(String(node.attrs.hwpxId ?? ''));
    if (original) sectionIndex = Number(original[1]);
    const section = getSection(sectionIndex);
    const element = elementAt(position), rect = element.getBoundingClientRect();
    const block: MeasuredBlock = { id: String(node.attrs.hwpxId ?? `new:${position}`), from: position + 1,
      to: position + node.nodeSize - 1, heightPx: rect.height / scale, pageBreakBefore: node.attrs.pageBreakBefore === true };
    if (node.isTextblock) block.lines = paragraphLines(node, position, element);
    else if (node.type.name === 'table') {
      block.rows = [];
      let groupEnd = 0;
      node.forEach((row, offset, index) => {
        const rowPosition = position + 1 + offset, rowElement = elementAt(rowPosition), rowRect = rowElement.getBoundingClientRect();
        const lines: MeasuredLine[] = [];
        row.descendants((child, offset) => {
          if (!child.isTextblock) return true;
          const childPosition = rowPosition + 1 + offset, childElement = elementAt(childPosition);
          const top = (childElement.getBoundingClientRect().top - rowRect.top) / scale;
          lines.push(...paragraphLines(child, childPosition, childElement).map(line => ({ ...line, topPx: line.topPx + top })));
          return false;
        });
        const measured = { from: rowPosition, to: rowPosition + row.nodeSize, topPx: (rowRect.top - rect.top) / scale,
          heightPx: rowRect.height / scale, lines };
        const previous = block.rows!.at(-1);
        // A gap TR counts toward HTML rowspan. Keep every transitively connected
        // set of spanned rows together so a page boundary cannot change the grid.
        if (previous && index < groupEnd) {
          previous.to = measured.to;
          previous.heightPx = measured.topPx + measured.heightPx - previous.topPx;
          previous.lines!.push(...lines.map(line => ({ ...line, topPx: line.topPx + measured.topPx - previous.topPx })));
        } else block.rows!.push(measured);
        row.forEach(cell => {
          const span = Number(cell.attrs.rowspan);
          groupEnd = Math.max(groupEnd, index + (Number.isInteger(span) && span > 1 ? span : 1));
        });
      });
    }
    records.push({ element, block, section });
  });
  records.forEach(({ element, block, section }, i) => {
    const rect = element.getBoundingClientRect(), next = records[i + 1];
    const css = getComputedStyle(element);
    const before = section.blocks.length ? 0 : px(css.marginTop);
    // Actual adjacent tops include collapsed margins; do not add both CSS margins again.
    block.heightPx = Math.max(block.heightPx, next?.section === section ? (next.element.getBoundingClientRect().top - rect.top) / scale
      : block.heightPx + px(css.marginBottom)) + before;
    if (block.lines) block.lines = block.lines.map(line => ({ ...line, topPx: line.topPx + before }));
    if (block.rows) block.rows = block.rows.map(row => ({ ...row, topPx: row.topPx + before }));
    section.blocks.push(block);
  });
  return sections;
}
