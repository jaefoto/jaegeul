import { readFileSync } from 'node:fs';
import { Editor } from '@tiptap/core';
import { strFromU8, unzipSync } from 'fflate';
import { expect, it } from 'vitest';
import { openHwpx, saveHwpx } from '../src/core/hwpx';
import { createEditorExtensions } from '../src/editor/extensions';
import { replaceMatches } from '../src/editor/replace';

const section = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)['Contents/section0.xml']);

it('replaces a literal U+FFFC without replacing the picture with the same search placeholder', () => {
  const doc = openHwpx(new Uint8Array(readFileSync('tests/fixtures/rotated-picture-60.hwpx')));
  const picture = section(doc.source).match(/<hp:pic\b[\s\S]*?<\/hp:pic>/)![0];
  const editor = new Editor({ extensions: createEditorExtensions(), content: doc.content });
  try {
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.insertContent('앞\ufffc뒤');
    const before = editor.getJSON();
    expect(section(saveHwpx(doc, before))).toContain(picture);
    const count = replaceMatches(editor, '\ufffc', '교체', true);
    const saved = saveHwpx(doc, editor.getJSON());
    expect(section(saved)).toContain('앞교체뒤');
    expect({ replacements: count, pictures: section(saved).match(/<hp:pic\b/g)?.length ?? 0 })
      .toEqual({ replacements: 1, pictures: 1 });
    expect(section(saved)).toContain(picture);
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON()).toEqual(before);
    expect(editor.commands.redo()).toBe(true);
    expect(section(saveHwpx(doc, editor.getJSON()))).toEqual(section(saved));
  } finally { editor.destroy(); }
});
