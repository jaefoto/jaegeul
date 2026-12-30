// @vitest-environment node
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, sep } from 'node:path';
import { expect, it } from 'vitest';

const { HwpDocument, initSync } = createRequire(import.meta.url)(
  '../public/rhwp-studio/rhwp.js',
) as typeof import('../public/rhwp-studio/rhwp.js');
const hash = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

function inspect(input: Uint8Array, save: boolean) {
  // These two inspection APIs ship in the bundle but are missing from the declarations.
  const doc = new HwpDocument(input) as InstanceType<typeof HwpDocument> & {
    getScanItems(): string;
    getObjects(): string;
  };
  try {
    const text = (JSON.parse(doc.getScanItems()) as { text: string }[]).map(r => r.text).join('');
    const objects: Record<string, number> = {};
    for (const { kind } of JSON.parse(doc.getObjects())) objects[kind] = (objects[kind] ?? 0) + 1;
    const stats = { format: doc.getSourceFormat(), pages: doc.pageCount(), chars: text.length, text: hash(text),
      objects: Object.fromEntries(Object.entries(objects).sort()) };
    return { stats, text, bytes: save ? doc.exportHwpx() : undefined };
  } finally { doc.free(); }
}

interface Row { id: string; path: string; src?: string }
it('checks an unedited HWPX export and reopen with the bundled engine', () => {
  initSync({ module: readFileSync('public/rhwp-studio/rhwp_bg.wasm') });
  const { JAEGEUL_CORPUS_LIST: list, JAEGEUL_SAMPLES: samples, JAEGEUL_RESULTS: output } = process.env;
  const root = resolve(list ? samples! : 'samples');
  const rows: Row[] = list ? readFileSync(list, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line))
    : [{ id: '03', path: '03-table.hwpx' }];
  if (list) writeFileSync(output!, '', { flag: 'wx', mode: 0o600 });
  const differences: string[] = [];
  for (const { id, path, src } of rows) {
    const file = resolve(root, path);
    expect(file.startsWith(root + sep)).toBe(true);
    const input = readFileSync(file);
    if (list) expect(hash(input), id).toBe(src);
    const { stats: before, text: a, bytes } = inspect(input, true);
    const { stats: after, text: b } = inspect(bytes!, false);
    const removeAnchors = (s: string) => s.replaceAll('\uFFFC', '');
    const text = a === b ? 'same' : removeAnchors(a) === removeAnchors(b) ? 'anchors'
      : a.replace(/[\s\uFFFC]/gu, '') === b.replace(/[\s\uFFFC]/gu, '') ? 'spacing' : 'changed';
    const objects = JSON.stringify(before.objects) === JSON.stringify(after.objects);
    if (list) appendFileSync(output!, JSON.stringify({ id, before, after, text, objects, saved: hash(bytes!) }) + '\n');
    if (before.pages !== after.pages || after.format !== 'hwpx' || text !== 'same' || !objects) differences.push(id);
  }
  expect(differences).toEqual([]);
});
