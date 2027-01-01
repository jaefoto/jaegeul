// Minimal XML reader that remembers where every element sits in the source text,
// so untouched parts of a document can be copied back character-for-character.
// DTDs are rejected outright: no entity expansion, no external resources.

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  start: number;      // '<' of the start tag
  openEnd: number;    // just after the start tag
  closeStart: number; // '<' of the end tag (= end for self-closing elements)
  end: number;        // just after the element
}
export interface XmlText { text: string; start: number; end: number }
export type XmlNode = XmlElement | XmlText;

export const isElement = (node: XmlNode): node is XmlElement => 'name' in node;
export const localName = (name: string) => name.slice(name.indexOf(':') + 1);
export const elements = (el: XmlElement, local?: string) =>
  el.children.filter((c): c is XmlElement => isElement(c) && (local === undefined || localName(c.name) === local));
export const child = (el: XmlElement, local: string) => elements(el, local)[0] as XmlElement | undefined;

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
function decode(raw: string, at: number): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(/&([^;&<]*);/g, (_, ref: string) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) throw new Error(`잘못된 문자 참조(${at})`);
      return String.fromCodePoint(code);
    }
    if (!(ref in ENTITIES)) throw new Error(`알 수 없는 엔터티 &${ref}; (${at})`);
    return ENTITIES[ref];
  });
}

export const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const escapeAttr = (s: string) => escapeText(s).replace(/"/g, '&quot;');
export const attrString = (attrs: Record<string, string>) =>
  Object.entries(attrs).map(([k, v]) => ` ${k}="${escapeAttr(v)}"`).join('');

const NAME = /[^\s/>=]+/y;
const ATTR = /\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
const TAG_END = /\s*(\/?)>/y;

export function parseXml(src: string): XmlElement {
  const stack: XmlElement[] = [];
  // Repeated layout elements often have exactly the same attributes. Cache only
  // complete, validated tag tails, for this parse only. Each node owns its attrs.
  const recent = new Map<string, { tail: string; attrs: Record<string, string>; closed: boolean }>();
  let root: XmlElement | undefined;
  let i = src.charCodeAt(0) === 0xfeff ? 1 : 0;
  const need = (token: string, from: number) => {
    const at = src.indexOf(token, from);
    if (at < 0) throw new Error(`닫히지 않은 구문(${from})`);
    return at;
  };
  const addText = (text: string, start: number, end: number) => {
    const parent = stack.at(-1);
    if (parent) parent.children.push({ text, start, end });
    else if (text.trim()) throw new Error(`루트 밖의 텍스트(${start})`);
  };
  while (i < src.length) {
    if (src[i] !== '<') {
      const next = src.indexOf('<', i);
      const end = next < 0 ? src.length : next;
      addText(decode(src.slice(i, end), i), i, end);
      i = end;
    } else if (src.startsWith('<?', i)) {
      i = need('?>', i) + 2;
    } else if (src.startsWith('<!--', i)) {
      i = need('-->', i) + 3;
    } else if (src.startsWith('<![CDATA[', i)) {
      const end = need(']]>', i);
      addText(src.slice(i + 9, end), i, end + 3);
      i = end + 3;
    } else if (src[i + 1] === '!') {
      throw new Error('DTD/엔터티 선언은 허용하지 않습니다');
    } else if (src[i + 1] === '/') {
      const end = need('>', i);
      const name = src.slice(i + 2, end).trim();
      const el = stack.pop();
      if (!el || el.name !== name) throw new Error(`짝이 맞지 않는 닫는 태그 </${name}> (${i})`);
      el.closeStart = i;
      el.end = end + 1;
      i = end + 1;
    } else {
      NAME.lastIndex = i + 1;
      const name = NAME.exec(src)?.[0];
      if (!name) throw new Error(`잘못된 태그(${i})`);
      const el: XmlElement = { name, attrs: {}, children: [], start: i, openEnd: 0, closeStart: 0, end: 0 };
      const start = NAME.lastIndex;
      const last = recent.get(name);
      let closed: boolean;
      if (last && src.startsWith(last.tail, start)) {
        el.attrs = { ...last.attrs };
        el.openEnd = start + last.tail.length;
        closed = last.closed;
      } else {
        let at = start;
        for (;;) {
          ATTR.lastIndex = at;
          const m = ATTR.exec(src);
          if (!m) break;
          el.attrs[m[1]] = decode(m[2] ?? m[3], at);
          at = ATTR.lastIndex;
        }
        TAG_END.lastIndex = at;
        const close = TAG_END.exec(src);
        if (!close) throw new Error(`잘못된 속성 또는 태그 끝(${at})`);
        el.openEnd = TAG_END.lastIndex;
        closed = !!close[1];
        if (at > start && el.openEnd - start <= 1024 && (last || recent.size < 128)) {
          recent.set(name, { tail: src.slice(start, el.openEnd), attrs: el.attrs, closed });
        }
      }
      const parent = stack.at(-1);
      if (parent) parent.children.push(el);
      else if (root) throw new Error('루트 요소가 둘 이상입니다');
      else root = el;
      if (closed) el.closeStart = el.end = el.openEnd;
      else stack.push(el);
      i = el.openEnd;
    }
  }
  if (stack.length) throw new Error(`닫히지 않은 요소 <${stack.at(-1)!.name}>`);
  if (!root) throw new Error('루트 요소가 없습니다');
  return root;
}

/** Start tag text with replaced attributes. */
export const startTag = (el: XmlElement, attrs = el.attrs) => `<${el.name}${attrString(attrs)}>`;

/** First element/attribute prefix used without an in-scope xmlns declaration, or undefined if all are bound. */
export function unboundPrefix(root: XmlElement): string | undefined {
  const walk = (el: XmlElement, scope: Set<string>): string | undefined => {
    let inner = scope;
    const names = Object.keys(el.attrs);
    for (const key of names) {
      if (!key.startsWith('xmlns:')) continue;
      if (inner === scope) inner = new Set(scope);
      inner.add(key.slice(6));
    }
    for (let i = -1; i < names.length; i++) {
      const name = i < 0 ? el.name : names[i];
      const colon = name.indexOf(':');
      const prefix = colon > 0 ? name.slice(0, colon) : '';
      if (prefix && prefix !== 'xmlns' && !inner.has(prefix)) return prefix;
    }
    for (const c of el.children) if (isElement(c)) { const bad = walk(c, inner); if (bad) return bad; }
    return undefined;
  };
  return walk(root, new Set(['xml']));
}
