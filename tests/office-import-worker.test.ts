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

it('변환을 취소하면 타이머와 워커를 한 번만 정리합니다', async () => {
  vi.useFakeTimers(); vi.stubGlobal('Worker', FakeWorker);
  const controller = new AbortController();
  const pending = importOfficeInWorker(new Uint8Array([1]), '수식.docx', controller.signal);
  const worker = FakeWorker.current;
  controller.abort();
  expect(worker.terminate).toHaveBeenCalledOnce();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it('전송이 실패해도 변환 워커를 남기지 않습니다', async () => {
  vi.useFakeTimers();
  class Broken extends FakeWorker {
    postMessage = vi.fn(() => { throw new Error('전송 실패'); });
  }
  vi.stubGlobal('Worker', Broken);
  const controller = new AbortController();
  await expect(importOfficeInWorker(new Uint8Array([1]), '실패.docx', controller.signal)).rejects.toThrow('전송 실패');
  expect(FakeWorker.current.terminate).toHaveBeenCalledOnce();
  controller.abort();
  expect(vi.getTimerCount()).toBe(0);
  expect(FakeWorker.current.terminate).toHaveBeenCalledOnce();
});

it('다음 문서에는 컴파일한 코드만 전달하고 매번 독립된 워커를 만듭니다', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  const module = new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
  const first = importOfficeInWorker(new Uint8Array([1]), '첫째.docx');
  const worker = FakeWorker.current;
  const result = { bytes: new Uint8Array([2]), name: '첫째.hwpx', warnings: [] };
  worker.onmessage!({ data: { kind: 'equation-module', module } });
  expect(worker.terminate).not.toHaveBeenCalled();
  worker.onmessage!({ data: { kind: 'office-import', result } });
  await first;
  const bytes = new Uint8Array([3]);
  const second = importOfficeInWorker(bytes, '둘째.docx');
  expect(FakeWorker.current).not.toBe(worker);
  const payload = FakeWorker.current.postMessage.mock.calls[0][0];
  FakeWorker.current.onmessage!({ data: { kind: 'office-import', result } });
  await second;
  expect(payload).toEqual({ bytes, name: '둘째.docx', engine: expect.any(String), module });
  expect(payload.module).toBe(module);
});
