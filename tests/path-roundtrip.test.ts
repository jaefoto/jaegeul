import { Editor, type JSONContent } from '@tiptap/core';
import { strFromU8, unzipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { openHwpx, saveHwpx } from '../src/core/hwpx';
import { createEditorExtensions } from '../src/editor/extensions';
import { desktopHarness } from './fixtures/desktopHarness';

const revision = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const text = (node: JSONContent): string => node.text ?? (node.content ?? []).map(text).join('');

it.each(readdirSync('samples').filter(name => /\.hwpx$/i.test(name)))(
  'preserves unedited bytes and reopens an editor change with a fresh disk revision for %s', async name => {
    const directory = mkdtempSync(path.join(tmpdir(), 'jaegeul-roundtrip-'));
    let editor: Editor | undefined;
    try {
      const { electron, handlers, event } = desktopHarness();
      const file = path.join(directory, name);
      const original = readFileSync(path.join('samples', name));
      writeFileSync(file, original);
      electron.dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [file] });
      const open = () => handlers.get('hancraft:open')!(event);
      const save = (bytes: Uint8Array, previous: string) => handlers.get('hancraft:save')!(event,
        Array.from(bytes), name, { mode: 'save', path: file, revision: previous });
      const loaded = await open();
      expect(loaded.path).toBe(file);
      expect(loaded.revision).toMatch(/^[a-f0-9]{64}$/);
      expect(loaded.revision).toBe(revision(original));
      const document = openHwpx(Uint8Array.from(loaded.bytes), name);
      editor = new Editor({ extensions: createEditorExtensions(), content: document.content });
      const written = await save(saveHwpx(document, editor.getJSON()), loaded.revision);
      expect(written.revision).toBe(loaded.revision);
      expect(readFileSync(file).equals(original)).toBe(true);
      expect(Buffer.from((await open()).bytes).equals(original)).toBe(true);

      const prefix = '저장 후 다시 열기 & 확인 ';
      expect(editor.chain().setTextSelection(1).insertContent(prefix).run()).toBe(true);
      const changed = saveHwpx(document, editor.getJSON());
      const saved = await save(changed, written.revision);
      expect(saved.revision).not.toBe(loaded.revision);
      expect(saved.revision).toBe(revision(changed));
      expect(readFileSync(file).equals(changed)).toBe(true);
      const reopened = await open();
      expect(reopened.revision).toBe(saved.revision);
      const bytes = Uint8Array.from(reopened.bytes);
      expect(strFromU8(unzipSync(bytes).mimetype)).toBe('application/hwp+zip');
      expect(text(openHwpx(bytes, name).content)).toBe(prefix + text(document.content));
      expect(electron.dialog.showSaveDialog).not.toHaveBeenCalled();
    } finally {
      editor?.destroy();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
