import { afterEach, expect, it, vi } from 'vitest';
import { importOfficeInWorker } from '../src/editor/import-office';

class FakeWorker {
  static current: FakeWorker;
  onmessage?: (event: { data: unknown }) => void;
  onerror?: () => void;
  terminate = vi.fn();
  postMessage = vi.fn();
  constructor() { FakeWorker.current = this; }
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it('ignores PDF.js internal ready messages and waits for the office conversion result', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  const promise = importOfficeInWorker(new Uint8Array([1]), '한글.pdf');
  const result = { bytes: new Uint8Array([2]), name: '한글 (PDF 가져오기).hwpx', warnings: [] };
  FakeWorker.current.onmessage!({ data: { sourceName: 'worker', targetName: 'main', action: 'ready', data: new Uint8Array() } });
  expect(FakeWorker.current.terminate).not.toHaveBeenCalled();
  FakeWorker.current.onmessage!({ data: { kind: 'office-import', result } });
  await expect(promise).resolves.toEqual(result);
  expect(FakeWorker.current.terminate).toHaveBeenCalledOnce();
});

it('terminates a stalled conversion at the time limit and reports that originals are preserved', async () => {
  vi.useFakeTimers(); vi.stubGlobal('Worker', FakeWorker);
  const promise = importOfficeInWorker(new Uint8Array([1]), '중단.docx');
  const rejection = expect(promise).rejects.toThrow(/시간.*초과.*원본/);
  await vi.advanceTimersByTimeAsync(30_000);
  await rejection;
  expect(FakeWorker.current.terminate).toHaveBeenCalledOnce();
});
