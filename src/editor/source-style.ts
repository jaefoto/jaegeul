import type { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { Mark } from '@tiptap/pm/model';
import type { SourceStyle } from '../core/hwpx';

const paragraphFields = ['textAlign', 'lineSpacing', 'lineSpacingType', 'marginLeft', 'marginRight', 'textIndent', 'spaceBefore', 'spaceAfter', 'hwpxStyleParaPrId'] as const;

/** Apply a real source paragraph style to whole selected paragraphs. All changes
 * share one history event; selection positions and opaque object identities stay intact. */
export function applySourceStyle(editor: Editor, id: string): boolean {
  const { state, schema } = editor;
  const styles: SourceStyle[] = Array.isArray(state.doc.attrs.hwpxStyles) ? state.doc.attrs.hwpxStyles : [];
  const style = styles.find(style => style.id === id);
  if (!style) throw new Error(`선택할 수 있는 원본 문단 스타일(${id})을 찾지 못했습니다.`);
  const marks = Mark.setFrom(style.marks.map(mark => schema.markFromJSON(mark)));
  const { selection } = state;
  const tr = state.tr;
  state.doc.descendants((node, position) => {
    if (node.type.name !== 'paragraph') return true;
    const start = position + 1, end = position + node.nodeSize - 1;
    const selected = selection.empty ? selection.from >= start && selection.from <= end
      : selection.from < end && selection.to > start;
    if (!selected) return false;
    const attrs: Record<string, unknown> = { ...node.attrs, hwpxStyleId: id };
    for (const field of paragraphFields) attrs[field] = style.paragraph[field] ?? node.type.spec.attrs?.[field]?.default ?? null;
    if (JSON.stringify(attrs) !== JSON.stringify(node.attrs)) tr.setNodeMarkup(position, undefined, attrs);
    node.descendants((child, offset) => {
      if (!child.isText || Mark.sameSet(child.marks, marks)) return;
      const from = start + offset, to = from + child.nodeSize;
      tr.removeMark(from, to);
      for (const mark of marks) tr.addMark(from, to, mark);
    });
    return false;
  });
  if (!tr.docChanged) return false;
  if (selection.empty) tr.setStoredMarks(marks);
  editor.view.dispatch(closeHistory(tr));
  editor.view.dispatch(closeHistory(editor.state.tr).setMeta('addToHistory', false));
  return true;
}
