// Word equations (Office Math, OMML) to 한글 equation script.
//
// Only constructs with a clear script form are converted. Anything else makes
// the whole equation unconvertible, so it is left out with a warning instead of
// being imported with a different meaning. Every argument is braced so that the
// script's grouping is the OMML grouping.
import type { DOMParser } from '@xmldom/xmldom';

type Element = ReturnType<DOMParser['parseFromString']>['documentElement'];

export const MATH_NS = new Set(['http://schemas.openxmlformats.org/officeDocument/2006/math', 'http://purl.oclc.org/ooxml/officeDocument/math']);
const WORD_NS = new Set(['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main']);
const MAX_SCRIPT = 8_000;

/** The script, and the characters it must show: `glyphs` always, `marks` only where drawn as text (brackets, big operators, accents). */
export interface EquationScript { script: string; glyphs: string; marks: string }

class Unsupported extends Error {}
const fail = (what = ''): never => { throw new Unsupported(what); };

function kids(el: Element): Element[] {
  const out: Element[] = [];
  for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 1) out.push(n as Element);
  return out;
}
const isM = (el: Element, name?: string) => MATH_NS.has(el.namespaceURI ?? '') && (!name || el.localName === name);
const isW = (el: Element, name?: string) => WORD_NS.has(el.namespaceURI ?? '') && (!name || el.localName === name);
function mChild(el: Element | undefined, name: string): Element | undefined {
  for (let n = el?.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && isM(n as Element, name)) return n as Element;
  }
}
/** m:val, or undefined when the element or the attribute is absent. */
const mVal = (el: Element | undefined) => el ? Array.from(el.attributes).find(a => a.localName === 'val' && MATH_NS.has(a.namespaceURI ?? ''))?.value : undefined;
/** An on/off property: present without a value means on. */
const mOn = (el: Element | undefined) => !!el && !['0', 'false', 'off'].includes(mVal(el) ?? 'on');
const prop = (el: Element, pr: string, name: string) => mChild(mChild(el, pr), name);

// Letters that 한글 writes with a command. Each command shows exactly this character.
const GREEK: Record<string, string> = {
  α: 'alpha', β: 'beta', γ: 'gamma', δ: 'delta', ε: 'epsilon', ζ: 'zeta', η: 'eta', θ: 'theta', ϑ: 'vartheta', ι: 'iota',
  κ: 'kappa', λ: 'lambda', μ: 'mu', ν: 'nu', ξ: 'xi', ο: 'omicron', π: 'pi', ϖ: 'varpi', ρ: 'rho', σ: 'sigma', ς: 'varsigma',
  τ: 'tau', υ: 'upsilon', φ: 'phi', χ: 'chi', ψ: 'psi', ω: 'omega',
  Α: 'Alpha', Β: 'Beta', Γ: 'Gamma', Δ: 'Delta', Ε: 'Epsilon', Ζ: 'Zeta', Η: 'Eta', Θ: 'Theta', Ι: 'Iota', Κ: 'Kappa',
  Λ: 'Lambda', Μ: 'Mu', Ν: 'Nu', Ξ: 'Xi', Ο: 'Omicron', Π: 'Pi', Ρ: 'Rho', Σ: 'Sigma', Τ: 'Tau', Υ: 'Upsilon', Φ: 'Phi',
  Χ: 'Chi', Ψ: 'Psi', Ω: 'Omega',
};
const OPERATORS: Record<string, string> = {
  '×': 'times', '÷': 'div', '±': 'pm', '∓': 'mp', '≤': 'le', '≥': 'ge', '≠': 'ne', '≈': 'approx', '≡': 'equiv', '∞': 'inf',
  '→': 'rarrow', '←': 'larrow', '↔': 'lrarrow', '⇒': 'RARROW', '⇐': 'LARROW', '⇔': 'LRARROW', '∈': 'in', '∉': 'notin',
  '⊂': 'subset', '⊃': 'supset', '⊆': 'subseteq', '⊇': 'supseteq', '∪': 'cup', '∩': 'cap', '∂': 'partial', '∇': 'nabla',
  '∀': 'forall', '∃': 'exists', '¬': 'neg', '∧': 'wedge', '∨': 'vee', '·': 'cdot', '⋅': 'cdot', '∘': 'circ', '∝': 'propto',
  '∼': 'sim', '≅': 'cong', '′': 'prime', '∅': 'emptyset', '…': 'ldots', '⋯': 'cdots', '⋮': 'vdots', '⋱': 'ddots',
  '{': 'lbrace', '}': 'rbrace',
};
/** Characters that read the same in the script. */
const PLAIN = new Set('+-=()[],.;:!/<>|?*%\'');
/** Function names that 한글 sets upright and spaces like an operator. */
const FUNCTIONS = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'coth',
  'log', 'ln', 'lg', 'exp', 'det', 'dim', 'ker', 'hom', 'arg', 'deg', 'gcd', 'lcm', 'max', 'min', 'mod', 'sup', 'inf', 'lim', 'Pr']);
const LIMIT_FUNCTIONS = new Set(['lim', 'max', 'min', 'sup', 'inf']);
// The bundled renderer draws double, triple and contour integrals as a single integral.
const NARY: Record<string, string> = { '∑': 'sum', '∏': 'prod', '∐': 'coprod', '∫': 'int' };
// The renderer substitutes a short horizontal line for check, acute, grave and arch.
const ACCENTS: Record<string, string> = {
  '\u0302': 'hat', '^': 'hat', 'ˆ': 'hat', '\u0303': 'tilde', '~': 'tilde', '˜': 'tilde',
  '\u0307': 'dot', '˙': 'dot', '\u0308': 'ddot', '¨': 'ddot',
  '\u0304': 'bar', '\u0305': 'bar', '¯': 'bar', '\u20d7': 'vec', '\u20e1': 'dyad',
};
const BRACKETS: Record<string, string> = {
  '(': '(', ')': ')', '[': '[', ']': ']', '{': 'lbrace', '}': 'rbrace', '|': '|',
  '⟨': 'langle', '〈': 'langle', '\u2329': 'langle', '⟩': 'rangle', '〉': 'rangle', '\u232a': 'rangle', '⌈': 'lceil', '⌉': 'rceil', '⌊': 'lfloor', '⌋': 'rfloor',
};
const BRACKET_GLYPH: Record<string, string> = { '〈': '⟨', '\u2329': '⟨', '〉': '⟩', '\u232a': '⟩' };
// Invisible operators that Word inserts for spacing; they show nothing.
const INVISIBLE = new Set(['\u2061', '\u2062', '\u2063', '\u2064', '\u200b']);
const SPACES = /[ \u00a0\u2000-\u200a\u202f\u205f\u3000]/;
// Some tools store math letters as the Mathematical Alphanumeric Symbols. Only plain italic maps back to a letter.
function mathLetter(cp: number): string | undefined {
  if (cp === 0x210e) return 'h';
  if (cp >= 0x1d434 && cp <= 0x1d467) return String.fromCharCode(cp < 0x1d44e ? 0x41 + cp - 0x1d434 : 0x61 + cp - 0x1d44e);
  return undefined;
}

type Style = 'it' | 'rm' | 'bold';

class Writer {
  glyphs = '';
  marks = '';
  constructor(private readonly alignInRows = false) {}

  /** A run of text in one style, as space-separated tokens (so no keyword is formed by accident). */
  text(value: string, style: Style, alignment = false): string {
    const tokens: string[] = [];
    const chars = [...value];
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      const cp = ch.codePointAt(0)!;
      const letter = mathLetter(cp);
      if (/[A-Za-z]/.test(ch) || letter) { tokens.push(letter ?? ch); this.glyphs += letter ?? ch; continue; }
      if (/[0-9]/.test(ch)) {
        let number = ch;
        while (i + 1 < chars.length && (/[0-9]/.test(chars[i + 1]) || (chars[i + 1] === '.' && /[0-9]/.test(chars[i + 2] ?? '')))) number += chars[++i];
        tokens.push(number); this.glyphs += number; continue;
      }
      if (INVISIBLE.has(ch)) continue;
      if (SPACES.test(ch)) { tokens.push('~'); continue; }
      if (ch === '&' && alignment) { tokens.push('&'); continue; }
      if (ch === '\u2212') { tokens.push('-'); this.glyphs += '-'; continue; }
      if (PLAIN.has(ch)) { tokens.push(ch); this.glyphs += ch; continue; }
      const command = GREEK[ch] ?? OPERATORS[ch];
      if (command) { tokens.push(command); this.glyphs += ch; continue; }
      // Script syntax characters and characters without a reliable script form.
      if ('^_~`#&"\\'.includes(ch) || /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{M}]/u.test(ch) || cp > 0xffff) fail(`char U+${cp.toString(16)}`);
      tokens.push(ch); this.glyphs += ch;
    }
    if (!tokens.length) return '';
    return style === 'it' ? tokens.join(' ') : `{${style} ${tokens.join(' ')}}`;
  }

  run(r: Element): string {
    const pr = mChild(r, 'rPr');
    let style: Style = 'it';
    if (pr) {
      for (const c of kids(pr)) {
        if (!isM(c)) continue;
        if (c.localName === 'nor') { if (mOn(c)) style = 'rm'; }
        else if (c.localName === 'sty') {
          const v = mVal(c);
          style = v === 'p' ? 'rm' : v === 'b' || v === 'bi' ? 'bold' : 'it';
        } else if (c.localName === 'scr') { if ((mVal(c) ?? 'roman') !== 'roman') fail(`scr ${mVal(c)}`); }
        else if (c.localName !== 'lit') fail(`rPr ${c.localName}`);
      }
    }
    return this.text(this.runText(r), style, this.alignInRows);
  }

  runText(r: Element): string {
    let value = '';
    for (const c of kids(r)) {
      if (isM(c, 't')) value += c.textContent ?? '';
      // Comments are not imported; their anchor shows nothing.
      else if (!isM(c, 'rPr') && !isW(c, 'rPr') && !isW(c, 'commentReference')) fail(`run ${c.localName}`);
    }
    return value;
  }

  /** Ordinary Word text inside an equation shows as upright text. */
  wordRun(r: Element): string {
    let value = '';
    for (const c of kids(r)) {
      if (isW(c, 't')) value += c.textContent ?? '';
      else if (isW(c, 'rPr')) continue;
      else fail();
    }
    return this.text(value, 'rm');
  }

  /** The math content of an element: a sequence of runs and structures. */
  row(el: Element | undefined): string {
    if (!el) return '';
    const parts: string[] = [];
    for (const c of kids(el)) {
      if (isM(c)) {
        if (c.localName === 'ctrlPr' || c.localName.endsWith('Pr')) continue;
        parts.push(this.structure(c));
      } else if (isW(c)) {
        if (['bookmarkStart', 'bookmarkEnd', 'proofErr', 'commentRangeStart', 'commentRangeEnd', 'permStart', 'permEnd', 'del', 'moveFrom', 'moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveToRangeEnd'].includes(c.localName)) continue;
        if (c.localName === 'r') parts.push(this.wordRun(c));
        else if (c.localName === 'ins' || c.localName === 'moveTo') parts.push(this.row(c));
        else fail(`w:${c.localName}`);
      } else fail(c.localName);
    }
    return parts.filter(Boolean).join(' ');
  }

  arg(el: Element | undefined): string { return `{${this.row(el)}}`; }

  bracket(ch: string | undefined): string {
    if (ch === undefined) return fail();
    const command = BRACKETS[ch];
    if (!command) fail(`bracket ${JSON.stringify(ch)}`);
    this.marks += BRACKET_GLYPH[ch] ?? ch;
    return command;
  }

  /** The text of an element that holds a single plain run, else undefined. */
  plainName(el: Element | undefined): string | undefined {
    if (!el) return undefined;
    const runs = kids(el).filter(c => !(isM(c) && c.localName.endsWith('Pr')));
    if (runs.length !== 1 || !isM(runs[0], 'r')) return undefined;
    if (kids(runs[0]).some(c => !isM(c, 't') && !isM(c, 'rPr') && !isW(c, 'rPr'))) return undefined;
    return kids(runs[0]).filter(c => isM(c, 't')).map(c => c.textContent ?? '').join('').trim();
  }

  /** The rows of an m:eqArr, with at most one alignment mark in each. */
  rows(el: Element): string {
    const rows = kids(el).filter(c => isM(c, 'e'));
    if (!rows.length) fail('empty rows');
    const aligned = (el.textContent ?? '').includes('&');
    const inner = new Writer(aligned);
    const body = rows.map(r => {
      if (aligned && ((r.textContent ?? '').match(/&/g) ?? []).length !== 1) fail('alignment');
      return aligned ? inner.row(r) : inner.arg(r);
    }).join(' # ');
    this.glyphs += inner.glyphs; this.marks += inner.marks;
    return body;
  }

  limit(el: Element): string {
    const name = this.plainName(mChild(el, 'e'));
    if (!name || !LIMIT_FUNCTIONS.has(name)) fail(`limLow ${name}`);
    this.glyphs += name;
    return `${name} _${this.arg(mChild(el, 'lim'))}`;
  }

  structure(el: Element): string {
    switch (el.localName) {
      case 'r': return this.run(el);
      case 'f': {
        const type = mVal(prop(el, 'fPr', 'type')) ?? 'bar';
        const num = this.arg(mChild(el, 'num')), den = this.arg(mChild(el, 'den'));
        // Braced as a whole: 한글 joins over/atop with the terms next to it.
        // Flattening a skewed fraction to a slash loses the grouping of sums on either side.
        if (type === 'bar' || type === 'skw') return `{${num} over ${den}}`;
        if (type === 'noBar') return `{${num} atop ${den}}`;
        if (type === 'lin') { this.marks += '/'; return `{${num} / ${den}}`; }
        return fail();
      }
      case 'sSup': return `${this.arg(mChild(el, 'e'))} ^${this.arg(mChild(el, 'sup'))}`;
      case 'sSub': return `${this.arg(mChild(el, 'e'))} _${this.arg(mChild(el, 'sub'))}`;
      case 'sSubSup': return `${this.arg(mChild(el, 'e'))} _${this.arg(mChild(el, 'sub'))} ^${this.arg(mChild(el, 'sup'))}`;
      case 'rad': {
        this.marks += '√';
        const deg = mChild(el, 'deg');
        const hidden = mOn(prop(el, 'radPr', 'degHide'));
        // Word does not show a hidden index.
        const index = hidden ? '' : this.row(deg);
        return index ? `root {${index}} of ${this.arg(mChild(el, 'e'))}` : `sqrt ${this.arg(mChild(el, 'e'))}`;
      }
      case 'nary': {
        const chr = mVal(prop(el, 'naryPr', 'chr')) ?? '∫';
        const command = NARY[chr];
        if (!command) fail(`nary ${chr}`);
        this.marks += chr;
        const sub = mOn(prop(el, 'naryPr', 'subHide')) ? '' : this.row(mChild(el, 'sub'));
        const sup = mOn(prop(el, 'naryPr', 'supHide')) ? '' : this.row(mChild(el, 'sup'));
        return `${command}${sub ? ` _{${sub}}` : ''}${sup ? ` ^{${sup}}` : ''} ${this.arg(mChild(el, 'e'))}`;
      }
      case 'd': {
        const pr = mChild(el, 'dPr');
        const begin = mChild(pr, 'begChr') ? mVal(mChild(pr, 'begChr')) ?? '' : '(';
        const end = mChild(pr, 'endChr') ? mVal(mChild(pr, 'endChr')) ?? '' : ')';
        const sep = mChild(pr, 'sepChr') ? mVal(mChild(pr, 'sepChr')) ?? '' : '|';
        const items = kids(el).filter(c => isM(c, 'e'));
        // A brace on the left only, around stacked rows, is Word's form of cases.
        const rows = items.length === 1 ? kids(items[0]).filter(c => !(isM(c) && c.localName.endsWith('Pr'))) : [];
        if (begin === '{' && end === '' && rows.length === 1 && isM(rows[0], 'eqArr')) {
          this.marks += '{';
          return `cases {${this.rows(rows[0])}}`;
        }
        if (items.length > 1 && !['|', ',', ';', '∣'].includes(sep)) fail();
        const left = this.bracket(begin), right = this.bracket(end);
        const inner = items.map(e => this.arg(e)).join(` ${sep} `);
        if (items.length > 1) this.marks += sep.repeat(items.length - 1);
        return `left ${left} ${inner || '{}'} right ${right}`;
      }
      case 'func': {
        const fName = mChild(el, 'fName');
        const limLow = fName && kids(fName).filter(c => !(isM(c) && c.localName.endsWith('Pr')));
        let name: string;
        if (limLow?.length === 1 && isM(limLow[0], 'limLow')) name = this.limit(limLow[0]);
        else {
          const plain = this.plainName(fName);
          if (plain && FUNCTIONS.has(plain)) { name = plain; this.glyphs += plain; }
          else {
            // Any other name is set upright, as Word does.
            const parts = (fName ? kids(fName) : []).filter(c => !(isM(c) && c.localName.endsWith('Pr')))
              .map(c => isM(c, 'r') ? this.text(this.runText(c), 'rm') : fail());
            name = parts.filter(Boolean).join(' ') || fail();
          }
        }
        return `${name} ${this.arg(mChild(el, 'e'))}`;
      }
      case 'limLow': return this.limit(el);
      case 'acc': {
        const chr = mVal(prop(el, 'accPr', 'chr')) ?? '\u0302';
        const command = ACCENTS[chr];
        if (!command) fail(`accent U+${chr.codePointAt(0)?.toString(16)}`);
        this.marks += chr;
        return `${command} ${this.arg(mChild(el, 'e'))}`;
      }
      case 'bar': {
        const pos = mVal(prop(el, 'barPr', 'pos')) ?? 'bot';
        if (pos !== 'top' && pos !== 'bot') fail();
        this.marks += pos === 'top' ? '\u0305' : '\u0332';
        return `${pos === 'top' ? 'bar' : 'under'} ${this.arg(mChild(el, 'e'))}`;
      }
      case 'box': return this.arg(mChild(el, 'e'));
      case 'm': {
        const rows = kids(el).filter(c => isM(c, 'mr'));
        if (!rows.length) fail();
        const width = kids(rows[0]).filter(c => isM(c, 'e')).length;
        const body = rows.map(r => {
          const cells = kids(r).filter(c => isM(c, 'e'));
          if (cells.length !== width || !width) fail();
          return cells.map(c => this.arg(c)).join(' & ');
        }).join(' # ');
        return `matrix {${body}}`;
      }
      case 'eqArr': {
        // Word aligns the rows at an & in the text; without one it centres them.
        const aligned = (el.textContent ?? '').includes('&');
        return `${aligned ? 'eqalign' : 'pile'} {${this.rows(el)}}`;
      }
      default: return fail(el.localName);
    }
  }
}

/** The characters that Word shows for an equation, read straight from its text. */
function sourceText(el: Element, drawing = false): string {
  let out = '';
  for (const c of kids(el)) {
    if (isW(c, 'del') || isW(c, 'moveFrom')) continue;
    if (isM(c, 't') || isW(c, 't')) { out += c.textContent ?? ''; continue; }
    if (isM(c, 'rad') && mOn(prop(c, 'radPr', 'degHide'))) { out += kids(c).filter(k => !isM(k, 'deg')).map(k => sourceText(k, drawing)).join(''); continue; }
    if (isM(c, 'nary')) {
      const hide = (name: string) => mOn(prop(c, 'naryPr', name));
      const parts = kids(c).filter(k => !(isM(k, 'sub') && hide('subHide')) && !(isM(k, 'sup') && hide('supHide')));
      // The engine paints an upper limit before a lower one for sums and products.
      if (drawing && ['∑', '∏', '∐'].includes(mVal(prop(c, 'naryPr', 'chr')) ?? '')) {
        const sub = parts.findIndex(k => isM(k, 'sub')), sup = parts.findIndex(k => isM(k, 'sup'));
        if (sub >= 0 && sup > sub) [parts[sub], parts[sup]] = [parts[sup], parts[sub]];
      }
      out += parts.map(k => sourceText(k, drawing)).join('');
      continue;
    }
    out += sourceText(c, drawing);
  }
  return out;
}
function plainGlyphs(text: string): string {
  if (/^[!-~]*$/.test(text) && !text.includes('&')) return text;
  return [...text].map(ch => { const cp = ch.codePointAt(0)!; return mathLetter(cp) ?? (ch === '\u2212' ? '-' : ch); })
    .filter(ch => !SPACES.test(ch) && !INVISIBLE.has(ch) && ch !== '&').join('');
}

/** Converts one m:oMath, or returns undefined when any part has no safe script form. */
export function ommlScript(math: Element, why?: (reason: string) => void): EquationScript | undefined {
  try {
    const writer = new Writer();
    const script = writer.row(math).trim();
    if (!script || script.length > MAX_SCRIPT || !writer.glyphs) return undefined;
    // Every character of the equation must have been written once, and no other.
    const source = plainGlyphs(sourceText(math));
    if (source !== plainGlyphs(writer.glyphs)) fail('source text');
    // Only sums and products can paint their limits in a different order.
    const glyphs = /[∑∏∐]/.test(writer.marks) ? plainGlyphs(sourceText(math, true)) : source;
    return { script, glyphs, marks: writer.marks };
  } catch (error) {
    if (error instanceof Unsupported) { why?.(error.message); return undefined; }
    throw error;
  }
}

/** Renders an equation script with the document engine, as an SVG document. */
export type EquationRenderer = (script: string, baseUnit: number) => string;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
// The engine may draw a character in its typographic form.
const SAME: Record<string, string> = { '-': '−', '⋅': '·', '*': '∗' };
const sameChar = (ch: string) => SAME[ch] ?? ch;
function markCounts(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const ch of text) if (!/\s/.test(ch)) out.set(sameChar(ch), (out.get(sameChar(ch)) ?? 0) + 1);
  return out;
}

/**
 * Size of the rendered equation in HWPUNIT, or undefined when the rendering does not show
 * exactly the equation's characters: every character of the source, and nothing else than
 * the brackets, operators and accents that the structure adds.
 */
export function measureEquation(svg: string, equation: EquationScript): { width: number; height: number } | undefined {
  const size = /^<svg\b[^>]*\swidth="([\d.]+)"[^>]*\sheight="([\d.]+)"/.exec(svg);
  if (!size) return undefined;
  const labels = [...svg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)];
  const shown = labels.map(m => !m[1].includes('&') ? m[1] : m[1].replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) => dec ? String.fromCodePoint(+dec) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ENTITIES[name] ?? all)).join('');
  const need = [...equation.glyphs].map(sameChar), extra = markCounts(equation.marks);
  let next = 0;
  for (const ch of shown) {
    if (/\s/.test(ch)) continue;
    const glyph = sameChar(ch);
    if (glyph === need[next]) { next++; continue; }
    const left = extra.get(glyph);
    if (!left) return undefined;
    extra.set(glyph, left - 1);
  }
  if (next !== need.length) return undefined;
  // Fractions have a rule. Roots, large brackets and accents may use strokes
  // instead of text, but a missing symbol cannot be silently discarded.
  const rules = equation.script.match(/\bover\b/g)?.length ?? 0;
  const lines = svg.match(/<line\b/g)?.length ?? 0;
  const strokes = svg.match(/<(?:path|circle)\b/g)?.length ?? 0;
  const missing = [...extra.values()].reduce((sum, n) => sum + n, 0);
  if (lines < rules || lines + strokes < rules + missing) return undefined;
  // A superscript must rise and a subscript must fall, even when their
  // characters are identical to a rendering on the wrong baseline.
  if (/[\^_]/.test(equation.script)) {
    const y = labels.map(m => Number(/\sy="([\d.-]+)"/.exec(m[0])?.[1]));
    if (equation.script.includes('} ^{') && !y.some((v, i) => v < y[i - 1])) return undefined;
    if (equation.script.includes('} _{') && !y.some((v, i) => v > y[i - 1])) return undefined;
  }
  const width = Math.round(Number(size[1]) * 75), height = Math.round(Number(size[2]) * 75);
  if (!(width > 0 && height > 0 && width < 10_000_000 && height < 10_000_000)) return undefined;
  return { width, height };
}
