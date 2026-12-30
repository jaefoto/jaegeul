// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it, vi } from 'vitest';
import { prepareStudioExport, studioSource } from '../src/core/hwpx';
import { Recovery } from '../src/rhwp/recovery';
import { desktopHarness } from './fixtures/desktopHarness';
import { makePackage } from './fixtures/savePackages';

const { HwpDocument, initSync } = createRequire(import.meta.url)(
  '../public/rhwp-studio/rhwp.js',
) as typeof import('../public/rhwp-studio/rhwp.js');
initSync({ module: readFileSync('public/rhwp-studio/rhwp_bg.wasm') });
const source = readFileSync('samples/05-opaque-preservation.hwpx');
const list = 'Contents/content.hpf';
const xml = 'Custom/opaque.xml', attachment = 'BinData/opaque.bin';
function edit(bytes: Uint8Array) {
  const doc = new HwpDocument(bytes);
  try {
    doc.insertText(0, 0, 0, '추가본문');
    return doc.exportHwpx();
  } finally { doc.free(); }
}
const raw = edit(source);

it('saves an edit with a 65 MiB binary attachment and its manifest flags', () => {
  const input = makePackage('65 MiB attachment');
  const out = unzipSync(prepareStudioExport(edit(input), studioSource(input)));
  expect(out[attachment].length).toBe(65 * 1024 * 1024);
  expect(strFromU8(out[list])).toContain('isEmbeded="1" href="BinData/opaque.bin"');
  expect(strFromU8(out['Contents/section0.xml'])).toContain('추가본문');
}, 30000);

it('compares the saved, recovered and resaved files on disk against the source', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'jaegeul-opaque-'));
  const { handlers, event, electron, ready, win } = desktopHarness(true, '', '원본.hwpx', true);
  electron.app.getPath.mockReturnValue(root);
  ready();
  try {
    const file = path.join(root, '원본.hwpx'), copy = path.join(root, '사본.hwpx');
    writeFileSync(file, source);
    const invoke = (method: string, ...args: unknown[]) => handlers.get('hancraft:' + method)!(event, ...args);
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
    const opened = await invoke('open');
    const input = studioSource(Uint8Array.from(opened.bytes));
    const output = prepareStudioExport(raw, input);
    const warning = vi.fn();
    const recovery = new Recovery({
      recoveryRead: id => invoke('recoveryRead', id), recoveryList: () => invoke('recoveryList'),
      recoveryUse: id => invoke('recoveryUse', id), recoveryRemove: id => invoke('recoveryRemove', id),
      recoveryWrite: (id, title, bytes) => invoke('recoveryWrite', id, title, bytes),
    }, warning);
    const ctx = { isDirty: true, composing: false, recoveryRevision: 1 };
    const studio = { commands: { context: async () => ctx, execute: vi.fn() }, exportHwpx: async () => raw };
    for (const now of [0, 1600]) await recovery.poll(ctx, studio, opened.name, () => true, now, undefined, input);
    expect(warning).not.toHaveBeenCalled();
    await invoke('recoveryUse', null);
    const drafts = await invoke('recoveryList');
    expect(drafts).toHaveLength(1);
    const recovered = Uint8Array.from(await invoke('recoveryRead', drafts[0].id));
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ filePath: copy });
    const saved = await invoke('save', [...output], opened.name, { mode: 'saveAs' });
    const first = readFileSync(copy);
    expect(Buffer.from(recovered)).toEqual(first);
    const second = prepareStudioExport(edit(recovered), studioSource(recovered));
    await invoke('save', [...second], saved.name, { mode: 'save', path: copy, revision: saved.revision });
    const expected = unzipSync(source);
    const entries = (data: Uint8Array) => strFromU8(data).match(/<opf:item [^>]*href="(?:BinData|Custom)\/[^>]+\/>/g);
    for (const [index, data] of [first, recovered, readFileSync(copy)].entries()) {
      const files = unzipSync(data);
      expect(Object.keys(files).filter(k => /^(BinData|Custom)\//.test(k)).sort()).toEqual([attachment, xml]);
      for (const key of [attachment, xml]) expect(files[key]).toEqual(expected[key]);
      expect(entries(files[list])).toEqual(entries(expected[list]));
      expect(strFromU8(files['Contents/section0.xml']).match(/추가본문/g)).toHaveLength(index === 2 ? 2 : 1);
    }
    expect(readFileSync(file)).toEqual(source);
  } finally {
    win.on.mock.calls.find(([name]) => name === 'closed')![1]();
    rmSync(root, { recursive: true, force: true });
  }
});

it('keeps the order of custom and attachment records through a second edit', () => {
  const records = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)[list])
    .match(/<opf:item [^>]*href="(?:BinData|Custom)\/[^>]+\/>/g);
  const first = prepareStudioExport(raw, studioSource(source));
  expect.soft(records(first)).toEqual(records(source));
  expect(records(prepareStudioExport(edit(first), studioSource(first)))).toEqual(records(source));
});

it.each([
  ['image1', 'opaque.bin', 'opaque.bin'],
  ['opaqueBinary', 'image1.bin', 'image1.bin'],
  ['image1', 'image1.bin', 'image1.bin'],
  ['opaqueBinary', '표 1.bin', '%ED%91%9C%201.bin'],
  ['opaqueBinary', '100% 할인.bin', '100%%20할인.bin'],
  ['opaqueBinary', '%30 원.bin', '%2530%20원.bin'],
  ['opaqueBinary', '%2530%20원.bin', '%30 원.bin'],
  ['opaqueBinary', '자료.dat', '자료.dat'],
])('keeps manifest attributes and the ZIP entry through two edits (%s, %s, %s)', (id, entry, href) => {
  const files = unzipSync(source);
  const data = files[attachment], name = 'BinData/' + entry;
  delete files[attachment];
  delete files[xml];
  files[name] = data;
  const record = `<opf:item id="${id}" href="BinData/${href}" media-type="application/octet-stream" title="검토 자료"/>`;
  files[list] = strToU8(strFromU8(files[list]).replace(/<opf:item id="opaqueXML"[^>]+\/>/, '')
    .replace(/<opf:item id="opaqueBinary"[^>]+\/>/, record));
  let bytes: Uint8Array = zipSync(files);
  for (let i = 0; i < 2; i++) {
    bytes = prepareStudioExport(edit(bytes), studioSource(bytes));
    const out = unzipSync(bytes);
    expect(Object.keys(out).filter(key => key.startsWith('BinData/'))).toEqual([name]);
    expect(out[name]).toEqual(data);
    expect(strFromU8(out[list]).match(/<opf:item [^>]*href="BinData\/[^>]+\/>/g)).toEqual([record]);
  }
});

it.each([xml, attachment])('preserves an escaped directory separator in the reference to %s', part => {
  const files = unzipSync(source);
  const href = part.replace('/', '%2F');
  files[list] = strToU8(strFromU8(files[list]).replace(part, href));
  if (part === attachment) {
    delete files[xml];
    files[list] = strToU8(strFromU8(files[list]).replace(/<opf:item id="opaqueXML"[^>]+\/>/, ''));
  }
  const bytes = zipSync(files);
  expect(studioSource(bytes)?.original).toBe(bytes);
  let saved: Uint8Array = bytes;
  for (let i = 0; i < 2; i++) {
    saved = prepareStudioExport(edit(saved), studioSource(saved));
    const result = unzipSync(saved);
    expect(result[part]).toEqual(files[part]);
    expect(strFromU8(result[list])).toContain('href="' + href + '"');
  }
});

it('refuses to replace an occupied path when the attachment directory separator was escaped', () => {
  const files = unzipSync(source);
  files[list] = strToU8(strFromU8(files[list]).replace(attachment, 'BinData%2Fopaque.bin'));
  const input = zipSync(files);
  const output = unzipSync(edit(input));
  output[attachment] = new Uint8Array([1]);
  expect(() => prepareStudioExport(zipSync(output), studioSource(input))).toThrow(/사용자 정의/);
});

it('keeps the escaped name of a custom part without changing its real archive path', () => {
  const files = unzipSync(source);
  const name = 'Custom/공백 포함.xml', href = 'Custom/공백%20포함.xml';
  files[name] = files[xml];
  delete files[xml];
  files[list] = strToU8(strFromU8(files[list]).replace(xml, href));
  const bytes = zipSync(files);
  const saved = unzipSync(prepareStudioExport(edit(bytes), studioSource(bytes)));
  expect(saved[name]).toEqual(files[name]);
  expect(saved[href]).toBeUndefined();
  expect(strFromU8(saved[list])).toContain('href="' + href + '"');
});

it.each(['duplicate', 'referenced', 'different', 'literal'])('does not guess a replacement for an empty attachment (%s)', kind => {
  const files = unzipSync(source);
  if (kind !== 'literal') {
    files['BinData/표 1.bin'] = files[attachment];
    delete files[attachment];
    files[list] = strToU8(strFromU8(files[list]).replace(attachment, 'BinData/표%201.bin'));
  }
  const output = unzipSync(raw);
  output['BinData/image1.bin'] = kind === 'different' ? new Uint8Array([1]) : new Uint8Array();
  if (kind === 'duplicate') {
    output['BinData/image2.bin'] = new Uint8Array();
    output[list] = strToU8(strFromU8(output[list]).replace('</opf:manifest>',
      '<opf:item id="image2" href="BinData/image2.bin" media-type="application/octet-stream"/></opf:manifest>'));
  }
  if (kind === 'referenced') output['Contents/section0.xml'] = strToU8('<pic binaryItemIDRef="image1"/>');
  expect(() => prepareStudioExport(zipSync(output), studioSource(zipSync(files)))).toThrow(/사용자 정의/);
});

it('does not repack a corrupt edited section into either a saved copy or a draft', async () => {
  const damaged = Buffer.from(zipSync(unzipSync(raw), { level: 0 }));
  const at = damaged.indexOf('추가본문');
  expect(at).toBeGreaterThan(0);
  Buffer.from('주').copy(damaged, at);
  expect.soft(() => prepareStudioExport(damaged, studioSource(source))).toThrow(/손상/);
  const recoveryWrite = vi.fn(), warn = vi.fn();
  const recovery = new Recovery({
    recoveryRead: vi.fn(), recoveryList: vi.fn(), recoveryUse: vi.fn(), recoveryRemove: vi.fn(), recoveryWrite,
  }, warn);
  const ctx = { isDirty: true, composing: false, recoveryRevision: 1 };
  const studio = { commands: { context: async () => ctx, execute: vi.fn() }, exportHwpx: async () => damaged };
  for (const time of [0, 1600]) await recovery.poll(ctx, studio, '첨부.hwpx', () => true, time, undefined, studioSource(source));
  expect.soft(recoveryWrite).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledOnce();
});

it('keeps standalone non-image attachments even without a Custom directory', () => {
  const files = unzipSync(source);
  delete files[xml];
  files[list] = strToU8(strFromU8(files[list]).replace(/<opf:item id="opaqueXML"[^>]+\/>/, ''));
  const bytes = zipSync(files);
  const restored = unzipSync(prepareStudioExport(edit(bytes), studioSource(bytes)));
  expect(restored[attachment]).toEqual(files[attachment]);
  expect(strFromU8(restored[list])).toContain('id="opaqueBinary" href="BinData/opaque.bin"');
});

it('preserves unregistered files, avoids duplicate attachments and leaves unedited archives alone', () => {
  expect(prepareStudioExport(source, studioSource(source))).toBe(source);
  const files = unzipSync(source);
  files['Custom/다른 파일'] = strToU8('다른 자료');
  const first = prepareStudioExport(raw, studioSource(zipSync(files)));
  const twice = unzipSync(prepareStudioExport(edit(first), studioSource(first)));
  expect(twice['Custom/다른 파일']).toEqual(files['Custom/다른 파일']);
  expect(Object.keys(twice).filter(name => name.startsWith('BinData/'))).toEqual([attachment]);
  expect(strFromU8(twice[list]).match(/id="opaqueXML"/g)).toHaveLength(1);
});

it.each(['occupied', 'ambiguous', 'referenced', 'spine', 'type'])('refuses conflicting output (%s)', conflict => {
  const files = unzipSync(conflict === 'type' ? source : raw);
  let manifest = strFromU8(files[list]);
  if (conflict === 'occupied') files[xml] = strToU8('다른 내용');
  if (conflict === 'ambiguous') {
    files['BinData/image2.bin'] = files['BinData/image1.bin'];
    manifest = manifest.replace('</opf:manifest>',
      '<opf:item id="image2" href="BinData/image2.bin" media-type="application/octet-stream"/></opf:manifest>');
  }
  if (conflict === 'referenced') files['Contents/section0.xml'] = strToU8('<pic binaryItemIDRef="image1"/>');
  if (conflict === 'spine') manifest = manifest.replace('</opf:spine>', '<opf:itemref idref="image1"/></opf:spine>');
  if (conflict === 'type') manifest = manifest.replace('application/octet-stream', 'image/png');
  files[list] = strToU8(manifest);
  expect(() => prepareStudioExport(zipSync(files), studioSource(source))).toThrow(/사용자 정의/);
});

it.each([
  ['image1', 'BinData/opaque.bin'],
  ['opaqueBinary', 'BinData/image1.bin'],
])('retains an attachment when just one of its identifiers matches the export (%s, %s)', (id, name) => {
  const files = unzipSync(source);
  const blob = files[attachment];
  delete files[attachment];
  files[name] = blob;
  files[list] = strToU8(strFromU8(files[list]).replace('opaqueBinary', id).replace(attachment, name));
  const bytes = zipSync(files);
  const output = unzipSync(prepareStudioExport(edit(bytes), studioSource(bytes)));
  expect(output[name]).toEqual(blob);
  expect(strFromU8(output[list])).toContain(`id="${id}" href="${name}"`);
});

it.each(['Custom/표 1.xml', 'Custom/%ED%91%9C%201.xml'])('keeps a Korean custom path as stored (%s)', name => {
  const files = unzipSync(source);
  const content = files[xml];
  delete files[xml];
  files[name] = content;
  const href = 'Custom/%ED%91%9C%201.xml';
  files[list] = strToU8(strFromU8(files[list]).replace(xml, href));
  const bytes = zipSync(files);
  const output = unzipSync(prepareStudioExport(edit(bytes), studioSource(bytes)));
  expect(output[name]).toEqual(content);
  expect(strFromU8(output[list])).toContain(`href="${href}"`);
});

it('restores the stored Korean attachment name separately from the manifest URL', () => {
  const files = unzipSync(source);
  files['BinData/표 1.bin'] = files[attachment];
  delete files[attachment];
  files[list] = strToU8(strFromU8(files[list]).replace(attachment, 'BinData/%ED%91%9C%201.bin'));
  const bytes = zipSync(files);
  const output = unzipSync(prepareStudioExport(edit(bytes), studioSource(bytes)));
  expect(output['BinData/표 1.bin']).toEqual(files['BinData/표 1.bin']);
  expect(strFromU8(output[list])).toContain('href="BinData/%ED%91%9C%201.bin"');
});

it('refuses to use an unrelated empty part for two candidate attachments', () => {
  const files = unzipSync(source);
  files['BinData/표 1.bin'] = files[attachment];
  delete files[attachment];
  files['BinData/두번째.bin'] = new Uint8Array([3]);
  files[list] = strToU8(strFromU8(files[list]).replace(attachment, 'BinData/%ED%91%9C%201.bin'));
  const bytes = zipSync(files);
  expect(() => prepareStudioExport(edit(bytes), studioSource(bytes))).toThrow(/사용자 정의/);
});

it.each(['Extensions/기록.xml', 'Attachments/기록.xml', 'Attachments/하위 폴더/자료.bin'])(
  'keeps %s even when the package has no other opaque parts', key => {
    const files = unzipSync(source);
    const binary = key.endsWith('.bin');
    const id = binary ? 'opaqueBinary' : 'opaqueXML';
    files[key] = files[binary ? attachment : xml];
    delete files[xml];
    delete files[attachment];
    const remove = binary ? /<opf:item id="opaqueXML"[^>]+\/>/ : /<opf:item id="opaqueBinary"[^>]+\/>/;
    files[list] = strToU8(strFromU8(files[list]).replace(remove, '').replace(binary ? attachment : xml, key));
    let bytes: Uint8Array = zipSync(files);
    for (let i = 0; i < 2; i++) {
      bytes = prepareStudioExport(edit(bytes), studioSource(bytes));
      const saved = unzipSync(bytes);
      expect(saved[key]).toEqual(files[key]);
      expect(strFromU8(saved[list])).toContain(`id="${id}" href="${key}"`);
    }
  });

it('keeps the order and repetitions of custom spine links across two edited exports', () => {
  const files = unzipSync(source);
  const head = '<opf:itemref idref="opaqueXML" linear="no"/>';
  const tail = '<opf:itemref idref="opaqueXML" linear="yes"/>';
  files[list] = strToU8(strFromU8(files[list])
    .replace('<opf:itemref idref="section0"', head + '<opf:itemref idref="section0"')
    .replace('</opf:spine>', tail + '</opf:spine>'));
  let bytes: Uint8Array = zipSync(files);
  for (let i = 0; i < 2; i++) {
    bytes = prepareStudioExport(edit(bytes), studioSource(bytes));
    const manifest = strFromU8(unzipSync(bytes)[list]);
    expect(manifest.match(/<opf:itemref [^>]*>/g)).toEqual([
      '<opf:itemref idref="header" linear="yes"/>', head, '<opf:itemref idref="section0" linear="yes"/>', tail,
    ]);
  }
});

it('does not bring back deleted section links or duplicate existing custom spine entries', () => {
  const files = unzipSync(source);
  const link = '<opf:itemref idref="opaqueXML" linear="no"/>';
  files[list] = strToU8(strFromU8(files[list]).replace('</opf:spine>', link + link + '</opf:spine>'));
  const bytes = zipSync(files);
  const output = unzipSync(raw);
  output[list] = strToU8(strFromU8(output[list]).replace('idref="section0"', 'idref="newSection"')
    .replace('id="section0"', 'id="newSection"'));
  const saved = prepareStudioExport(zipSync(output), studioSource(bytes));
  const again = strFromU8(unzipSync(prepareStudioExport(saved, studioSource(bytes)))[list]);
  expect(again).not.toContain('idref="section0"');
  expect(again).toContain('idref="newSection"');
  expect(again.match(/idref="opaqueXML"/g)).toHaveLength(2);
});

it('resolves only internal image names, keeps literal matches and returns untouched bytes until an edit', () => {
  const files = unzipSync(readFileSync('samples/01-korean.hwpx'));
  const literal = 'BinData/real%20file.png';
  const names = ['BinData/표 1.png', literal, 'BinData/real file.png', 'BinData/외부 그림.png'];
  for (const [index, name] of names.entries()) files[name] = new Uint8Array([index + 1]);
  const items = [names[3], names[0], literal].map((name, i) =>
    `<opf:item id="photo${i}" href="${name === literal ? name : encodeURI(name)}" media-type="image/png" isEmbeded="${i === 0 ? 0 : 1}"/>`);
  files[list] = strToU8(strFromU8(files[list]).replace('</opf:manifest>', items.join('') + '</opf:manifest>'));
  const bytes = zipSync(files);
  const normalized = studioSource(bytes)!;
  expect(normalized.input).not.toBe(bytes);
  const xml = strFromU8(unzipSync(normalized.input)[list]);
  expect(xml).toContain(items[0]);
  expect(xml).toContain(items[1].replace(encodeURI(names[0]), names[0]));
  expect(xml).toContain(items[2]);
  expect(prepareStudioExport(normalized.input.slice(), normalized)).toBe(bytes);
  // Deleting pictures must not revive the unedited source.
  const deleted = readFileSync('samples/01-korean.hwpx');
  expect(prepareStudioExport(deleted, normalized)).toBe(deleted);
});

it('does not silently pick an identity for identical attachments after a real Studio edit', () => {
  const files = unzipSync(source);
  files['BinData/another.bin'] = files[attachment].slice();
  files[list] = strToU8(strFromU8(files[list]).replace('</opf:manifest>',
    '<opf:item id="another" href="BinData/another.bin" media-type="application/octet-stream"/></opf:manifest>'));
  const original = zipSync(files);
  const context = studioSource(original);
  expect(prepareStudioExport(original, context)).toBe(original);
  const output = edit(original);
  expect(Object.keys(unzipSync(output)).filter(key => key.startsWith('BinData/'))).toHaveLength(2);
  expect(() => prepareStudioExport(output, context)).toThrow(/사용자 정의/);
});

it('refuses to guess which of two escaped picture names to load', () => {
  const files = unzipSync(readFileSync('samples/01-korean.hwpx'));
  files['BinData/표 1.png'] = new Uint8Array([1]);
  files['BinData/표%201.png'] = new Uint8Array([2]);
  const item = '<opf:item id="photo" href="BinData/%ED%91%9C%201.png" media-type="image/png" isEmbeded="1"/>';
  files[list] = strToU8(strFromU8(files[list]).replace('</opf:manifest>', item + '</opf:manifest>'));
  expect(() => studioSource(zipSync(files))).toThrow(/이름이 겹치는 그림/);
});

it.each([
  ['BinData%2F표%201.png', 'BinData/표 1.png'],
  ['BinData/표 1.png', 'BinData/%ED%91%9C%201.png'],
  ['BinData/표%201.png', 'BinData/%ED%91%9C 1.png'],
  ['BinData/100%20.png', 'BinData/100%2520.png'],
])('resolves embedded picture %s to the exact ZIP name %s', (href, name) => {
  const files = unzipSync(readFileSync('samples/01-korean.hwpx'));
  files[name] = new Uint8Array([1]);
  const item = `<opf:item id="photo" href="${href}" media-type="image/png" isEmbeded="1"/>`;
  files[list] = strToU8(strFromU8(files[list]).replace('</opf:manifest>', item + '</opf:manifest>'));
  const bytes = zipSync(files);
  const context = studioSource(bytes)!;
  expect(strFromU8(unzipSync(context.input)[list])).toContain(item.replace(href, name));
  expect(prepareStudioExport(context.input, context)).toBe(bytes);

  files[list] = strToU8(strFromU8(files[list]).replace('isEmbeded="1"', 'isEmbeded="0"'));
  expect(studioSource(zipSync(files))).toBeUndefined();
});

it('does not select either of two encoded pictures unless there is a literal match', () => {
  const files = unzipSync(readFileSync('samples/01-korean.hwpx'));
  files['BinData/표%201.png'] = new Uint8Array([1]);
  files['BinData/%ED%91%9C 1.png'] = new Uint8Array([2]);
  files[list] = strToU8(strFromU8(files[list]).replace('</opf:manifest>',
    '<opf:item id="photo" href="BinData/표 1.png" media-type="image/png"/></opf:manifest>'));
  expect(() => studioSource(zipSync(files))).toThrow(/이름이 겹치는 그림/);
  files['BinData/표 1.png'] = new Uint8Array([3]);
  expect(studioSource(zipSync(files))).toBeUndefined();
});

it.each(['BinData/추가.bin', 'BinData/image1.bin'])('keeps unlisted %s after restoring generated names', name => {
  const files = unzipSync(source);
  files[name] = new Uint8Array([7, 4, 5]);
  let bytes: Uint8Array = zipSync(files);
  for (let i = 0; i < 2; i++) {
    bytes = prepareStudioExport(edit(bytes), studioSource(bytes));
    const result = unzipSync(bytes);
    expect(result[name]).toEqual(files[name]);
    expect(result[attachment]).toEqual(files[attachment]);
    expect(strFromU8(result[list])).not.toContain(name);
  }
});

it('refuses to overwrite a new binary with an unlisted original of the same name', () => {
  const files = unzipSync(readFileSync('samples/01-korean.hwpx'));
  const key = 'BinData/new.bin';
  files[key] = new Uint8Array([7]);
  const bytes = zipSync(files);
  const output = unzipSync(edit(bytes));
  output[key] = new Uint8Array([8]);
  expect(() => prepareStudioExport(zipSync(output), studioSource(bytes))).toThrow(/사용자 정의/);
});

it.each(['BinData/표 1.bin', 'BinData/표%201.bin'])('does not revive a removed listed object %s', name => {
  const files = unzipSync(readFileSync('samples/01-korean.hwpx'));
  files[name] = new Uint8Array([8]);
  files[list] = strToU8(strFromU8(files[list]).replace('</opf:manifest>',
    '<opf:item id="embedded" href="BinData/%ED%91%9C%201.bin" media-type="application/x-ole"/></opf:manifest>'));
  const bytes = zipSync(files);
  const removed = readFileSync('samples/01-korean.hwpx');
  expect(unzipSync(prepareStudioExport(removed, studioSource(bytes)))[name]).toBeUndefined();
});

it.each(['BinData/외부%20그림.png', 'https://example.invalid/한글%20그림.png'])(
  'preserves a non-embedded reference %s without importing any bytes', href => {
    const files = unzipSync(readFileSync('samples/01-korean.hwpx'));
    const link = `<opf:item id="link" href="${href}" media-type="image/png" isEmbeded="0"/>`;
    files[list] = strToU8(strFromU8(files[list]).replace('</opf:manifest>', link + '</opf:manifest>'));
    let bytes: Uint8Array = zipSync(files);
    for (let i = 0; i < 2; i++) {
      const result = prepareStudioExport(edit(bytes), studioSource(bytes));
      const output = unzipSync(result);
      const items = strFromU8(output[list]).match(/<opf:item [^>]*media-type="image\/png"[^>]*>/g);
      expect(items).toHaveLength(1);
      expect(items![0]).toContain(`href="${href}"`);
      expect(items![0]).toContain('isEmbeded="0"');
      expect(Object.keys(output).filter(key => key.startsWith('BinData/'))).toEqual([]);
      bytes = result;
    }
  });

it.each([false, true])('keeps two distinct binary names with the same decoded spelling (listed escaped: %s)', escaped => {
  const files = unzipSync(source);
  const names = ['BinData/표 1.bin', 'BinData/표%201.bin'];
  const [listed, unlisted] = escaped ? names.reverse() : names;
  files[listed] = files[attachment];
  files[unlisted] = new Uint8Array([7, 4, 5]);
  delete files[attachment];
  files[list] = strToU8(strFromU8(files[list]).replace(attachment, listed));
  const original = zipSync(files);
  const result = unzipSync(prepareStudioExport(edit(original), studioSource(original)));
  expect(result[listed]).toEqual(files[listed]);
  expect(result[unlisted]).toEqual(files[unlisted]);
  expect(strFromU8(result[list])).toContain(`href="${listed}"`);
  expect(strFromU8(result[list])).not.toContain(`href="${unlisted}"`);
});

it('restores the only binary even when just its ZIP name is escaped', () => {
  const files = unzipSync(source);
  const href = 'BinData/표 1.bin', stored = encodeURI(href);
  files[stored] = files[attachment];
  delete files[attachment];
  files[list] = strToU8(strFromU8(files[list]).replace(attachment, href));
  const original = zipSync(files);
  const result = unzipSync(prepareStudioExport(edit(original), studioSource(original)));
  expect(result[stored]).toEqual(files[stored]);
  expect(strFromU8(result[list])).toContain(`href="${href}"`);
  files['BinData/표%201.bin'] = new Uint8Array([3]);
  const ambiguous = zipSync(files);
  expect(() => prepareStudioExport(edit(ambiguous), studioSource(ambiguous))).toThrow(/사용자 정의/);
});
