import { importHwp } from './hwp-import';

self.onmessage = async (event: MessageEvent<{ bytes: Uint8Array; name: string }>) => {
  try { self.postMessage({ document: await importHwp(event.data.bytes, event.data.name) }); }
  catch (error) { self.postMessage({ error: error instanceof Error ? error.message : 'HWP 문서를 가져오지 못했습니다.' }); }
};
