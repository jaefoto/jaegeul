import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { expect, it, vi } from 'vitest';
import { baselineDecorations } from '../src/editor/baseline';

it('loads baseline faces for both Hamchorom families from packaged files without installed fonts', async () => {
  const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
  const sources: string[] = [];
  class FileFontFace {
    constructor(readonly family: string, readonly source: string) { sources.push(source); }
    load() { return Promise.resolve(this); }
  }
  vi.stubGlobal('FontFace', FileFontFace);
  Object.defineProperty(document, 'fonts', { configurable: true, value: new Set() });
  try {
    for (const family of ['함초롬바탕', '함초롬돋움']) {
      const editor = new Editor({ extensions: [StarterKit], content: '<p>한글 글꼴</p>' });
      try {
        editor.view.dom.style.cssText = `font-family:${family};font-size:10px;line-height:17.123px;font-weight:400;font-style:normal`;
        editor.view.dom.querySelector('p')!.style.cssText = editor.view.dom.style.cssText;
        expect((await baselineDecorations(editor.view)).decorations.length).toBeGreaterThan(0);
      } finally { editor.destroy(); }
    }
    expect(sources).toHaveLength(4);
    for (const filename of ['HCRBatang.ttf', 'HCRBatang-Bold.ttf', 'HCRDotum.ttf', 'HCRDotum-Bold.ttf'])
      expect(sources.some(source => source.startsWith('url(') && source.includes(`/fonts/hamchorom/${filename}`))).toBe(true);
    expect(sources.some(source => source.includes('local('))).toBe(false);
  } finally {
    vi.unstubAllGlobals();
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
    else Reflect.deleteProperty(document, 'fonts');
  }
});
