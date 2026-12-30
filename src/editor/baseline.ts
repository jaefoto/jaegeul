import type { EditorView } from '@tiptap/pm/view';
import { Decoration } from '@tiptap/pm/view';
import metrics from './font-metrics.json';

// Numeric metadata from public CoreText and the official Hamchorom distribution.
// Hamchorom loads from bundled original TTFs; other families require local faces.
const faces = new Map<string, Promise<string | null>>();
let nextFace = 0;
function findFace(family: string, weight: string, style: string) {
  const names = family.split(',').map(name => name.trim().replace(/^['"]|['"]$/g, '').toLowerCase());
  // An unmeasured first family may be installed. Never replace it with a
  // later known fallback just because that fallback has recorded metrics.
  for (const name of names.slice(0, 1)) {
    const face = metrics.faces.find(face => face.aliases.some(alias => alias.toLowerCase() === name)
      && face.weight === (Number.parseInt(weight) >= 600 ? 700 : 400) && face.style === style);
    if (face) return face;
  }
}
function localFace(family: string, weight: string, style: string, ratio: number): Promise<string | null> {
  const source = findFace(family, weight, style);
  if (!source || ratio < source.typoAscent / source.unitsPerEm || ratio > 10) return Promise.resolve(null);
  const signature = `${source.family}/${ratio.toFixed(5)}`;
  const existing = faces.get(signature);
  if (existing) return existing;
  const alias = `hancraft-baseline-${++nextFace}`;
  const variants = metrics.faces.filter(face => face.family === source.family);
  const loading = Promise.all(variants.map(face => {
    const bundled = /^HCR(?:Batang|Dotum)(?:-Bold)?$/.test(face.postScriptName);
    const fontSource = bundled ? `url("${new URL(`fonts/hamchorom/${face.postScriptName}.ttf`, document.baseURI).href}")` : `local("${face.postScriptName}")`;
    const font = new FontFace(alias, fontSource, {
      weight: String(face.weight), style: face.style,
      ascentOverride: `${100 * face.typoAscent / face.unitsPerEm}%`,
      descentOverride: `${100 * (ratio - face.typoAscent / face.unitsPerEm)}%`, lineGapOverride: '0%',
    });
    return font.load().catch(() => null);
  })).then(loaded => {
    // A partial alias family lets the browser substitute another face (for
    // example bold for missing regular). Keep native metrics unless the whole
    // recorded family is available, including inherited paragraph struts.
    if (loaded.some(face => face === null)) return null;
    loaded.forEach(face => document.fonts.add(face!));
    return alias;
  });
  faces.set(signature, loading);
  return loading;
}

export async function baselineDecorations(view: EditorView): Promise<{ decorations: Decoration[]; signatures: string[]; rules: string[] }> {
  if (typeof FontFace === 'undefined') return { decorations: [], signatures: [], rules: [] };
  const pending: Promise<void>[] = [], decorations: Decoration[] = [], signatures: string[] = [], rules = new Set<string>();
  const rootStyle = getComputedStyle(view.dom);
  view.state.doc.descendants((node, position) => {
    if (!node.isTextblock) return;
    const element = view.nodeDOM(position);
    if (!(element instanceof HTMLElement)) return false;
    const decorate = (from: number, to: number, element: HTMLElement, family: string, block: boolean) => {
      const style = getComputedStyle(element);
      const size = Number.parseFloat(style.fontSize), advance = Number.parseFloat(style.lineHeight);
      const ratio = advance / size;
      if (!(ratio > 0)) return;
      pending.push(localFace(family, style.fontWeight, style.fontStyle, ratio).then(alias => {
        if (!alias) return;
        const declaration = document.createElement('span').style;
        declaration.fontFamily = `"${alias}",${family}`;
        // Large screen descent overrides leak glyphs across print fragments in
        // Chromium. Preserve each source family for print, without changing data.
        declaration.setProperty('--hancraft-print-family', family);
        const attributes = { class: block ? 'hancraft-baseline-paragraph' : `hancraft-baseline hancraft-face-${alias}`, style: declaration.cssText };
        if (!block) rules.add(`@media screen{.hancraft-baseline-paragraph :is(span,strong,em,u,s,mark):has(.hancraft-face-${alias}){font-family:"${alias}"!important}}`);
        decorations.push(block ? Decoration.node(from, to, attributes) : Decoration.inline(from, to, attributes));
        signatures.push(`${from}-${to}:${alias}:${family}`);
      }));
    };
    // Paragraph's own strut covers empty paragraphs and cannot retain the old
    // browser ascent while a larger run switches to source typographic metrics.
    const firstFamily = node.firstChild?.marks.find(mark => mark.type.name === 'textStyle')?.attrs.fontFamily || rootStyle.fontFamily;
    decorate(position, position + node.nodeSize, element, firstFamily, true);
    node.descendants((child, offset) => {
      if (!child.isText) return;
      const from = position + 1 + offset;
      const dom = view.domAtPos(from + 1, -1).node;
      const parent = dom.nodeType === Node.TEXT_NODE ? dom.parentElement : dom as HTMLElement;
      if (!parent) return;
      const family = child.marks.find(mark => mark.type.name === 'textStyle')?.attrs.fontFamily || rootStyle.fontFamily;
      decorate(from, from + child.nodeSize, parent, family, false);
    });
    return false;
  });
  await Promise.all(pending);
  // Promise completion order must not change decoration identity/signatures.
  signatures.sort();
  return { decorations, signatures, rules: [...rules].sort() };
}
