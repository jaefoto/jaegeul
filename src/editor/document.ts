import type { JSONContent } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
export function documentStatistics(content: JSONContent) {
  let text = '', paragraphs = 0, tables = 0;
  const visit = (node: JSONContent) => {
    if (node.type === 'text') text += node.text ?? '';
    if (node.type === 'paragraph') paragraphs++;
    if (node.type === 'table') tables++;
    node.content?.forEach(visit);
  };
  visit(content);
  return { characters: Array.from(text).length, charactersNoSpaces: Array.from(text.replace(/\s/g, '')).length, paragraphs, tables };
}

export function findTextMatches(doc: ProseMirrorNode, query: string): { from: number; to: number }[] {
  if (!query) return [];
  const matches: { from: number; to: number }[] = [];
  doc.descendants((node, position, parent, index) => {
    if (!node.isTextblock) return true;
    // Keep adjacent text with different marks searchable. Objects have no literal
    // text, so even a query containing U+FFFC must never match or span them.
    let start = position + 1;
    let text = '';
    let segment = 0;
    const search = () => {
      for (let index = text.indexOf(query); index !== -1; index = text.indexOf(query, index + query.length)) {
        matches.push({ from: start + index, to: start + index + query.length });
      }
    };
    node.forEach((child, offset) => {
      if (child.isText) {
        // A moved text slice may carry a segment from another paragraph.
        // Only the host's own following table can split a search match.
        const next = child.marks.find(m => m.type.name === 'hwpxChar')?.attrs.tableSegment ?? 0;
        const table = next > segment ? parent?.maybeChild(index + next) : null;
        if (table?.type.name === 'table' && table.attrs.hwpxId === `${node.attrs.hwpxId}.t${next - 1}`) {
          search();
          text = '';
          start = position + 1 + offset;
          segment = next;
        }
        text += child.text;
      }
      else if (child.type.name === 'hardBreak') text += '\n';
      else {
        search();
        text = '';
        start = position + 1 + offset + child.nodeSize;
      }
    });
    search();
    return false;
  });
  return matches;
}

export const MIN_ZOOM = 10;
export const MAX_ZOOM = 500;
export function clampZoom(value: number) { return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value)); }
