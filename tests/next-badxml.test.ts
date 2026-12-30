// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { openHwpx } from '../src/core/hwpx';
import { desktopHarness } from './fixtures/desktopHarness';

const { createRecoveryStore } = createRequire(import.meta.url)('../electron/recovery-store.cjs');
const original = readFileSync('samples/08-two-sections.hwpx');

it.each([
  ['Contents/section1.xml', 'hs:sec', '두 번째 구역입니다.'],
  ['Contents/header.xml', 'hh:head', '</hh:styles>'],
  ['Contents/content.hpf', 'opf:package', '</opf:metadata>'],
])('rejects truncated XML in a complete ZIP before replacing the file or draft (%s)', async (part, tag, marker) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-incomplete-xml-'));
  try {
    const name = '두 구역.hwpx', file = path.join(dir, name);
    writeFileSync(file, original);
    const { electron, handlers, event } = desktopHarness();
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
    const { revision } = await handlers.get('hancraft:open')!(event);
    const save = (bytes: Uint8Array) => handlers.get('hancraft:save')!(event, [...bytes], name,
      { mode: 'save', path: file, revision });
    const id = randomUUID(), drafts = createRecoveryStore(dir);
    drafts.use(id);
    await drafts.write(id, name, original);

    // All entries are present and their recorded checksums match the bytes.
    const parts = unzipSync(original);
    const xml = strFromU8(parts[part]);
    const at = xml.indexOf(marker);
    expect(at).toBeGreaterThan(0);
    parts[part] = strToU8(xml.slice(0, at + marker.length));
    const broken = zipSync(parts);
    expect(() => openHwpx(broken)).toThrow(/XML/);
    await expect.soft(save(broken)).rejects.toThrow(/문서|HWPX|저장/);
    await expect.soft(drafts.write(id, name, broken)).rejects.toThrow(/복구본/);
    expect.soft(readFileSync(file).equals(original)).toBe(true);
    expect.soft(Buffer.from(await createRecoveryStore(dir).read(id)).equals(original)).toBe(true);

    // Some public documents use ns0 for the root. XML also permits comments
    // and processing instructions outside the root and whitespace in an end tag.
    const [prefix, local] = tag.split(':');
    const valid = xml.replaceAll(prefix + ':', 'ns0:').replace('xmlns:' + prefix + '=', 'xmlns:ns0=')
      .replace('?>', '?><!-- 머리 -->').replace('</ns0:' + local + '>', '</ns0:' + local + ' >');
    parts[part] = strToU8('\uFEFF' + valid + '\n<!-- 끝 --><?done ok?>\n');
    const retry = zipSync(parts, { level: 0 });
    expect(JSON.stringify(openHwpx(retry).content)).toContain('두 번째 구역입니다.');
    await save(retry);
    await drafts.write(id, name, retry);
    expect(readFileSync(file).equals(retry)).toBe(true);
    expect(Buffer.from(await createRecoveryStore(dir).read(id)).equals(retry)).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('checks element nesting even if the section closing tag survives', () => {
  const { isCompleteHwpx } = createRequire(import.meta.url)('../electron/hwpx-check.cjs');
  const parts = unzipSync(original), key = 'Contents/section1.xml';
  const xml = strFromU8(parts[key]);
  parts[key] = strToU8(xml.replace('</hp:t>', '<![CDATA[</hp:t>]]><!-- </hp:t> --></hp:t>'));
  expect(isCompleteHwpx(zipSync(parts))).toBe(true);
  parts[key] = strToU8(xml.replace('</hp:t>', '<![CDATA[</hp:t>]]><!-- </hp:t> -->'));
  expect(isCompleteHwpx(zipSync(parts))).toBe(false);
});

it.each([
  ['<hp:t broken>', /속성/],
  ['<hp:t>&#x110000;', /문자 참조/],
  ['<hp:t title="&missing;">', /엔터티/],
] as const)('keeps both good copies when the XML reader rejects %s', async (tag, error) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-attribute-'));
  try {
    const name = '속성.hwpx', file = path.join(dir, name);
    writeFileSync(file, original);
    const { electron, handlers, event } = desktopHarness();
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
    const { revision } = await handlers.get('hancraft:open')!(event);
    const id = randomUUID(), drafts = createRecoveryStore(dir);
    drafts.use(id);
    await drafts.write(id, name, original);
    const parts = unzipSync(original), part = 'Contents/section1.xml';
    const xml = strFromU8(parts[part]);
    const variant = (tag: string) => zipSync({ ...parts, [part]: strToU8(xml.replace('<hp:t>', tag)) });
    const broken = variant(tag);
    expect(() => openHwpx(broken)).toThrow(error);
    const save = (bytes: Uint8Array) => handlers.get('hancraft:save')!(event, [...bytes], name,
      { mode: 'save', path: file, revision });
    await expect.soft(save(broken)).rejects.toThrow(/HWPX/);
    await expect.soft(drafts.write(id, name, broken)).rejects.toThrow(/복구본/);
    expect.soft(readFileSync(file).equals(original)).toBe(true);
    expect.soft(Buffer.from(await drafts.read(id)).equals(original)).toBe(true);
    const good = variant(`<hp:t title = 'a &amp; b > c'\n xml:space="preserve" >` +
      '<!-- &missing; --><?meta &missing;?><![CDATA[&#x110000;]]>&#xAC00;&#65;');
    expect(() => openHwpx(good)).not.toThrow();
    await drafts.write(id, name, good);
    await save(good);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('keeps the document and draft if one byte of a Korean character is lost in a repacked section', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-section-text-'));
  try {
    const name = '한글.hwpx', file = path.join(dir, name);
    writeFileSync(file, original);
    const { electron, handlers, event } = desktopHarness();
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
    const { revision } = await handlers.get('hancraft:open')!(event);
    const id = randomUUID(), drafts = createRecoveryStore(dir);
    drafts.use(id);
    await drafts.write(id, name, original);

    const parts = unzipSync(original), key = 'Contents/section1.xml';
    const section = Buffer.from(parts[key]);
    const offset = section.indexOf('두 번째 구역입니다.');
    expect(offset).toBeGreaterThan(0);
    const damaged = Buffer.concat([section.subarray(0, offset + 1), section.subarray(offset + 2)]);
    expect(() => new TextDecoder('utf-8', { fatal: true }).decode(damaged)).toThrow();
    const save = (section: Uint8Array) => handlers.get('hancraft:save')!(event,
      [...zipSync({ ...parts, [key]: section })], name, { mode: 'save', path: file, revision });
    await expect.soft(save(damaged)).rejects.toThrow(/HWPX/);
    await expect.soft(drafts.write(id, name, zipSync({ ...parts, [key]: damaged }))).rejects.toThrow(/복구본/);
    expect.soft(readFileSync(file).equals(original)).toBe(true);
    expect.soft(Buffer.from(await drafts.read(id)).equals(original)).toBe(true);
    // An actual U+FFFD is valid text, different from a decoder substituting it for damaged bytes.
    const valid = strToU8(strFromU8(section).replace('두 번째', '두 번째 �'));
    await save(valid);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
