import type { OfficeImportResult } from '../core/office-import';

// One immutable module per editor page. Each worker instantiates its own engine.
let equationModule: WebAssembly.Module | undefined;

export function importOfficeInWorker(bytes: Uint8Array, name: string, signal?: AbortSignal): Promise<OfficeImportResult> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(new URL('../core/office-import.worker.ts', import.meta.url), { type: 'module' });
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
    };
    const abort = () => { finish(); reject(signal!.reason); };
    const timer = setTimeout(() => { finish(); reject(new Error('문서 가져오기 시간이 초과되었습니다. 원본은 변경하지 않았습니다.')); }, 30_000);
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = (event: MessageEvent<{ kind?: string; module?: WebAssembly.Module; result?: OfficeImportResult; error?: string }>) => {
      // PDF.js also emits its own protocol messages from the same worker.
      if (event.data?.kind === 'equation-module' && event.data.module instanceof WebAssembly.Module) {
        equationModule = event.data.module;
        return;
      }
      if (event.data?.kind !== 'office-import') return;
      finish();
      if (event.data.result) resolve(event.data.result);
      else reject(new Error(event.data.error || '문서를 가져오지 못했습니다.'));
    };
    worker.onerror = worker.onmessageerror = () => { finish(); reject(new Error('문서 가져오기 엔진을 실행하지 못했습니다. 원본은 변경하지 않았습니다.')); };
    // The document engine sizes converted equations; it ships with the app beside the page.
    try {
      const engine = new URL('rhwp-studio/', window.location.href).href;
      worker.postMessage({ bytes, name, engine, module: /\.docx$/i.test(name) ? equationModule : undefined });
    } catch (error) { finish(); reject(error); }
  });
}
