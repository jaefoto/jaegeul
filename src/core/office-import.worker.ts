import { importOffice } from './office-import';

self.onmessage = async (event: MessageEvent<{ bytes: Uint8Array; name: string }>) => {
  try { self.postMessage({ kind: 'office-import', result: await importOffice(event.data.bytes, event.data.name) }); }
  catch (error) { self.postMessage({ kind: 'office-import', error: error instanceof Error ? error.message : '문서를 가져오지 못했습니다. 원본은 변경하지 않았습니다.' }); }
};
