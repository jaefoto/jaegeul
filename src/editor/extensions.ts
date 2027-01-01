import { Extension, Mark, Node, type Extensions } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TextStyleKit, FontFamily } from '@tiptap/extension-text-style';
import TextAlign from '@tiptap/extension-text-align';
import { TableKit } from '@tiptap/extension-table';
import Placeholder from '@tiptap/extension-placeholder';
import { FindHighlight } from './search';
import { PageLayout } from './pages';
import { SourceTypography } from './typography';
import { closeHistory } from '@tiptap/pm/history';
import { Fragment, Slice, type ResolvedPos } from '@tiptap/pm/model';
import { Plugin } from '@tiptap/pm/state';
import { isLineSpacingType } from '../core/line-spacing';
import { lineSpacingCss } from './format';
import { displayFont } from './font-fallback';

const SourceFontFamily = FontFamily.extend({
  addGlobalAttributes() {
    return [{ types: this.options.types, attributes: { fontFamily: {
      default: null,
      parseHTML: element => element.getAttribute('data-source-font') ?? element.style.fontFamily,
      renderHTML: attributes => {
        if (!attributes.fontFamily) return {};
        const font = displayFont(attributes.fontFamily);
        return { 'data-source-font': attributes.fontFamily, style: `font-family:${font.family}${font.bold ? ';font-weight:700' : ''}` };
      },
    } } }];
  },
});

const HwpxIdentity = Extension.create({
  name: 'hwpxIdentity',
  addGlobalAttributes() {
    return [{ types: ['paragraph', 'heading', 'table', 'tableRow', 'tableCell', 'tableHeader'], attributes: {
      hwpxId: { default: null, keepOnSplit: false, parseHTML: element => element.getAttribute('data-hwpx-id'), renderHTML: attributes => attributes.hwpxId ? { 'data-hwpx-id': attributes.hwpxId } : {} },
    } }];
  },
});

const HwpxObject = Node.create({
  name: 'hwpxObject', group: 'inline', inline: true, atom: true, selectable: true,
  addOptions: () => ({ imageSource: (_key: string): string | undefined => undefined }),
  // Read back from the rendered span so clipboard/drag (HTML parse) keeps the original object reference.
  addAttributes: () => ({
    hwpxRef: { default: null, parseHTML: element => element.getAttribute('data-hwpx-object'), renderHTML: () => ({}) },
    label: { default: '원본 객체', parseHTML: element => element.getAttribute('data-object-label') || element.textContent || '원본 객체', renderHTML: () => ({}) },
    ...Object.fromEntries(['imageKey', 'imageWidth', 'imageHeight'].map(name => [name, {
      default: null, renderHTML: () => ({}),
      parseHTML: (element: HTMLElement) => {
        const value = element.getAttribute(`data-${name}`);
        return name === 'imageKey' ? value : value && Number(value) > 0 && Number(value) < 10000 ? Number(value) : null;
      },
    }])),
  }),
  parseHTML: () => [{ tag: 'span[data-hwpx-object]' }],
  renderHTML({ node }) {
    const src = this.options.imageSource(node.attrs.imageKey);
    const image = src && /^data:image\/(png|jpeg|gif|bmp|webp);base64,/.test(src);
    const attributes = { 'data-hwpx-object': node.attrs.hwpxRef, 'data-object-label': node.attrs.label, class: image ? 'source-picture' : 'opaque-object', contenteditable: 'false', title: '원본 데이터를 보존하는 객체입니다.' };
    if (!image) return ['span', attributes, node.attrs.label];
    return ['span', { ...attributes, 'data-imageKey': node.attrs.imageKey, 'data-imageWidth': node.attrs.imageWidth, 'data-imageHeight': node.attrs.imageHeight },
      ['img', { src, alt: node.attrs.label, width: dimension(node.attrs.imageWidth) || undefined, height: dimension(node.attrs.imageHeight) || undefined, draggable: 'false' }]];
  },
});

// Invisible mark carrying the text's original character shape, so edited text keeps attributes the editor
// does not show (letter spacing, width ratio, ...). Rendered as a data attribute so copy/paste keeps it.
const HwpxChar = Mark.create({
  name: 'hwpxChar',
  addProseMirrorPlugins() {
    const shape = this.type;
    return [new Plugin({ props: {
      transformPasted(slice, view) {
        // Only open paragraph edges join the destination. Preserve interior
        // paragraphs and whole tables, including the marks in their cells.
        const { $from, $to } = view.state.selection;
        let content = slice.content;
        const align = (index: number, at: ResolvedPos) => {
          const paragraph = content.child(index);
          if (!paragraph.isTextblock) return;
          const tableSegment = shape.isInSet(at.marks())?.attrs.tableSegment ?? null;
          const runs = paragraph.content.content.map(node => {
            const original = shape.isInSet(node.marks);
            if (!original || original.attrs.tableSegment === tableSegment) return node;
            const mark = shape.create({ ...original.attrs, tableSegment });
            return node.mark(mark.addToSet(node.marks));
          });
          content = content.replaceChild(index, paragraph.copy(Fragment.fromArray(runs)));
        };
        if (slice.openStart) align(0, $from);
        if (slice.openEnd && (!slice.openStart || content.childCount > 1)) align(content.childCount - 1, $to);
        return content === slice.content ? slice : new Slice(content, slice.openStart, slice.openEnd);
      },
    } })];
  },
  addAttributes: () => ({
    ref: { default: null, parseHTML: element => element.getAttribute('data-hwpx-char'), renderHTML: attributes => attributes.ref ? { 'data-hwpx-char': attributes.ref } : {} },
    fontSpace: { default: null, parseHTML: element => element.hasAttribute('data-hwpx-font-space') ? element.getAttribute('data-hwpx-font-space') === 'true' : null, renderHTML: a => typeof a.fontSpace === 'boolean' ? { 'data-hwpx-font-space': String(a.fontSpace) } : {} },
    tableSegment: {
      default: null,
      parseHTML: element => {
        const segment = Number(element.getAttribute('data-hwpx-table-segment'));
        return Number.isSafeInteger(segment) && segment > 0 ? segment : null;
      },
      renderHTML: a => a.tableSegment ? { 'data-hwpx-table-segment': String(a.tableSegment) } : {},
    },
  }),
  parseHTML: () => [{ tag: 'span[data-hwpx-char]' }],
  renderHTML: ({ HTMLAttributes }) => ['span', HTMLAttributes, 0],
});

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    hwpxHighlight: {
      setHighlight: (attributes: { color: string }) => ReturnType;
      toggleHighlight: (attributes: { color: string }) => ReturnType;
      unsetHighlight: () => ReturnType;
    };
    hwpxPage: { setPageSettings: (settings: Record<string, number>) => ReturnType; insertPageBreak: () => ReturnType };
  }
}

// 형광펜 (HWPX markpenBegin/End). Separate from textStyle.backgroundColor, which is the character shade colour.
const Highlight = Mark.create({
  name: 'highlight',
  addAttributes: () => ({ color: {
    default: '#FFFF00',
    parseHTML: element => element.getAttribute('data-color') || element.style.backgroundColor || '#FFFF00',
    renderHTML: attributes => ({ 'data-color': attributes.color, style: `background-color: ${attributes.color}; color: inherit` }),
  } }),
  parseHTML: () => [{ tag: 'mark' }],
  renderHTML: ({ HTMLAttributes }) => ['mark', HTMLAttributes, 0],
  addCommands() {
    return {
      setHighlight: attributes => ({ commands }) => commands.setMark(this.name, attributes),
      toggleHighlight: attributes => ({ commands }) => commands.toggleMark(this.name, attributes),
      unsetHighlight: () => ({ commands }) => commands.unsetMark(this.name),
    };
  },
});

// Paragraph shape: spacing is % for PERCENT, pt otherwise. null keeps the original shape.
const points = (css: string): [string, (v: number) => string, (s: string) => number | null] =>
  [css, v => `${v}pt`, s => /^-?\d+(\.\d+)?pt$/.test(s) ? parseFloat(s) : null];
const PARAGRAPH_SHAPE: Record<string, [string, (v: number) => string, (s: string) => number | null]> = {
  lineSpacing: ['line-height', v => String(v / 100), s => /^\d+(\.\d+)?$/.test(s) ? Math.round(parseFloat(s) * 100) : null],
  marginLeft: points('margin-left'), marginRight: points('margin-right'), textIndent: points('text-indent'),
  spaceBefore: points('margin-top'), spaceAfter: points('margin-bottom'),
};
const HwpxParagraphShape = Extension.create({
  name: 'hwpxParagraphShape',
  // The exact value also goes in a data attribute: copy/paste must not depend on how CSS margins get re-serialised.
  addGlobalAttributes: () => [{ types: ['paragraph'], attributes: { lineSpacingType: {
    default: null,
    parseHTML: (element: HTMLElement) => {
      const type = element.getAttribute('data-line-spacing-type');
      return isLineSpacingType(type) ? type : null;
    },
    renderHTML: (attributes: Record<string, unknown>) => isLineSpacingType(attributes.lineSpacingType) ? { 'data-line-spacing-type': attributes.lineSpacingType } : {},
  }, ...Object.fromEntries(Object.entries(PARAGRAPH_SHAPE).map(([name, [css, toCss, fromCss]]) => {
    const data = `data-${name.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`;
    return [name, {
      default: null,
      parseHTML: (element: HTMLElement) => {
        const exact = Number.parseFloat(element.getAttribute(data) ?? '');
        if (Number.isFinite(exact)) return exact;
        const value = fromCss(element.style.getPropertyValue(css));
        if (name !== 'marginLeft' || value === null) return value;
        // Plain CSS (another program): keep what it looked like — its margin already includes the hang.
        const indent = fromCss(element.style.getPropertyValue('text-indent'));
        return indent !== null && indent < 0 ? Math.max(0, Math.round((value + indent) * 100) / 100) : value;
      },
      renderHTML: (attributes: Record<string, unknown>) => {
        const value = attributes[name];
        // The word processor's hanging indent (negative indent) keeps line 1 at the margin and moves later lines in;
        // CSS moves line 1 out instead, so the drawn left margin grows by the hang. Data attributes keep exact values.
        const hang = name === 'marginLeft' && typeof attributes.textIndent === 'number' ? Math.max(0, -attributes.textIndent) : 0;
        if (typeof value !== 'number') return hang ? { style: `${css}: ${toCss(hang)}` } : {};
        const cssValue = name === 'lineSpacing' ? lineSpacingCss(attributes.lineSpacingType, value) : toCss(value + hang);
        return { style: `${css}: ${cssValue}${name === 'lineSpacing' ? `;--hwpx-line-height:${cssValue}` : ''}`, [data]: String(value) };
      },
    }];
  })) } }],
});

// Section 0 page size and margins (mm) as a document attribute, so page setup is one undoable step.
const HwpxPage = Extension.create({
  name: 'hwpxPage',
  addGlobalAttributes: () => [{ types: ['doc'], attributes: Object.fromEntries(['pageSettings', 'hwpxDefaultStyle', 'hwpxSections', 'hwpxStyles'].map(key => [key, { default: null, rendered: false }])) }],
  addCommands: () => ({
    setPageSettings: settings => ({ tr, state, dispatch }) => {
      if (dispatch) tr.setDocAttribute('pageSettings', { ...(state.doc.attrs.pageSettings ?? {}), ...settings });
      return true;
    },
    insertPageBreak: () => ({ tr, chain }) => {
      closeHistory(tr);
      return chain().deleteSelection().splitBlock().updateAttributes('paragraph', { pageBreakBefore: true }).run();
    },
  }),
});

// Display-only source geometry survives the schema and HTML clipboard. The writer
// compares semantic edits separately and keeps untouched XML/ZIP bytes verbatim.
const layoutAttribute = (name: string, css: (value: Record<string, number | string>) => string) => ({
  default: null,
  parseHTML: (element: HTMLElement) => {
    try { const value = JSON.parse(element.getAttribute(name) ?? 'null'); return value && typeof value === 'object' && !Array.isArray(value) ? value : null; }
    catch { return null; }
  },
  renderHTML: (attributes: Record<string, unknown>) => {
    const value = attributes[name === 'data-hwpx-table-layout' ? 'hwpxTableLayout' : 'hwpxCellLayout'];
    return value && typeof value === 'object' ? { [name]: JSON.stringify(value), style: css(value as Record<string, number | string>) } : {};
  },
});
const dimension = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
const HwpxLayout = Extension.create({
  name: 'hwpxLayout',
  addGlobalAttributes: () => [
    { types: ['paragraph'], attributes: {
      // New paragraphs (including after a table and plain HTML paste) use the
      // package's default style reference; explicit imported IDs remain intact.
      hwpxStyleId: { default: '0', parseHTML: element => element.getAttribute('data-hwpx-style') ?? '0', renderHTML: a => a.hwpxStyleId ? { 'data-hwpx-style': a.hwpxStyleId } : {} },
      hwpxStyleParaPrId: { default: null, parseHTML: element => element.getAttribute('data-hwpx-style-para'), renderHTML: a => a.hwpxStyleParaPrId !== null ? { 'data-hwpx-style-para': a.hwpxStyleParaPrId } : {} },
      hwpxTabStop: { default: null, parseHTML: element => Number(element.getAttribute('data-hwpx-tab-stop')) || null, renderHTML: a => typeof a.hwpxTabStop === 'number' ? { 'data-hwpx-tab-stop': a.hwpxTabStop, style: `tab-size:${a.hwpxTabStop}pt` } : {} },
      pageBreakBefore: { default: false, parseHTML: element => element.getAttribute('data-page-break-before') === 'true', renderHTML: a => a.pageBreakBefore ? { 'data-page-break-before': 'true', style: 'break-before:page' } : {} },
    } },
    // TableView updates width/min-width when rows change. Keep source width in a
    // CSS property it does not overwrite, including after selection/row updates.
    { types: ['table'], attributes: { hwpxTableLayout: layoutAttribute('data-hwpx-table-layout', value => `--hwpx-table-width:${dimension(value.width)}px;width:${dimension(value.width)}px;min-width:0;border-spacing:${dimension(value.cellSpacing)}px;margin:${['Top', 'Right', 'Bottom', 'Left'].map(side => `${dimension(value[`margin${side}`])}px`).join(' ')}${/^#[\da-f]{6}$/i.test(String(value.backgroundColor)) ? `;background-color:${value.backgroundColor}` : ''}`) } },
    { types: ['tableCell', 'tableHeader'], attributes: { hwpxCellLayout: layoutAttribute('data-hwpx-cell-layout', value => {
      const align = ['top', 'middle', 'bottom'].includes(String(value.verticalAlign)) ? value.verticalAlign : 'top';
      const background = /^#[\da-f]{6}$/i.test(String(value.backgroundColor)) ? `;background-color:${value.backgroundColor}` : '';
      const borders = value.borderTopWidth !== undefined ? ';border:0;position:relative;--hwpx-cell-border-display:block;' + ['Top', 'Right', 'Bottom', 'Left'].map(side => {
        const line = ['solid', 'dashed', 'dotted', 'double', 'ridge', 'groove', 'outset', 'inset'].includes(String(value[`border${side}Style`])) ? value[`border${side}Style`] : 'solid';
        const colour = /^#[\da-f]{6}$/i.test(String(value[`border${side}Color`])) ? value[`border${side}Color`] : '#000000';
        return `--hwpx-border-${side.toLowerCase()}:${dimension(value[`border${side}Width`])}px ${line} ${colour}`;
      }).join(';') : '';
      return `width:${dimension(value.width)}px;height:${dimension(value.height)}px;padding:${['Top', 'Right', 'Bottom', 'Left'].map(side => `${dimension(value[`padding${side}`])}px`).join(' ')};vertical-align:${align}${borders}${background}`;
    }) } },
  ],
});

export function createEditorExtensions(options?: { imageSource: (key: string) => string | undefined }): Extensions {
  return [
    StarterKit.configure({ heading: false, link: false, code: false, codeBlock: false, blockquote: false, horizontalRule: false, bulletList: false, orderedList: false, listItem: false, listKeymap: false, trailingNode: false }),
    TextStyleKit.configure({ fontFamily: false }), SourceFontFamily,
    TextAlign.configure({ types: ['heading', 'paragraph'], defaultAlignment: 'left' }),
    TableKit.configure({ table: { resizable: false, allowTableNodeSelection: true } }),
    Placeholder.configure({ placeholder: '여기에 생각을 적어 보세요…' }),
    HwpxIdentity, HwpxObject.configure(options), HwpxChar, Highlight, HwpxParagraphShape, HwpxPage, HwpxLayout, FindHighlight, SourceTypography, PageLayout,
  ];
}
