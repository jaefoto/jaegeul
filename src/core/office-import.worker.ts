import { importOffice } from './office-import';
import type { HwpDocument } from '../../public/rhwp-studio/rhwp.js';

async function compileEngine(url: URL) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(response.statusText);
  return response.headers.get('content-type') === 'application/wasm' && WebAssembly.compileStreaming
    ? WebAssembly.compileStreaming(response)
    : WebAssembly.compile(await response.arrayBuffer());
}

// The engine that shows the converted document also sizes and checks its equations.
// It is loaded only for a DOCX with equations, from the app's own copy.
async function engineDocument(base: string | undefined, cached?: WebAssembly.Module): Promise<HwpDocument | undefined> {
  if (!base) return undefined;
  const folder = new URL(base);
  if (folder.origin !== self.location.origin) return undefined;
  const [engine, module] = await Promise.all([
    import(/* @vite-ignore */ new URL('rhwp.js', folder).href),
    cached ?? compileEngine(new URL('rhwp_bg.wasm', folder)),
  ]);
  await engine.default({ module_or_path: module });
  if (!cached) {
    // Only compiled code can outlive this worker. Never send a document or its memory.
    try { self.postMessage({ kind: 'equation-module', module }); }
    catch { /* A browser without module cloning can still render this document. */ }
  }
  return engine.HwpDocument.createEmpty();
}

async function convert({ bytes, name, engine, module }: { bytes: Uint8Array; name: string; engine?: string; module?: WebAssembly.Module }) {
  let document: HwpDocument | undefined;
  try {
    return await importOffice(bytes, name, { equations: async () => {
      const renderer = document ??= await engineDocument(engine, module);
      if (renderer) return (script, baseUnit) => renderer.renderEquationPreview(script, baseUnit, 0);
    } });
  } finally {
    document?.free();
  }
}

self.onmessage = async (event: MessageEvent<Parameters<typeof convert>[0]>) => {
  try { self.postMessage({ kind: 'office-import', result: await convert(event.data) }); }
  catch (error) { self.postMessage({ kind: 'office-import', error: error instanceof Error ? error.message : '문서를 가져오지 못했습니다. 원본은 변경하지 않았습니다.' }); }
};
