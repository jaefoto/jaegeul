import { readFileSync } from 'node:fs';
import { Editor } from '@tiptap/core';
import { afterEach, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocument, openHwpx, saveHwpx } from '../src/core/hwpx';
import { createEditorExtensions } from '../src/editor/extensions';
import { commandForKey } from '../src/core/commands';

let editor: Editor | undefined;
afterEach(() => editor?.destroy());

it('an existing manual page break survives text editing and can be explicitly cleared', () => {
  const entries = unzipSync(new Uint8Array(readFileSync('samples/01-korean.hwpx')));
  entries['Contents/section0.xml'] = strToU8(strFromU8(entries['Contents/section0.xml']).replace('pageBreak="0"', 'pageBreak="1"'));
  const document = openHwpx(zipSync(entries));
  editor = new Editor({ extensions: createEditorExtensions(), content: document.content });
  editor.commands.setTextSelection(1); editor.commands.insertContent('앞 ');
  expect(openHwpx(saveHwpx(document, editor.getJSON())).content.content![0].attrs?.pageBreakBefore).toBe(true);
  editor.commands.updateAttributes('paragraph', { pageBreakBefore: false });
  expect(openHwpx(saveHwpx(document, editor.getJSON())).content.content![0].attrs?.pageBreakBefore).toBe(false);
});

it('manual page insertion splits at the caret, saves, reopens and undoes in one step', () => {
  const document = createDocument();
  editor = new Editor({ extensions: createEditorExtensions(), content: document.content });
  editor.commands.insertContent('앞 문장뒤 문장'); editor.commands.setTextSelection(5);
  const before = editor.getJSON();
  editor.commands.insertPageBreak();
  expect(editor.state.doc.childCount).toBe(2);
  expect(editor.state.doc.child(1).attrs.pageBreakBefore).toBe(true);
  const saved = saveHwpx(document, editor.getJSON());
  expect(openHwpx(saved).content.content![1].attrs?.pageBreakBefore).toBe(true);
  editor.commands.undo(); expect(editor.getJSON()).toEqual(before);
  editor.commands.redo(); expect(editor.state.doc.child(1).attrs.pageBreakBefore).toBe(true);
});

it('Ctrl/Cmd Enter resolve to one insert.pageBreak command and composition is ignored', () => {
  const key = { key: 'Enter', altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, isComposing: false };
  expect(commandForKey(key)).toBe('insert.pageBreak');
  expect(commandForKey({ ...key, ctrlKey: false, metaKey: true })).toBe('insert.pageBreak');
  expect(commandForKey({ ...key, isComposing: true })).toBeNull();
});
