import type { HwpxDocument } from '../core/hwpx';

export function importHwpInWorker(bytes: Uint8Array, name: string): Promise<HwpxDocument> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../core/hwp-import.worker.ts', import.meta.url), { type: 'module' });
    const finish = () => { clearTimeout(timer); worker.terminate(); };
    const timer = setTimeout(() => { finish(); reject(new Error('HWP 변환 시간이 초과되었습니다. 원본은 변경하지 않았습니다.')); }, 15000);
    worker.onmessage = (event: MessageEvent<{ document?: HwpxDocument; error?: string }>) => {
      finish();
      if (event.data.document) resolve(event.data.document);
      else reject(new Error(event.data.error || 'HWP 문서를 가져오지 못했습니다.'));
    };
    worker.onerror = () => { finish(); reject(new Error('HWP 변환 엔진을 실행하지 못했습니다. 원본은 변경하지 않았습니다.')); };
    worker.postMessage({ bytes, name });
  });
}
