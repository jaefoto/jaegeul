import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { expect, it, vi } from 'vitest';
import { baselineDecorations } from '../src/editor/baseline';

it('retains native metrics when the requested regular face fails but bold loads', async () => {
  const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
  const editor = new Editor({ extensions: [StarterKit], content: '<p>Regular text</p>' });
  const root = editor.view.dom;
  root.style.cssText = 'font-family:HCRDotum;font-size:10px;line-height:16px;font-weight:400;font-style:normal';
  // JSDOM does not compute inherited line height on paragraph descendants.
  root.querySelector('p')!.style.cssText = root.style.cssText;
  class PartialFontFace {
    constructor(readonly family: string, readonly source: string, readonly descriptors: FontFaceDescriptors) {}
    load() {
      return this.descriptors.weight === '700'
        ? Promise.resolve(this)
        : Promise.reject(new Error('Regular face unavailable'));
    }
  }
  vi.stubGlobal('FontFace', PartialFontFace);
  Object.defineProperty(document, 'fonts', { configurable: true, value: new Set() });
  try {
    const result = await baselineDecorations(editor.view);
    expect(result.decorations).toHaveLength(0);
  } finally {
    editor.destroy();
    vi.unstubAllGlobals();
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
    else Reflect.deleteProperty(document, 'fonts');
  }
});
