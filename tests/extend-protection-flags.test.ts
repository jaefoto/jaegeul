// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { expect, it } from 'vitest';
import { sourceFlags } from '../src/core/document-protection';

const passwordMarked = (bytes: Uint8Array) => sourceFlags(bytes).passwordMarked;

it('distinguishes the HWP 3 document information flag from adjacent fields', () => {
  const header = new Uint8Array(160);
  header.set(new TextEncoder().encode('HWP Document File V3.00'));
  header[125] = 1;
  header[128] = 1;
  expect(passwordMarked(header)).toBe(false);
  header[126] = 2;
  expect(passwordMarked(header)).toBe(true);
});

it('recognizes a protected HWP without requesting a password', () => {
  expect(passwordMarked(readFileSync('tests/fixtures/hwp/12-encrypted.hwp'))).toBe(true);
});

it('does not mark ordinary input as password-protected', () => {
  const { JAEGEUL_CORPUS_LIST: list, JAEGEUL_SAMPLES: samples } = process.env;
  if (!list) {
    expect(passwordMarked(readFileSync('samples/01-korean.hwpx'))).toBe(false);
    return;
  }
  const root = resolve(samples!);
  const flagged: string[] = [], tracked: string[] = [];
  for (const line of readFileSync(list, 'utf8').trim().split(/\r?\n/)) {
    const { path, src, id } = JSON.parse(line);
    const file = resolve(root, path);
    expect(file.startsWith(root + sep)).toBe(true);
    const bytes = readFileSync(file);
    expect(createHash('sha256').update(bytes).digest('hex'), id).toBe(src);
    const flags = sourceFlags(new Uint8Array(bytes));
    if (flags.passwordMarked) flagged.push(id);
    if (flags.tracked) tracked.push(id);
  }
  expect(flagged).toEqual([]);
  if (process.env.JAEGEUL_TRACKING_REFERENCE) {
    const reference = JSON.parse(readFileSync(process.env.JAEGEUL_TRACKING_REFERENCE, 'utf8'));
    expect(tracked.sort()).toEqual(Object.keys(reference.documents).sort());
  }
});
