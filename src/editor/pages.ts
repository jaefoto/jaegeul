import { Extension, type Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { TableMap } from '@tiptap/pm/tables';
import { measureEditor, sectionPageSettings } from './layout';
import { paginateSections, type PaginatedDocument } from './pagination';

interface PageState { decorations: DecorationSet; layout?: PaginatedDocument; error?: string }
const key = new PluginKey<PageState>('hancraftPages');
export const PAGE_GAP = 24;
export const measuredPages = (editor: Editor) => key.getState(editor.state)?.layout;
export const pageLayoutError = (editor: Editor) => key.getState(editor.state)?.error;

/** Page gaps are view decorations: they never enter the document, clipboard,
 * undo history or HWPX. Measure the original flow before adding them. */
export const PageLayout = Extension.create({
  name: 'pageLayout',
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [new Plugin<PageState>({
      key,
      state: {
        init: () => ({ decorations: DecorationSet.empty }),
        apply: (tr, previous) => tr.getMeta(key) ?? (tr.docChanged ? { decorations: previous.decorations.map(tr.mapping, tr.doc) } : previous),
      },
      props: { decorations: state => key.getState(state)?.decorations },
      view(view) {
        // Headless DOM unit tests have no layout engine. Browser/Electron use real measurements.
        if (typeof ResizeObserver === 'undefined' || typeof Range.prototype.getClientRects !== 'function') return {};
        const printMedia = window.matchMedia('print');
        let frame = 0, stopped = false, measuring = false;
        let measuredSize: { width: number; height: number } | undefined;
        const publish = (state: PageState) => view.dispatch(view.state.tr.setMeta(key, state).setMeta('addToHistory', false));
        const measure = () => {
          frame = 0;
          if (stopped || editor.isDestroyed || view.composing || measuring || printMedia.matches) return;
          measuring = true;
          try {
            publish({ decorations: DecorationSet.empty });
            const settings = sectionPageSettings(view.state.doc.attrs);
            const stageWidth = Math.max(...settings.map(page => page.width)) * 96 / 25.4;
            const firstLeft = (settings[0].marginLeft + settings[0].gutter) * 96 / 25.4;
            const decorations: Decoration[] = [];
            let sectionIndex = 0;
            view.state.doc.forEach((node, position) => {
              const original = /:s(\d+)\./.exec(String(node.attrs.hwpxId ?? ''));
              if (original) sectionIndex = Number(original[1]);
              const page = settings[sectionIndex] ?? settings[0];
              const bodyWidth = (page.width - page.marginLeft - page.gutter - page.marginRight) * 96 / 25.4;
              if (!(bodyWidth > 0)) throw new RangeError('용지의 본문 폭은 0보다 커야 합니다.');
              const dom = view.nodeDOM(position);
              const css = dom instanceof HTMLElement ? getComputedStyle(dom) : undefined;
              const margins = (Number.parseFloat(css?.marginLeft ?? '') || 0) + (Number.parseFloat(css?.marginRight ?? '') || 0);
              const left = (stageWidth - page.width * 96 / 25.4) / 2 + (page.marginLeft + page.gutter) * 96 / 25.4 - firstLeft;
              decorations.push(Decoration.node(position, position + node.nodeSize, {
                class: 'section-view-block', 'data-view-section': `s${sectionIndex}`,
                style: `page:hancraft-s${sectionIndex};--section-view-left:${left}px;--section-view-width:${Math.max(0, bodyWidth - margins)}px`,
              }));
            });
            // Wrapping must use this section's body, before any page gaps exist.
            // DecorationSet.create consumes the array. The stored set must
            // not change when gap widgets are appended for the second pass.
            publish({ decorations: DecorationSet.create(view.state.doc, [...decorations]) });
            // The legacy single-line cell height has no inter-line advance.
            // Detect actual wrapping only after section widths are applied,
            // then measure pagination with the source spacing in place.
            let wrappedCells = false;
            view.state.doc.descendants((node, position) => {
              if (node.type.name !== 'paragraph' || node.attrs.lineSpacing !== 160 || ![null, 'PERCENT'].includes(node.attrs.lineSpacingType)) return;
              const element = view.nodeDOM(position);
              if (!(element instanceof HTMLElement) || !element.closest('td,th')) return;
              const advance = Number.parseFloat(getComputedStyle(element).lineHeight);
              if (advance > 0 && element.offsetHeight > advance * 1.25) {
                decorations.push(Decoration.node(position, position + node.nodeSize, { class: 'source-cell-multiline' })); wrappedCells = true;
              }
            });
            if (wrappedCells) publish({ decorations: DecorationSet.create(view.state.doc, [...decorations]) });
            const sections = measureEditor(editor);
            const layout = paginateSections(sections);
            const paper = view.dom.closest<HTMLElement>('.paper');
            const paperRect = paper?.getBoundingClientRect();
            const scale = paper && paperRect ? paperRect.width / paper.offsetWidth : 1;
            for (let i = 1; i < layout.pages.length; i++) {
              const page = layout.pages[i], previous = layout.pages[i - 1], first = page.fragments[0];
              if (!first) continue;
              const before = sections.find(section => section.id === previous.section)!.page;
              const after = sections.find(section => section.id === page.section)!.page;
              const bottom = (before.marginBottom + (before.footer ?? 0)) * 96 / 25.4;
              const top = (after.marginTop + (after.header ?? 0)) * 96 / 25.4;
              const unused = Math.max(0, previous.bodyHeightPx - previous.usedHeightPx);
              const height = unused + bottom + PAGE_GAP + top;
              const sectionBreak = page.section !== previous.section;
              // A section break separates independent paragraph margins. A
              // widget inside the next paragraph lets its top margin collapse
              // with the previous section's bottom margin, losing one of them.
              // Enter can split one source paragraph into nodes sharing its
              // preservation id. Resolve this fragment's actual top-level
              // position rather than choosing another node by that id.
              const start = view.state.doc.resolve(first.from);
              const position = sectionBreak && start.depth ? start.before(1) : first.from;
              const parent = view.state.doc.resolve(position).parent;
              const row = parent.type.name === 'table';
              const parentDOM = view.domAtPos(position).node;
              const element = parentDOM instanceof HTMLElement ? parentDOM : parentDOM?.parentElement;
              const block = parent.type.name === 'doc' ? view.dom : row ? element?.closest('table') : element?.closest('p');
              const left = paperRect && block ? (paperRect.left - block.getBoundingClientRect().left) / scale : 0;
              const width = paper?.offsetWidth ?? view.dom.offsetWidth;
              decorations.push(Decoration.widget(position, () => {
                const gap = document.createElement(row ? 'tr' : 'span');
                gap.className = `${row ? 'page-gap-row' : 'page-gap'}${page.section !== previous.section ? ' section-gap' : ''}`;
                gap.contentEditable = 'false'; gap.setAttribute('aria-hidden', 'true');
                gap.setAttribute('data-page-number', String(page.number));
                const inner = row ? document.createElement('td') : gap;
                if (row) { (inner as HTMLTableCellElement).colSpan = TableMap.get(parent).width; gap.append(inner); }
                inner.style.cssText = `height:${height}px;--gap-height:${height}px;--gap-top:${unused + bottom}px;--gap-left:${left}px;--gap-width:${width}px`;
                gap.style.page = `hancraft-${page.section}`;
                return gap;
              }, { side: -1, key: `page-${i}-${position}`, ignoreSelection: true }));
            }
            publish({ decorations: DecorationSet.create(view.state.doc, decorations), layout });
          } catch (error) {
            publish({ decorations: DecorationSet.empty, error: error instanceof Error ? error.message : String(error) });
          } finally {
            measuring = false;
            const rect = view.dom.getBoundingClientRect();
            measuredSize = { width: rect.width, height: rect.height };
            view.dom.dispatchEvent(new CustomEvent('hancraft-layout', { bubbles: true }));
          }
        };
        const schedule = () => { if (!frame && !stopped) frame = requestAnimationFrame(measure); };
        const afterPrint = () => { if (!printMedia.matches) schedule(); };
        const observer = new ResizeObserver(() => {
          // Our page gaps resize the editor. Only external size changes need
          // another pass; doc/font/typography changes schedule independently.
          const rect = view.dom.getBoundingClientRect();
          if (!measuredSize || rect.width !== measuredSize.width || rect.height !== measuredSize.height) schedule();
        });
        observer.observe(view.dom);
        view.dom.addEventListener('compositionend', schedule);
        view.dom.addEventListener('hancraft-typography', schedule);
        document.fonts?.ready.then(schedule);
        document.fonts?.addEventListener('loadingdone', schedule);
        printMedia.addEventListener('change', afterPrint);
        schedule();
        return {
          update: (_view, previous) => { if (!measuring && !previous.doc.eq(view.state.doc)) schedule(); },
          destroy: () => { stopped = true; cancelAnimationFrame(frame); observer.disconnect(); view.dom.removeEventListener('compositionend', schedule); view.dom.removeEventListener('hancraft-typography', schedule); document.fonts?.removeEventListener('loadingdone', schedule); printMedia.removeEventListener('change', afterPrint); },
        };
      },
    })];
  },
});
