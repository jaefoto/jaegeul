import type { OfficeImportResult } from '../core/office-import';

export function importOfficeInWorker(bytes: Uint8Array, name: string): Promise<OfficeImportResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../core/office-import.worker.ts', import.meta.url), { type: 'module' });
    const finish = () => { clearTimeout(timer); worker.terminate(); };
    const timer = setTimeout(() => { finish(); reject(new Error('문서 가져오기 시간이 초과되었습니다. 원본은 변경하지 않았습니다.')); }, 30_000);
    worker.onmessage = (event: MessageEvent<{ kind?: string; result?: OfficeImportResult; error?: string }>) => {
      // PDF.js also emits its own protocol messages from the same worker.
      if (event.data?.kind !== 'office-import') return;
      finish();
      if (event.data.result) resolve(event.data.result);
      else reject(new Error(event.data.error || '문서를 가져오지 못했습니다.'));
    };
    worker.onerror = () => { finish(); reject(new Error('문서 가져오기 엔진을 실행하지 못했습니다. 원본은 변경하지 않았습니다.')); };
    worker.postMessage({ bytes, name });
  });
}
