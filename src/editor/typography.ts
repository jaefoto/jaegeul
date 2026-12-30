import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { baselineDecorations } from './baseline';

interface TypographyState { decorations: DecorationSet; signature: string | null }
const key = new PluginKey<TypographyState>('hancraftTypography');

/** OWPML useFontSpace=false means a half-em ordinary space, not the font's
 * intrinsic U+0020 advance. View decorations preserve text, marks and history.
 * Official help: format/font/fonts_expanded.htm, "글꼴에 어울리는 빈칸". */
export const SourceTypography = Extension.create({
  name: 'sourceTypography',
  addProseMirrorPlugins() {
    return [new Plugin<TypographyState>({
      key,
      state: {
        init: () => ({ decorations: DecorationSet.empty, signature: '' }),
        apply: (tr, previous) => tr.getMeta(key) ?? (tr.docChanged
          ? { decorations: previous.decorations.map(tr.mapping, tr.doc), signature: null } : previous),
      },
      props: { decorations: state => key.getState(state)?.decorations },
      view(view) {
        // DOM-only test environments do not provide font measurement.
        if (!document.fonts || typeof requestAnimationFrame === 'undefined') return {};
        const context = document.createElement('canvas').getContext('2d');
        if (!context) return {};
        const baselineStyle = document.createElement('style');
        document.head.append(baselineStyle);
        let frame = 0, generation = 0, stopped = false;
        const measure = async () => {
          frame = 0;
          if (stopped || view.isDestroyed || view.composing) return;
          const measuredGeneration = generation;
          const measuredDoc = view.state.doc;
          const baseline = await baselineDecorations(view);
          if (stopped || view.isDestroyed || view.composing) return;
          if (measuredGeneration !== generation) return;
          if (!view.state.doc.eq(measuredDoc)) { schedule(); return; }
          const decorations: Decoration[] = [...baseline.decorations], signatures: string[] = [...baseline.signatures];
          const advances = new Map<string, number>();
          const defaultFontSpace = view.state.doc.attrs.hwpxDefaultStyle?.fontSpace ?? true;
          const blocks = new Map<number, { size: number; uniform: boolean; spacing?: string; runs: { position: number; text: string; spacing: string }[] }>();
          view.state.doc.descendants((node, position) => {
            if (!node.isText || !node.text?.includes(' ')) return;
            const resolved = view.state.doc.resolve(position), blockPosition = resolved.before();
            let block = blocks.get(blockPosition);
            if (!block) {
              block = { size: resolved.parent.nodeSize, uniform: !/[^\S ]/.test(resolved.parent.textContent)
                && resolved.parent.content.content.every(child => child.isText || child.type.name === 'hardBreak'), runs: [] };
              blocks.set(blockPosition, block);
            }
            const fontSpace = node.marks.find(mark => mark.type.name === 'hwpxChar')?.attrs.fontSpace ?? defaultFontSpace;
            if (fontSpace !== false) { block.uniform = false; return; }
            // Resolve inside the text, so a preceding run's size/weight cannot leak in.
            const dom = view.domAtPos(position + 1, -1).node;
            const element = dom.nodeType === Node.TEXT_NODE ? dom.parentElement : dom as HTMLElement;
            if (!element) { block.uniform = false; return; }
            const style = getComputedStyle(element);
            const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
            let nativeSpace = advances.get(font);
            if (nativeSpace === undefined) {
              context.font = font;
              nativeSpace = context.measureText(' ').width;
              advances.set(font, nativeSpace);
            }
            const adjustment = Number.parseFloat(style.fontSize) / 2 - nativeSpace;
            if (!Number.isFinite(adjustment) || Math.abs(adjustment) < 0.001) { block.uniform = false; return; }
            const spacing = adjustment.toFixed(5);
            if (block.spacing !== undefined && block.spacing !== spacing) block.uniform = false;
            block.spacing ??= spacing;
            block.runs.push({ position, text: node.text, spacing });
          });
          for (const [position, block] of blocks) {
            if (block.uniform && block.spacing !== undefined) {
              // A uniform paragraph can inherit spacing without wrapping/moving text DOM.
              decorations.push(Decoration.node(position, position + block.size, { class: 'hancraft-font-space', style: `word-spacing:${block.spacing}px` }));
              signatures.push(`block:${position}:${position + block.size}:${block.spacing}`);
              continue;
            }
            for (const run of block.runs) {
              let start = 0;
              // Mixed paragraphs retain run-level spacing; other whitespace stays native.
              for (const boundary of run.text.matchAll(/[^\S ]|$/g)) {
                const end = boundary.index;
                if (run.text.slice(start, end).includes(' ')) {
                  const from = run.position + start, to = run.position + end;
                  decorations.push(Decoration.inline(from, to, { class: 'hancraft-font-space', style: `word-spacing:${run.spacing}px` }));
                  signatures.push(`${from}:${to}:${run.spacing}`);
                }
                start = end + boundary[0].length;
              }
            }
          }
          const signature = signatures.join(';');
          if (signature === key.getState(view.state)?.signature) return;
          baselineStyle.textContent = baseline.rules.join('\n');
          view.dispatch(view.state.tr.setMeta(key, { decorations: DecorationSet.create(view.state.doc, decorations), signature }).setMeta('addToHistory', false));
          view.dom.dispatchEvent(new Event('hancraft-typography'));
        };
        const schedule = () => { if (!stopped) { generation++; cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); } };
        const observer = new MutationObserver(records => {
          // React may update the document's inherited font after the document transaction.
          if (records.some(record => record.target === view.dom || (record.target as Element).classList?.contains('paper'))) schedule();
        });
        observer.observe(view.dom, { attributes: true, attributeFilter: ['style'] });
        const paper = view.dom.closest('.paper');
        if (paper) observer.observe(paper, { attributes: true, attributeFilter: ['style'] });
        view.dom.addEventListener('compositionend', schedule);
        document.fonts.ready.then(schedule);
        document.fonts.addEventListener('loadingdone', schedule);
        schedule();
        return {
          update: (_view, previous) => { if (!previous.doc.eq(view.state.doc)) schedule(); },
          destroy: () => { stopped = true; cancelAnimationFrame(frame); observer.disconnect(); baselineStyle.remove(); view.dom.removeEventListener('compositionend', schedule); document.fonts.removeEventListener('loadingdone', schedule); },
        };
      },
    })];
  },
});
