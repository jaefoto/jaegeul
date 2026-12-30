// @vitest-environment node
import { accessSync, chmodSync, constants, mkdtempSync, promises as fs, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import { desktopHarness } from './fixtures/desktopHarness';

function hwpx(label: string) {
  const files = unzipSync(readFileSync('samples/01-korean.hwpx'));
  const body = 'Contents/section0.xml';
  files[body] = strToU8(strFromU8(files[body]).replace('<hp:t>', '<hp:t>' + label));
  return Buffer.from(zipSync(files, { level: 0 }));
}

const pdf = readFileSync('tests/fixtures/office/editable-korean.pdf');
const stampedPdf = (label: string) => Buffer.concat([pdf, Buffer.from('\n% ' + label + '\n')]);

// With no read permission there is no hash. An equal-size replacement
// carrying exactly the old timestamp is still a different file.
describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each(['saveAs', 'pdf'])(
  '%s to an existing destination', mode => {
    it.each(['unchanged', 'write-only replacement', 'readable identical replacement',
      'write-only edit', 'write-only late edit'])(
      'guards a sync replacement without blocking a confirmed write (%s)', async scenario => {
        const dir = mkdtempSync(path.join(tmpdir(), 'jaegeul-writeonly-'));
        try {
          const name = mode === 'pdf' ? '출력.pdf' : '사본.hwpx';
          const target = path.join(dir, name);
          const make = mode === 'pdf' ? stampedPdf : hwpx;
          const initial = make('기존'), external = make('외부'), output = make('저장');
          expect(external.length).toBe(initial.length);
          expect(external.equals(initial)).toBe(false);
          const conflict = scenario.startsWith('write-only');
          const timestamp = new Date('2026-01-01T00:00:00Z');
          function prepare(file: string, bytes: Buffer) {
            writeFileSync(file, bytes);
            utimesSync(file, timestamp, timestamp);
            if (scenario !== 'readable identical replacement') chmodSync(file, 0o200);
          }
          prepare(target, initial);
          accessSync(target, constants.W_OK);
          if (scenario !== 'readable identical replacement') {
            await expect(fs.readFile(target)).rejects.toMatchObject({ code: 'EACCES' });
          }
          const selected = statSync(target, { bigint: true });
          const sync = vi.fn(() => {
            if (scenario === 'unchanged') return;
            if (scenario.endsWith('edit')) {
              writeFileSync(target, external);
              utimesSync(target, timestamp, timestamp);
              const current = statSync(target, { bigint: true });
              expect([current.ino, current.size, current.mtimeNs]).toEqual([selected.ino, selected.size, selected.mtimeNs]);
              expect(current.ctimeNs).not.toBe(selected.ctimeNs);
              return;
            }
            const incoming = path.join(dir, '동기화 중');
            prepare(incoming, conflict ? external : initial);
            renameSync(incoming, target);
            const current = statSync(target, { bigint: true });
            expect(current.ino).not.toBe(selected.ino);
            expect([current.size, current.mtimeNs]).toEqual([selected.size, selected.mtimeNs]);
          });
          // The second entryKey lookup happens after atomicWrite captured the final target stat.
          let lookups = 0;
          if (scenario === 'write-only late edit') {
            const stat = fs.stat.bind(fs);
            vi.spyOn(fs, 'stat').mockImplementation(async (file, options) => {
              const result = await stat(file, options);
              if (file === dir && ++lookups === 2) sync();
              return result;
            });
          }
          const duringStaging = () => { if (scenario !== 'write-only late edit') sync(); };
          const { handlers, event, electron, win } = desktopHarness();
          electron.dialog.showSaveDialog.mockResolvedValueOnce({ filePath: target });
          if (mode === 'pdf') {
            win.webContents.printToPDF.mockImplementationOnce(async () => { duringStaging(); return output; });
          } else {
            const write = fs.writeFile.bind(fs);
            vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (file, bytes, options) => {
              await write(file, bytes, options);
              duringStaging();
            });
          }
          const saving = mode === 'pdf' ? handlers.get('hancraft:pdf')!(event)
            : handlers.get('hancraft:save')!(event, Array.from(output), name, { mode });
          if (conflict) await expect.soft(saving).rejects.toThrow(/변경|다른 이름|바뀌/);
          else await expect(saving).resolves.toEqual(mode === 'pdf' ? target : expect.objectContaining({ path: target }));
          expect(sync).toHaveBeenCalledOnce();
          chmodSync(target, 0o600);
          expect(readFileSync(target).equals(conflict ? external : output)).toBe(true);
          expect(readdirSync(dir)).toEqual([name]);
        } finally {
          vi.restoreAllMocks();
          rmSync(dir, { recursive: true, force: true });
        }
      },
    );
  },
);
