import { Extension, type Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { findTextMatches } from './document';

const searchKey = new PluginKey<string>('hancraftSearch');
export const FindHighlight = Extension.create({
  name: 'findHighlight',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: searchKey,
      state: { init: () => '', apply: (transaction, query) => transaction.getMeta(searchKey) ?? query },
      props: { decorations(state) {
        const matches = findTextMatches(state.doc, searchKey.getState(state) ?? '');
        return DecorationSet.create(state.doc, matches.map(match => Decoration.inline(match.from, match.to, { class: 'find-highlight' })));
      } },
    })];
  },
});

export function setFindQuery(editor: Editor, query: string): void {
  editor.view.dispatch(editor.state.tr.setMeta(searchKey, query).setMeta('addToHistory', false));
}
