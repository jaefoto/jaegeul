import type { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { validLineSpacing, type LineSpacingType } from '../core/line-spacing';

export interface CharacterStyle {
  fontFamily: string; fontSize: number; color: string; backgroundColor: string;
  bold: boolean; italic: boolean; underline: boolean; strike: boolean;
}
export interface ParagraphStyle {
  textAlign: string; lineSpacing: number; lineSpacingType: LineSpacingType; marginLeft: number; marginRight: number;
  textIndent: number; spaceBefore: number; spaceAfter: number;
}
export interface PageSettings {
  width: number; height: number; marginTop: number; marginBottom: number;
  marginLeft: number; marginRight: number; header: number; footer: number; gutter: number;
}
export const defaultPageSettings: PageSettings = { width: 210, height: 297, marginTop: 20, marginBottom: 20, marginLeft: 30, marginRight: 30, header: 10, footer: 10, gutter: 0 };
const boundary = (editor: Editor) => editor.view.dispatch(closeHistory(editor.state.tr).setMeta('addToHistory', false));

export function lineSpacingCss(type: unknown, value: number): string {
  if (type === 'FIXED') return `${value}pt`;
  // CSS approximations: per-line mixed-font minimum/ink-gap layout is not
  // equivalent to the source engine's typography. Exact type/value is retained.
  if (type === 'AT_LEAST') return `max(1em, ${value}pt)`;
  if (type === 'BETWEEN_LINES') return `calc(1em + ${value}pt)`;
  return String(value / 100);
}

export function applyCharacterStyle(editor: Editor, changes: Partial<CharacterStyle>): void {
  if (!Object.keys(changes).length) return;
  boundary(editor);
  const chain = editor.chain();
  const style: Record<string, string | null> = {};
  for (const key of ['fontFamily', 'color', 'backgroundColor'] as const) if (key in changes) style[key] = changes[key] || null;
  if (changes.fontSize !== undefined) style.fontSize = `${changes.fontSize}pt`;
  if (Object.keys(style).length) chain.setMark('textStyle', style);
  for (const mark of ['bold', 'italic', 'underline', 'strike'] as const) if (mark in changes) {
    if (changes[mark]) chain.setMark(mark); else chain.unsetMark(mark);
  }
  chain.run();
  boundary(editor);
}

export function applyParagraphStyle(editor: Editor, changes: Partial<ParagraphStyle>): void {
  if (!Object.keys(changes).length) return;
  const missingSpacing: number[] = [];
  if ('lineSpacing' in changes || 'lineSpacingType' in changes) {
    editor.state.doc.nodesBetween(editor.state.selection.from, editor.state.selection.to, (node, position) => {
      if (node.type.name === 'paragraph' && !validLineSpacing(changes.lineSpacingType ?? node.attrs.lineSpacingType ?? 'PERCENT', changes.lineSpacing ?? node.attrs.lineSpacing ?? 160))
        throw new RangeError('줄 간격은 0~500% 정수 또는 0~4096pt의 0.01pt 단위로 입력해 주세요.');
      if (node.type.name === 'paragraph' && changes.lineSpacingType !== undefined && changes.lineSpacing === undefined && node.attrs.lineSpacing == null) missingSpacing.push(position);
    });
  }
  boundary(editor);
  editor.chain().updateAttributes('paragraph', changes).command(({ tr }) => {
    for (const position of missingSpacing) {
      const paragraph = tr.doc.nodeAt(position)!;
      tr.setNodeMarkup(position, undefined, { ...paragraph.attrs, lineSpacing: 160 });
    }
    return true;
  }).run();
  boundary(editor);
}

export function applyPageSettings(editor: Editor, settings: PageSettings): void {
  if (JSON.stringify(editor.state.doc.attrs.pageSettings) === JSON.stringify(settings)) return;
  boundary(editor);
  editor.view.dispatch(closeHistory(editor.state.tr).setDocAttribute('pageSettings', settings));
  boundary(editor);
}
