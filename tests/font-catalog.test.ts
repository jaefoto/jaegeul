// @vitest-environment node
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const parse = (value: unknown): string[] => require('../electron/font-catalog.cjs').parseInstalledFonts(JSON.stringify(value));

describe('installed Mac font family catalog', () => {
  it('keeps localized Korean family names and removes duplicate faces without treating filenames as names', () => {
    const result = parse({ SPFontsDataType: [
      { _name: '한글 파일명 $(command).ttc', path: '/untrusted/path', typefaces: [
        { family: '함초롬바탕', fullname: '함초롬바탕 Bold', enabled: 'yes', valid: 'yes' },
        { family: '함초롬바탕', fullname: '함초롬바탕 Regular' },
        { family: '함초롬돋움' },
        { family: 'Apple SD Gothic Neo' },
        { family: ' Cafe\u0301 ' },
        { family: 'Café' },
      ] },
      { typefaces: [{ family: '페이퍼로지' }] },
    ] });
    expect(result).toHaveLength(5);
    expect(result).toEqual(expect.arrayContaining(['함초롬바탕', '함초롬돋움', 'Apple SD Gothic Neo', 'Café', '페이퍼로지']));
    expect(result).not.toContain('함초롬바탕 Bold');
    expect(result).not.toContain('한글 파일명 $(command).ttc');
  });

  it('ignores disabled or invalid fonts and malformed family metadata', () => {
    expect(parse({ SPFontsDataType: [
      { enabled: 'no', typefaces: [{ family: 'Disabled file' }] },
      { valid: 'no', typefaces: [{ family: 'Invalid file' }] },
      { typefaces: [
        { family: 'Disabled face', enabled: 'no' },
        { family: 'Invalid face', valid: 'no' },
        { family: '' }, { family: '  ' }, { family: 'bad\nname' },
        { family: 'x'.repeat(257) }, { family: 1 }, { family: ['Font'] },
        { family: { toString: 'Injected' } },
        { family: '사용 가능한 글꼴' },
      ] },
      null, 7, { typefaces: null },
    ] })).toEqual(['사용 가능한 글꼴']);
  });

  it('excludes hidden dot families and CSS generic names while keeping public fonts', () => {
    const listed = parse({ SPFontsDataType: [{ typefaces: [
      ...['.ADT Slab Numeric', ' .AppleSystemUIFont ', 'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong', 'SERIF'].map(family => ({ family })),
      { family: 'Public Serif' }, { family: '함초롬바탕' },
    ] }] });
    expect(listed).toHaveLength(2);
    expect(listed).toEqual(expect.arrayContaining(['Public Serif', '함초롬바탕']));
    expect(parse({ SPFontsDataType: [{ typefaces: [{ family: '.Hidden' }, { family: 'sans-serif' }, { family: '함초롬바탕' }] }] })).toEqual(['함초롬바탕']);
  });

  it('rejects malformed and missing catalogs instead of claiming the installed catalog is empty', () => {
    const { parseInstalledFonts } = require('../electron/font-catalog.cjs');
    for (const invalid of ['', '{', 'null', '[]', '{}', '{"SPFontsDataType":{}}', '{"SPFontsDataType":[]}']) {
      expect(() => parseInstalledFonts(invalid)).toThrow();
    }
    expect(() => parseInstalledFonts('x'.repeat(16 * 1024 * 1024 + 1))).toThrow();
  });
});
