// @vitest-environment node
import { pasteTarget, shippedPaste } from './studio-paste-fixture';
import { beforeAll, expect, it, vi } from 'vitest';

async function pasteAcrossDecode(swap: boolean) {
  let decoding!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { decoding = resolve; });
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const warn = vi.fn();
  const paste = shippedPaste('image', {
    Image: class {
      naturalWidth = 1;
      naturalHeight = 1;
      decode() { decoding(); return delayed; }
    },
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    console: { warn },
  });
  const writes: string[] = [];
  const wasm = {
    documentGeneration: 1,
    getPageDef: () => ({ width: 50000, marginLeft: 0, marginRight: 0 }),
    insertPicture(_section: number, paragraph: number) {
      writes.push(`insertPicture@${this.documentGeneration}`);
      return { ok: true, paraIdx: paragraph, controlIdx: 0 };
    },
    setPictureProperties() {},
  };
  // Studio reuses one input handler and WASM wrapper across loadFile calls.
  // The two documents have identical cursor coordinates and a selection.
  const handler = {
    ...pasteTarget(),
    wasm,
    deleteSelection() { writes.push(`deleteSelection@${wasm.documentGeneration}`); return true; },
    executeOperation(command: { operation: (engine: typeof wasm) => void }) {
      command.operation(wasm);
    },
  };
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const task = paste.call(handler, new Blob([new Uint8Array(png)], { type: 'image/png' }), true);
  await started;
  expect(writes).toEqual([]);
  if (swap) wasm.documentGeneration++;
  release();
  await task;
  expect(warn).not.toHaveBeenCalled();
  return writes;
}

let swappedWrites: string[];
beforeAll(async () => {
  swappedWrites = await pasteAcrossDecode(true);
});

it('replaces the selection in the original document after image decode', async () => {
  expect(await pasteAcrossDecode(false)).toEqual(['deleteSelection@1', 'insertPicture@1']);
});

it('delayed image paste must not edit the replacement document', () => {
  expect(swappedWrites).toEqual([]);
});
