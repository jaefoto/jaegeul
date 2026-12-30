import type { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { TextSelection } from '@tiptap/pm/state';
import { findTextMatches } from './document';

export function replaceMatches(editor: Editor, query: string, replacement: string, all: boolean): number {
  const { doc, selection } = editor.state;
  const matches = findTextMatches(doc, query);
  if (!matches.length) return 0;
  const next = matches.find(match => match.from === selection.from && match.to === selection.to)
    ?? matches.find(match => match.from >= selection.from) ?? matches[0];
  const targets = all ? matches : [next];
  const transaction = closeHistory(editor.state.tr);
  // Work backwards against the original match list: replacement text is never searched again.
  for (const { from, to } of [...targets].reverse()) {
    const marks = doc.resolve(from).nodeAfter?.marks ?? doc.resolve(from).marks();
    if (replacement) transaction.replaceWith(from, to, editor.schema.text(replacement, marks));
    else transaction.delete(from, to);
  }
  if (!all) transaction.setSelection(TextSelection.near(transaction.doc.resolve(next.from + replacement.length)));
  editor.view.dispatch(transaction.scrollIntoView());
  editor.view.dispatch(closeHistory(editor.state.tr).setMeta('addToHistory', false));
  return targets.length;
}
