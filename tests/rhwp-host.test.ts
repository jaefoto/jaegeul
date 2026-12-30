// @vitest-environment node
import {createRequire} from 'node:module';
import {mkdtemp,writeFile,mkdir,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {it,expect} from 'vitest';
const require=createRequire(import.meta.url);
const host=()=>require('../electron/rhwp-host.cjs');
it('serves only local app/studio files, rejects traversal and keeps binary WASM bytes',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'rhwp-host-'));
 try{
  await mkdir(path.join(root,'rhwp-studio'));await writeFile(path.join(root,'index.html'),'shell');
  await writeFile(path.join(root,'rhwp-studio','module.wasm'),Buffer.from([0,97,115,109]));
  const handle=host().createPrivateHttpsHandler(root,()=>{throw Error('unexpected network')});
  expect(await (await handle({url:'https://jaegeul.local/index.html',method:'GET'})).text()).toBe('shell');
  const wasm=await handle({url:'https://studio.jaegeul.local/module.wasm',method:'GET'});
  expect(wasm.headers.get('content-type')).toBe('application/wasm');expect([...new Uint8Array(await wasm.arrayBuffer())]).toEqual([0,97,115,109]);
  for(const url of ['https://jaegeul.local/%2e%2e%2fpackage.json','https://studio.jaegeul.local/%2e%2e%2findex.html','https://jaegeul.local/%zz','https://evil.test/','https://cdn.jsdelivr.net/npm/evil/index.js'])expect((await handle({url,method:'GET'})).status).toBeGreaterThanOrEqual(400);
  expect((await handle({url:'https://jaegeul.local/index.html',method:'POST'})).status).toBe(405);
 }finally{await rm(root,{recursive:true,force:true});}
});
it('serves a packaged NAME.ttf.zst as the original font bytes and still 404s for absent files',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'rhwp-host-zst-'));
 try{
  const font=Buffer.concat([Buffer.from([0,1,0,0]),Buffer.alloc(4096,7)]);
  await mkdir(path.join(root,'fonts'));await writeFile(path.join(root,'fonts','Face.ttf.zst'),require('node:zlib').zstdCompressSync(font));
  await writeFile(path.join(root,'fonts','plain.json.zst'),require('node:zlib').zstdCompressSync(Buffer.from('{}')));
  const handle=host().createPrivateHttpsHandler(root,()=>{throw Error('unexpected network')});
  const response=await handle({url:'https://jaegeul.local/fonts/Face.ttf',method:'GET'});
  expect(response.status).toBe(200);expect(response.headers.get('content-type')).toBe('font/ttf');
  expect(Buffer.from(await response.arrayBuffer()).equals(font)).toBe(true);
  // Only font files fall back to a compressed copy; other names and missing fonts stay 404.
  for(const url of ['https://jaegeul.local/fonts/plain.json','https://jaegeul.local/fonts/Missing.ttf'])expect((await handle({url,method:'GET'})).status).toBe(404);
 }finally{await rm(root,{recursive:true,force:true});}
});
it('allows pinned free font bytes only, rejects queries, scripts, redirects and non-font bodies',async()=>{
 const url=require('../electron/webfonts.json')[0];let calls=0;
 const fetch=async (_request:any,options:any)=>{calls++;expect(options.bypassCustomProtocolHandlers).toBe(true);expect(options.redirect).toBe('error');return new Response(Buffer.from('wOFFvalid'));};
 const handler=host().createPrivateHttpsHandler('/unused',fetch);
 expect((await handler({url,method:'GET'})).status).toBe(200);
 expect((await handler({url:url+'?document=secret',method:'GET'})).status).toBe(403);expect(calls).toBe(1);
 const bad=host().createPrivateHttpsHandler('/unused',async()=>new Response('<script>'));
 expect((await bad({url,method:'GET'})).status).toBe(502);
});
it('allows clipboard only in the licensed studio and exact local print popup without weakening IPC trust',()=>{
 const {allowsStudioPermission,isPrintSurfaceUrl}=host();
 for(const permission of ['clipboard-read','clipboard-sanitized-write','deprecated-sync-clipboard-read']){
  expect(allowsStudioPermission(permission,'https://studio.jaegeul.local/',true)).toBe(true);
  expect(allowsStudioPermission(permission,'https://studio.jaegeul.local/',false)).toBe(false);
  expect(allowsStudioPermission(permission,'https://evil.test/',true)).toBe(false);
  expect(allowsStudioPermission(permission,'https://jaegeul.local/',true)).toBe(false);
 }
 expect(allowsStudioPermission('camera','https://studio.jaegeul.local/',true)).toBe(false);
 expect(isPrintSurfaceUrl('https://studio.jaegeul.local/print.html')).toBe(true);
 for(const url of ['https://studio.jaegeul.local/','https://studio.jaegeul.local/print.html?x=1','https://evil.test/print.html'])expect(isPrintSurfaceUrl(url)).toBe(false);
});
it('cancels a font stream as soon as it exceeds 10MB even without a Content-Length header',async()=>{
 let canceled=false,chunks=0;
 const body=new ReadableStream({pull(controller){chunks++;controller.enqueue(new Uint8Array(1024*1024));if(chunks===30)controller.close();},cancel(){canceled=true;}});
 const url=require('../electron/webfonts.json')[0];
 const handle=host().createPrivateHttpsHandler('/unused',async()=>new Response(body));
 expect((await handle({url,method:'GET'})).status).toBe(502);
 expect(canceled).toBe(true);expect(chunks).toBeLessThan(30);
});
it('serves the installed 한글 fonts read-only to the studio origin only, by catalog id and revision',async()=>{
 const handle=host().createPrivateHttpsHandler('/unused',()=>{throw Error('unexpected network')});
 const catalogResponse=await handle({url:'https://studio.jaegeul.local/__host-fonts/catalog.json',method:'GET'});
 expect(catalogResponse.status).toBe(200);
 const catalog=await catalogResponse.json();
 expect(JSON.stringify(catalog)).not.toContain('/Applications/');
 expect((await handle({url:'https://jaegeul.local/__host-fonts/catalog.json',method:'GET'})).status).toBeGreaterThanOrEqual(400);
 expect((await handle({url:'https://studio.jaegeul.local/__host-fonts/face/../../etc',method:'GET'})).status).toBeGreaterThanOrEqual(400);
 expect((await handle({url:'https://studio.jaegeul.local/__host-fonts/face/000000000000000000000000?revision=x',method:'GET'})).status).toBe(404);
 if(!catalog.faces.length)return; // no 한글 on this machine
 const [face]=catalog.faces;
 expect((await handle({url:`https://studio.jaegeul.local/__host-fonts/face/${face.id}?revision=stale`,method:'GET'})).status).toBe(404);
 const bytes=await handle({url:`https://studio.jaegeul.local/__host-fonts/face/${face.id}?revision=${catalog.revision}`,method:'GET'});
 expect(bytes.status).toBe(200);expect(Number(bytes.headers.get('x-face-index'))).toBeGreaterThanOrEqual(0);
 expect(catalog.substitution===null||typeof catalog.substitution.map==='object').toBe(true);
},60000);
