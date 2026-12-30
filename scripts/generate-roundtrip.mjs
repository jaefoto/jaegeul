// Reproducible synthetic edited files for verification in the installed original app.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundle = await build({ entryPoints: [path.join(root, 'src/core/hwpx.ts')], bundle: true, write: false, format: 'esm', platform: 'node' });
const { openHwpx, saveHwpx, createDocument } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const output = path.resolve(root, process.env.HANCRAFT_ROUNDTRIP_OUTPUT || 'artifacts/core-roundtrip');
await mkdir(output, { recursive: true });
const paragraph = value => ({ type: 'paragraph', content: value ? [{ type: 'text', text: value }] : undefined });
const plain = node => (node.type === 'text' ? node.text : '') + (node.content ?? []).map(plain).join('');
const names = (await readdir(path.join(root, 'samples'))).filter(name => name.endsWith('.hwpx')).sort();
const results = [];
for (const name of [...names, 'new.hwpx']) {
  const source = name === 'new.hwpx' ? createDocument() : openHwpx(new Uint8Array(await readFile(path.join(root, 'samples', name))), name);
  const content = structuredClone(source.content);
  content.content.unshift({ type: 'paragraph', attrs: { textAlign: 'center' }, content: [
    { type: 'text', text: 'HANCRAFT 편집 ', marks: [{ type: 'bold' }] },
    { type: 'text', text: '빨강 18pt\t탭', marks: [{ type: 'textStyle', attrs: { fontSize: '18pt', color: '#FF0000' } }] },
  ] });
  content.content.push({ type: 'table', content: Array.from({ length: 2 }, (_, row) => ({ type: 'tableRow', content: Array.from({ length: 3 }, (_, column) => ({ type: row === 0 ? 'tableHeader' : 'tableCell', attrs: { colspan: 1, rowspan: 1 }, content: [paragraph(`셀${row}${column}`)] })) })) });
  const bytes = saveHwpx(source, content);
  assert.equal(plain(openHwpx(bytes).content), plain(content));
  assert.deepEqual(saveHwpx(source, source.content), source.source);
  const destination = path.join(output, name.replace(/\.hwpx$/, '-edited.hwpx'));
  await writeFile(destination, bytes);
  results.push({ name: path.basename(destination), bytes: bytes.length });
}
await writeFile(path.join(output, 'generation.json'), JSON.stringify({ generated: new Date().toISOString(), source: 'scripts/generate-roundtrip.mjs', results }, null, 2));
console.log(`Generated and reopened ${results.length} edited synthetic HWPX files.`);
