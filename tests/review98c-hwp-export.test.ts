// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it, vi } from 'vitest';
import { completeHwpExport } from '../src/core/hwpx';
import { Recovery } from '../src/rhwp/recovery';

const { HwpDocument, initSync } = createRequire(import.meta.url)(
  '../public/rhwp-studio/rhwp.js',
) as typeof import('../public/rhwp-studio/rhwp.js');
const { isCompleteHwpx } = createRequire(import.meta.url)('../electron/hwpx-check.cjs');

it.each(['text', 'header', 'attachment', 'local size'])('rejects a damaged HWP export before repacking its %s', async part => {
  const files = unzipSync(readFileSync('samples/05-opaque-preservation.hwpx'));
  files['META-INF/rhwp-hwp5-origin'] = new Uint8Array([1]);
  files['Contents/header.xml'] = strToU8('<hh:head xmlns:hh="urn:head"><hh:refList></hh:refList></hh:head>');
  const raw = Buffer.from(zipSync(files, { level: 0 }));
  expect(isCompleteHwpx(raw)).toBe(true);
  expect(isCompleteHwpx(completeHwpExport(raw))).toBe(true);
  const at = part === 'text' ? raw.indexOf('이 문서는') : part === 'header' ? raw.indexOf('urn:head')
    : raw.indexOf(files['BinData/opaque.bin']);
  expect(at).toBeGreaterThan(0);
  if (part === 'text') Buffer.from('의').copy(raw, at);
  else if (part === 'local size') {
    const local = raw.indexOf('BinData/opaque.bin') - 30;
    expect(raw.readUInt32LE(local)).toBe(0x04034b50);
    raw[local + 18] ^= 1;
  } else raw[at] ^= 1;
  if (part !== 'attachment') expect(isCompleteHwpx(raw)).toBe(false);
  expect.soft(() => completeHwpExport(raw)).toThrow(/손상/);
  const recoveryWrite = vi.fn(), warn = vi.fn();
  const recovery = new Recovery({
    recoveryRead: vi.fn(), recoveryList: vi.fn(), recoveryUse: vi.fn(), recoveryRemove: vi.fn(), recoveryWrite,
  }, warn);
  const context = { isDirty: true, composing: false, recoveryRevision: 1 };
  const studio = { commands: { context: async () => context, execute: vi.fn() }, exportHwpx: async () => raw };
  for (const time of [0, 1600]) await recovery.poll(context, studio, '사본.hwpx', () => true, time);
  expect.soft(recoveryWrite).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledOnce();
});

async function snapshot(bytes: Uint8Array) {
  const recoveryWrite = vi.fn();
  const recovery = new Recovery({
    recoveryRead: vi.fn(), recoveryList: vi.fn(), recoveryUse: vi.fn(), recoveryRemove: vi.fn(), recoveryWrite,
  }, vi.fn());
  const context = { isDirty: true, composing: false, recoveryRevision: 4 };
  const studio = {
    commands: { context: async () => context, execute: vi.fn() },
    exportHwpx: async () => bytes,
  };
  for (const time of [0, 1600]) await recovery.poll(context, studio, '사본.hwpx', () => true, time);
  expect(recoveryWrite).toHaveBeenCalledOnce();
  return recoveryWrite.mock.calls[0][2] as Uint8Array;
}

it('can save the edited HWP recovery snapshot again when the source has no character definitions', async () => {
  initSync({ module: readFileSync('public/rhwp-studio/rhwp_bg.wasm') });
  const source = new HwpDocument(readFileSync('tests/fixtures/hwp/10-import.hwp'));
  try {
    source.insertText(0, 0, 0, '편집');
    const raw = source.exportHwpx();
    const draft = await snapshot(raw);
    const reopened = new HwpDocument(draft);
    try {
      const saved = reopened.exportHwpx();
      expect(new TextDecoder().decode(unzipSync(saved)['Contents/section0.xml'])).toContain('편집');
    } finally { reopened.free(); }
    const original = unzipSync(raw), output = unzipSync(draft);
    expect(Object.keys(output).sort()).toEqual(Object.keys(original).sort());
    for (const name of Object.keys(original)) {
      if (name !== 'Contents/header.xml') expect(output[name]).toEqual(original[name]);
    }
    expect(await snapshot(draft)).toBe(draft);
  } finally { source.free(); }
});

it.each(['comment', 'CDATA'])('repairs only the real empty reference list, leaving %s intact', kind => {
  const empty = '<hh:refList></hh:refList>';
  const marker = kind === 'comment' ? `<!--${empty}-->` : `<![CDATA[${empty}]]>`;
  const start = `\uFEFF<hh:head xmlns:hh="urn:head">${marker}`;
  const draft = (refs: string) => zipSync({
    ...unzipSync(readFileSync('samples/03-table.hwpx')),
    'META-INF/rhwp-hwp5-origin': new Uint8Array([1]),
    'Contents/header.xml': strToU8(start + refs + '</hh:head>'),
  });
  const repaired = unzipSync(completeHwpExport(draft(empty)));
  const xml = new TextDecoder('utf-8', { ignoreBOM: true }).decode(repaired['Contents/header.xml']);
  expect(xml).toContain(marker);
  expect(xml.startsWith(start + '<hh:refList><hh:charProperties')).toBe(true);
  for (const refs of ['<hh:refList><hh:charProperties/></hh:refList>', empty + empty, '']) {
    const unchanged = draft(refs);
    expect(completeHwpExport(unchanged)).toBe(unchanged);
  }
});

it('leaves ordinary documents and HWP exports with definitions untouched', async () => {
  const bytes = readFileSync('samples/03-table.hwpx');
  expect(await snapshot(bytes)).toBe(bytes);
  const withOrigin = zipSync({ ...unzipSync(bytes), 'META-INF/rhwp-hwp5-origin': new Uint8Array([1]) });
  expect(await snapshot(withOrigin)).toBe(withOrigin);
});

it('does not treat a commented example as an empty character list', async () => {
  const files = unzipSync(readFileSync('samples/03-table.hwpx'));
  files['META-INF/rhwp-hwp5-origin'] = new Uint8Array([1]);
  const key = 'Contents/header.xml';
  files[key] = new TextEncoder().encode('<hh:head xmlns:hh="urn:fixture"><!--<hh:refList></hh:refList>-->'
    + '<hh:refList><hh:charProperties itemCnt="1"/></hh:refList></hh:head>');
  const bytes = zipSync(files);
  expect((await snapshot(bytes)) === bytes).toBe(true);
});

const header = 'Contents/header.xml';
function oldCopy(list: string) {
  initSync({ module: readFileSync('public/rhwp-studio/rhwp_bg.wasm') });
  const source = new HwpDocument(readFileSync('tests/fixtures/hwp/10-import.hwp'));
  try {
    const files = unzipSync(source.exportHwpx());
    files[header] = strToU8(strFromU8(files[header]).replace(/<hh:refList>.*<\/hh:refList>/s, list));
    return zipSync(files);
  } finally { source.free(); }
}

it.each(['<hh:refList/>', '<hh:refList>\n  </hh:refList>'])('resaves a restored empty list %s', async list => {
  const draft = await snapshot(oldCopy(list));
  const doc = new HwpDocument(draft);
  try {
    doc.insertText(0, 0, 0, '다시편집');
    expect(strFromU8(unzipSync(doc.exportHwpx())['Contents/section0.xml'])).toContain('다시편집');
  } finally { doc.free(); }
  expect(await snapshot(draft)).toBe(draft);
});

it.each(['<hh:refList other="1"/>', '<hh:refList><!--keep--></hh:refList>', '<hh:refList/><hh:refList/>',
  '<hh:refList><hh:charProperties itemCnt="1"/></hh:refList>'])('leaves %s intact', async list => {
  const bytes = oldCopy(list);
  expect(await snapshot(bytes)).toBe(bytes);
});
