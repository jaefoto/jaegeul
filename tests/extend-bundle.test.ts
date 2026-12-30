// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';

// Load the same prebuilt glue and binary as Studio without starting Electron.
const { HwpDocument, initSync } = createRequire(import.meta.url)(
  '../public/rhwp-studio/rhwp.js',
) as typeof import('../public/rhwp-studio/rhwp.js');

beforeAll(() => {
  initSync({ module: readFileSync('public/rhwp-studio/rhwp_bg.wasm') });
});

function visibleText(doc: InstanceType<typeof HwpDocument>) {
  const text = doc.renderPageSvg(0).matchAll(/<text[^>]*>([^<]*)/g);
  return Array.from(text, match => match[1]).join('');
}

const hml = Buffer.from('\uFEFF<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<HWPML Version="2.9"><HEAD/><BODY><SECTION><P><TEXT><CHAR>저장시험</CHAR></TEXT></P></SECTION></BODY><TAIL/></HWPML>');

it('renders HML and preserves edited text and page count when reopened as HWPX', () => {
  const source = new HwpDocument(hml);
  try {
    expect(source.getSourceFormat()).toBe('hml');
    expect(source.pageCount()).toBe(1);
    expect(visibleText(source)).toContain('저장시험');
    source.insertText(0, 0, 0, '수정');
    expect(visibleText(source)).toContain('수정저장시험');
    const reopened = new HwpDocument(source.exportHwpx());
    try {
      expect(reopened.getSourceFormat()).toBe('hwpx');
      expect(reopened.pageCount()).toBe(source.pageCount());
      expect(visibleText(reopened)).toContain('수정저장시험');
    } finally {
      reopened.free();
    }
  } finally {
    source.free();
  }
});

it('reports encryption when opening the public encrypted HWP fixture without a password', () => {
  const bytes = readFileSync('tests/fixtures/hwp/12-encrypted.hwp');
  expect(() => new HwpDocument(bytes).free()).toThrow(/암호/);
});

it.each(['hwp', 'hwpx'])('reopens a new protected %s with its own password and renders the text', format => {
  // The shipped JS exposes openWithPassword but its accompanying .d.ts omits it.
  const api = HwpDocument as typeof HwpDocument & {
    openWithPassword(data: Uint8Array, password: string): InstanceType<typeof HwpDocument>;
  };
  const password = randomUUID().slice(0, 12);
  const source = new HwpDocument(hml);
  try {
    const protectedBytes = format === 'hwp'
      ? source.exportHwpWithPassword(password)
      : source.exportHwpxWithPassword(password);
    expect(() => new HwpDocument(protectedBytes).free()).toThrow(/비밀번호가 필요한 암호 문서/);
    const reopened = api.openWithPassword(protectedBytes, password);
    try {
      expect(reopened.getSourceFormat()).toBe(format);
      expect(reopened.pageCount()).toBe(1);
      expect(visibleText(reopened)).toContain('저장시험');
    } finally {
      reopened.free();
    }
  } finally {
    source.free();
  }
});
