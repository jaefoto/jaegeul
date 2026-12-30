import type { Editor } from '@tiptap/core';
import { documentStatistics } from './document';
import { locateCursor, type PaginatedDocument } from './pagination';

export interface CaretStatus {
  page: number; pages: number; line: number; column: number; chars: number;
  section: number; sections: number; insertMode: 'insert';
}

/** Read-only status. Without measured layout, line means a logical textblock/hard-break
 * line and page stays 1; no soft-wrap, page or tab width is guessed. Columns count code
 * points, not glyph cells. Overwrite mode is not implemented, so only insert is reported. */
export function caretStatus(editor: Editor, layout?: PaginatedDocument): CaretStatus {
  const { doc, selection } = editor.state;
  const head = selection.head;
  let line = 1, column = 1, nextLine = 1, section = 1, sections = 1, currentSection = 1;
  let found = false;
  doc.descendants((node, position) => {
    const original = /:s(\d+)\./.exec(String(node.attrs.hwpxId ?? ''));
    if (original) { currentSection = Number(original[1]) + 1; sections = Math.max(sections, currentSection); }
    if (!node.isTextblock) return true;
    const text = node.textBetween(0, node.content.size, '', leaf => leaf.type.name === 'hardBreak' ? '\n' : '\ufffc');
    if (!found && head >= position + 1 && head <= position + node.nodeSize - 1) {
      const prefix = node.textBetween(0, Math.min(node.content.size, head - position - 1), '', leaf => leaf.type.name === 'hardBreak' ? '\n' : '\ufffc').split('\n');
      line = nextLine + prefix.length - 1;
      column = Array.from(prefix.at(-1)!).length + 1;
      section = currentSection;
      found = true;
    }
    nextLine += text.split('\n').length;
    return false;
  });
  const metadata = doc.attrs.hwpxSections;
  if (Array.isArray(metadata)) sections = Math.max(sections, metadata.length);
  const measured = layout && locateCursor(layout, head);
  const layoutSections = layout ? [...new Set(layout.pages.map(page => page.section))] : [];
  if (measured) {
    line = measured.line;
    column = measured.column;
    // A layout may omit line.text; derive columns from the actual document so
    // optional DOM text cannot turn an emoji into two columns in the status bar.
    const fragments = layout!.pages.find(page => page.number === measured.page)?.fragments ?? [];
    const ranges = fragments.flatMap<{ from: number; to: number }>(fragment => fragment.lines.length ? fragment.lines : [fragment]);
    const distance = (range: { from: number; to: number }) => Math.max(range.from - head, head - range.to, 0);
    const range = ranges.reduce<(typeof ranges)[number] | undefined>((best, candidate) => !best || distance(candidate) < distance(best)
      || (distance(candidate) === distance(best) && candidate.from > best.from) ? candidate : best, undefined);
    if (range) {
      const from = Math.max(0, Math.min(range.from, doc.content.size));
      const to = Math.max(from, Math.min(head, range.to, doc.content.size));
      column = Array.from(doc.textBetween(from, to, '', leaf => leaf.type.name === 'hardBreak' ? '\n' : '\ufffc')).length + 1;
    }
    section = layoutSections.indexOf(measured.section) + 1;
    sections = Math.max(sections, layoutSections.length);
  }
  return { page: measured?.page ?? 1, pages: Math.max(1, layout?.pages.length ?? 0), line, column,
    chars: documentStatistics(editor.getJSON()).characters, section, sections, insertMode: 'insert' };
}
