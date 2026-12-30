// @vitest-environment node
import { setImmediate } from 'node:timers/promises';
import { pasteTarget, shippedPaste } from './studio-paste-fixture';
import { expect, it, vi } from 'vitest';

const html = '<p>원문<img src="file:///clipboard.png"></p>';
const merged = '<p>원문<img src="data:image/png;base64,AA=="></p>';
const rtf = String.raw`{\rtf1{\pict\pngblip 00}}`;

async function pasteAcrossMerge(swap: boolean, fail: boolean) {
  const writes: string[] = [];
  const wasm = {
    documentGeneration: 1,
    hasInternalClipboard: () => false,
    pasteHtml(_section: number, _paragraph: number, _offset: number, value: string) {
      writes.push(`pasteHtml@${this.documentGeneration}:${value}`);
      return '{"ok":true}';
    },
  };
  const handler = {
    ...pasteTarget(),
    wasm,
    deleteSelection() { writes.push(`deleteSelection@${wasm.documentGeneration}`); return true; },
    executeOperation(command: { operation: (engine: typeof wasm) => void }) {
      command.operation(wasm);
    },
  };
  let finish!: () => void;
  const inlineImages = vi.fn(() => new Promise<string>((resolve, reject) => {
    finish = () => fail ? reject(new Error('image unavailable')) : resolve(merged);
  }));
  const warn = vi.fn();
  const paste = shippedPaste('rtf', { console: { debug() {}, warn } }, inlineImages);
  const formats: Record<string, string> = { 'text/html': html, 'text/rtf': rtf, 'text/plain': '원문' };
  paste.call(handler, {
    preventDefault() {},
    clipboardData: { getData: (format: string) => formats[format] ?? '' },
  });
  expect(inlineImages).toHaveBeenCalledWith(html, rtf);
  expect(writes).toEqual([]);
  if (swap) wasm.documentGeneration++;
  finish();
  // onPaste returns immediately. Let its detached async continuation finish.
  await setImmediate();
  expect(warn).toHaveBeenCalledTimes(fail ? 1 : 0);
  return writes;
}

for (const fail of [false, true]) {
  const outcome = fail ? 'falls back to the original HTML' : 'completes';
  it(`pastes into the original document when RTF image conversion ${outcome}`, async () => {
    expect(await pasteAcrossMerge(false, fail)).toEqual(['deleteSelection@1', `pasteHtml@1:${fail ? html : merged}`]);
  });

  it(`leaves a replacement document untouched when RTF image conversion ${outcome}`, async () => {
    expect(await pasteAcrossMerge(true, fail)).toEqual([]);
  });
}
