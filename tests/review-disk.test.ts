// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, promises as fs, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

const original = readFileSync('samples/01-korean.hwpx');
const edited = readFileSync('samples/03-table.hwpx');
const pdf = readFileSync('tests/fixtures/office/editable-korean.pdf');
let dir: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'jaegeul-disk-')));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function updateMetadata(file: string) {
  const before = statSync(file);
  const bytes = readFileSync(file);
  execFileSync('/usr/bin/xattr', ['-w', 'com.apple.lastuseddate#PS', 'test', file]);
  const after = statSync(file);
  expect(after.ctimeMs).not.toBe(before.ctimeMs);
  expect(after.mtimeMs).toBe(before.mtimeMs);
  expect(readFileSync(file).equals(bytes)).toBe(true);
}

async function openOriginal(file: string) {
  writeFileSync(file, original);
  const { electron, handlers, event } = desktopHarness();
  electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] });
  const opened = await handlers.get('hancraft:open')!(event);
  expect(opened.path).toBe(file);
  const save = (options: object) => handlers.get('hancraft:save')!(event, Array.from(edited), opened.name,
    { mode: 'save', path: opened.path, ...options });
  return { opened, save };
}

it.skipIf(process.platform !== 'darwin')('allows an xattr update during the original content check', async () => {
  const file = path.join(dir, 'original.hwpx');
  const update = vi.fn(() => updateMetadata(file));
  const open = fs.open.bind(fs);
  let saving = false;
  vi.spyOn(fs, 'open').mockImplementation(async (target, flags, mode) => {
    if (saving && target === file) update();
    return open(target, flags, mode);
  });
  const { opened, save } = await openOriginal(file);
  saving = true;
  await expect(save({ revision: opened.revision })).resolves.toMatchObject({ path: file });
  expect(update).toHaveBeenCalledOnce();
  expect(readFileSync(file).equals(edited)).toBe(true);
});

function pdfExport() {
  const file = path.join(dir, 'out.pdf');
  const before = Buffer.concat([pdf, Buffer.from('\n% original\n')]);
  writeFileSync(file, before);
  const { electron, handlers, event, win } = desktopHarness();
  electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: file });
  return { file, before, render: win.webContents.printToPDF, save: () => handlers.get('hancraft:pdf')!(event) };
}

it.skipIf(process.platform !== 'darwin')('allows an xattr update while rendering a PDF', async () => {
  const { file, render, save } = pdfExport();
  render.mockImplementationOnce(async () => {
    updateMetadata(file);
    return pdf;
  });
  await expect(save()).resolves.toBe(file);
  expect(readFileSync(file).equals(pdf)).toBe(true);
});

it('rejects an empty PDF and keeps the previous PDF intact', async () => {
  const { file, before, render, save } = pdfExport();
  render.mockResolvedValueOnce(Buffer.alloc(0));
  await expect.soft(save()).rejects.toThrow(/PDF/);
  expect(render).toHaveBeenCalledOnce();
  expect(readFileSync(file).equals(before)).toBe(true);
  expect(readdirSync(dir)).toEqual(['out.pdf']);
});

it.each([
  ['missing', {}],
  ['empty', { revision: '' }],
  ['non-string', { revision: 123 }],
  ['short', { revision: 'a'.repeat(63) }],
  ['non-hex', { revision: 'z'.repeat(64) }],
] as const)('rejects a %s revision before writing any staged data', async (_case, options) => {
  const file = path.join(dir, 'original.hwpx');
  const { save } = await openOriginal(file);
  const write = vi.spyOn(fs, 'writeFile');
  await expect(save(options)).rejects.toThrow();
  expect(write).not.toHaveBeenCalled();
  expect(readFileSync(file).equals(original)).toBe(true);
  expect(readdirSync(dir)).toEqual(['original.hwpx']);
});
