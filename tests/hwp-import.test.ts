// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { importHwp } from '../src/core/hwp-import';
import { openHwpx, saveHwpx } from '../src/core/hwpx';
import * as CFB from 'cfb';
import { inflateSync, deflateSync, unzipSync, strFromU8 } from 'fflate';

it.each([[0xffffffff, 'none'], [0xffffff, '#FFFFFF'], [0, '#000000']])('HWP shade %s distinguishes no-fill from explicit white and black', async (shade, expected) => {
  const container = CFB.read(readFileSync('tests/fixtures/hwp/10-import.hwp'), { type: 'buffer' });
  const compressed = !!(CFB.find(container, '/FileHeader')!.content[36] & 1);
  const original = new Uint8Array(CFB.find(container, '/DocInfo')!.content);
  const stream = compressed ? inflateSync(original) : original;
  const data = new Uint8Array(stream.length + 72); data.set(stream);
  const view = new DataView(data.buffer, stream.length, 72);
  view.setUint32(0, (68 << 20) | 21, true);
  for (let i = 0; i < 7; i++) { view.setUint8(4 + 14 + i, 100); view.setUint8(4 + 28 + i, 100); }
  view.setInt32(4 + 42, 1000, true);
  view.setUint32(4 + 52, 0xffffff, true); view.setUint32(4 + 60, shade, true);
  CFB.utils.cfb_add(container, '/DocInfo', compressed ? deflateSync(data) : data);
  const bytes = new Uint8Array(CFB.write(container, { type: 'buffer' })), before = bytes.slice();
  const doc = await importHwp(bytes, '흰 숫자.hwp');
  const header = strFromU8(unzipSync(doc.source)['Contents/header.xml']);
  expect(header).toContain(`textColor="#FFFFFF" shadeColor="${expected}"`);
  expect(bytes).toEqual(before);
});

it('imports real HWP 5 records and saves Korean edits as HWPX without changing the HWP bytes', async () => {
  const bytes = new Uint8Array(readFileSync('tests/fixtures/hwp/10-import.hwp'));
  const before = bytes.slice();
  const doc = await importHwp(bytes, '원본.hwp');
  expect(doc.name).toBe('원본 (HWP 변환).hwpx');
  expect(JSON.stringify(doc.content)).toContain('원본 한글 본문');
  expect(doc.warnings.join(' ')).toContain('원본 HWP');
  const changed = structuredClone(doc.content);
  changed.content![0].content = [{ type: 'text', text: '다시 편집한 한글' }];
  const saved = saveHwpx(doc, changed);
  expect(JSON.stringify(openHwpx(saved).content)).toContain('다시 편집한 한글');
  expect(bytes).toEqual(before);
});

it('rejects corrupt HWP sections rather than returning a blank replacement document', async () => {
  const bytes = new Uint8Array(readFileSync('tests/fixtures/hwp/11-corrupt-section.hwp'));
  await expect(importHwp(bytes, '손상.hwp')).rejects.toThrow('본문');
});

it('rejects encrypted and distribution documents explicitly', async () => {
  const bytes = new Uint8Array(readFileSync('tests/fixtures/hwp/12-encrypted.hwp'));
  await expect(importHwp(bytes, '암호.hwp')).rejects.toThrow(/암호|보호/);
});

it('rejects gapped HWP body streams instead of silently dropping a section', async () => {
  const CFB = await import('cfb');
  const bytes = readFileSync('tests/fixtures/hwp/10-import.hwp');
  const container = CFB.read(bytes, { type: 'buffer' });
  CFB.utils.cfb_add(container, 'BodyText/Section2', CFB.find(container, '/BodyText/Section0')!.content);
  const gapped = new Uint8Array(CFB.write(container, { type: 'buffer' }));
  await expect(importHwp(gapped, '구역 누락.hwp')).rejects.toThrow('구역');
});

it('bounds decompression before passing HWP streams to the conversion engine', async () => {
  const CFB = await import('cfb');
  const { deflateRawSync } = await import('node:zlib');
  const container = CFB.read(readFileSync('tests/fixtures/hwp/10-import.hwp'), { type: 'buffer' });
  CFB.find(container, '/FileHeader')!.content[36] = 1;
  CFB.utils.cfb_add(container, '/DocInfo', deflateRawSync(Buffer.alloc(4)));
  CFB.utils.cfb_add(container, '/BodyText/Section0', deflateRawSync(Buffer.alloc(64 * 1024 * 1024 + 1)));
  const bomb = new Uint8Array(CFB.write(container, { type: 'buffer' }));
  expect(bomb.length).toBeLessThan(100000);
  await expect(importHwp(bomb, '압축.hwp')).rejects.toThrow(/압축.*한도/);
});
