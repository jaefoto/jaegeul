import {_electron,expect} from '@playwright/test';
import {readFile,writeFile,mkdir,mkdtemp,cp,rm} from 'node:fs/promises';
import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {unzipSync,strFromU8} from 'fflate';
const root=process.cwd(),out=path.resolve(process.env.HANCRAFT_TEST_OUTPUT||'artifacts/rhwp-070/source-runtime');await mkdir(out,{recursive:true});
const sandbox=await mkdtemp('/private/tmp/jaegeul-rhwp-verify-');
const hwpx=path.join(out,'편집 검증.hwpx'),hwp=path.join(root,'tests/fixtures/hwp/10-import.hwp');
await cp('samples/01-korean.hwpx',hwpx);
const saved=path.join(out,'한글 별도 저장.hwpx'),sha=b=>createHash('sha256').update(b).digest('hex');
await rm(saved,{force:true});
const sourceHash=sha(await readFile(hwp));
// 포장한 앱으로만 확인한다.
const executablePath=process.env.HANCRAFT_TEST_EXECUTABLE;assert.ok(executablePath,'HANCRAFT_TEST_EXECUTABLE에 포장한 앱의 실행 파일을 지정하세요.');
let app,applicationProcess,passed=false;const checks=[];const record=name=>{checks.push({name,passed:true});console.log('PASS',name);};
const env={...process.env,HANCRAFT_DEV_URL:''};delete env.ELECTRON_RUN_AS_NODE;
const text=file=>Object.entries(unzipSync(file)).filter(([n])=>/^Contents\/section\d+\.xml$/.test(n)).map(([,b])=>strFromU8(b)).join('');
async function menu(id){await app.evaluate(({Menu},id)=>Menu.getApplicationMenu().getMenuItemById(id).click(),id)}
async function send(file){await app.evaluate(({app},file)=>{app.emit('open-file',{preventDefault(){}},file)},file);}
async function saveCurrent(page){
 const previous=await page.evaluate(()=>window.__verificationRpc.filter(r=>r.method==='notifySaved').length);
 await menu('file.save');
 await expect.poll(()=>page.evaluate(()=>window.__verificationRpc.filter(r=>r.method==='notifySaved').length),{timeout:60000}).toBeGreaterThan(previous);
 await expect(page.getByTestId('save-status')).toContainText('변경사항 없음');
}
async function waitPaint(frame){
 await expect.poll(()=>frame.evaluate(()=>{
  const c=document.querySelector('.document-page-canvas');if(!c)return 0;
  const pixels=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let ink=0;
  for(let i=0;i<pixels.length;i+=64)if(pixels[i+3]>0&&pixels[i]<230&&pixels[i+1]<230&&pixels[i+2]<230)ink++;
  return ink;
 }),{timeout:120000}).toBeGreaterThan(20);
}
try{
 app=await _electron.launch({cwd:root,executablePath,args:['--user-data-dir='+sandbox],env,timeout:120000});
 applicationProcess=app.process();
 await app.evaluate(({BrowserWindow})=>{for(const w of BrowserWindow.getAllWindows()){w.setFocusable(false);w.setOpacity(0); w.setIgnoreMouseEvents(true);w.webContents.setBackgroundThrottling(false);}});
 const page=await app.firstWindow();
 await page.context().addInitScript(()=>{window.print=()=>{
  window.__verificationPrintCalls=(window.__verificationPrintCalls||0)+1;
  if(window.frameElement?.id==='rhwp-print-surface')window.parent.__verificationPdfPrint={url:location.href,svg:document.querySelectorAll('svg').length};
 };});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 assert.equal(page.url(),'https://jaegeul.local/index.html');
 await page.evaluate(async()=>{
  const {EditorTransport}=await import(new URL('rhwp-sdk/transport.js',location.href).href);
  const request=EditorTransport.prototype.request;
  window.__verificationRpc=[];
  EditorTransport.prototype.request=function(method,params){
   window.__verificationTransport=this;
   const tracked=['notifySaved','getDocumentState','exportHwpx','automation.context'].includes(method),started=performance.now();
   const pending=method==='notifySaved'&&window.__verificationDelayNotify
    ? new Promise(resolve=>{window.__verificationDelayNotify=false;window.__verificationReleaseNotify=resolve;}).then(()=>request.call(this,method,params))
    : request.call(this,method,params);
   return pending.then(async result=>{
    if(tracked)window.__verificationRpc.push({method,started,ended:performance.now(),result:method==='exportHwpx'?'bytes':method==='automation.context'?{isDirty:result.isDirty}:result});
    if(method==='exportHwpx'&&window.__verificationDelayExportCount>0&&--window.__verificationDelayExportCount===0)await new Promise(resolve=>{window.__verificationReleaseExport=resolve;});
    if(method==='getDocumentState'&&window.__verificationDelayStateCount>0&&--window.__verificationDelayStateCount===0)await new Promise(resolve=>{window.__verificationReleaseState=resolve;});
    if(method==='loadFile'&&window.__verificationDelayLoad){window.__verificationDelayLoad=false;await new Promise(resolve=>{window.__verificationReleaseLoad=resolve;});}
    return result;
   },error=>{if(tracked)window.__verificationRpc.push({method,error:error.message});throw error;});
  };
 });
 await expect.poll(()=>page.evaluate(async()=>(await window.hancraft.licenseStatus?.())?.status??'active'),{timeout:120000}).toBe('active');await send(hwpx);
 await expect(page.locator('.rhwp-area iframe')).toBeVisible({timeout:120000});
 await expect.poll(async()=>(await page.title()).normalize('NFC'),{timeout:120000}).toBe('편집 검증.hwpx');
 await expect(page.locator('.hwp-import-notice')).toBeHidden({timeout:120000});
 const frame=await (await page.locator('.rhwp-area iframe').elementHandle()).contentFrame();
 await expect.poll(()=>frame.locator('#scroll-content .document-page-canvas').count(),{timeout:120000}).toBeGreaterThan(0);
 await waitPaint(frame);
 record('Private HTTPS, real approval and cold queued HWPX reach the visible rhwp Canvas document');
 assert.equal(await frame.evaluate(()=>typeof window.hancraft),'undefined');
 const policies=await frame.evaluate(async()=>({clipboard:(await navigator.permissions.query({name:'clipboard-read'})).state,camera:(await navigator.permissions.query({name:'camera'})).state}));
 assert.equal(policies.clipboard,'granted');assert.equal(policies.camera,'denied');
 const blocked=await page.evaluate(async()=>Promise.all(['https://evil.test/','https://cdn.jsdelivr.net/npm/evil/index.js','https://jaegeul.local/%2e%2e%2felectron/main.cjs'].map(async url=>{try{return (await fetch(url)).status}catch{return 0}})));
 assert.ok(blocked.every(status=>status===0||status>=400));record('Studio has no native bridge, clipboard permission is scoped, camera and remote scripts are blocked');
 const area=frame.locator('#scroll-container');await area.click({position:{x:350,y:150}});
 await page.keyboard.insertText('코덱스입력검증');
 await expect(page.getByTestId('save-status')).toContainText('변경사항 있음',{timeout:40000});
 await menu('edit.selectAll');await expect(page.getByRole('button',{name:'복사하기',exact:true})).toBeEnabled();
 await expect(page.getByRole('button',{name:'오려 두기',exact:true})).toBeEnabled();await page.keyboard.press('ArrowRight');
 record('Copy/Cut toolbar availability follows the real rhwp selection (system clipboard left untouched)');
 await page.getByRole('button',{name:'확대',exact:true}).click();
 await expect(page.getByTestId('zoom-value')).toContainText('110%');
 await expect.poll(()=>frame.locator('.document-page-canvas').first().getAttribute('data-rhwp-rendered-zoom')).toBe('1.1');
 await page.getByTestId('zoom-value').click();await expect(page.getByTestId('zoom-value')).toContainText('100%');
 await menu('edit.find');await expect(frame.locator('.find-dialog')).toBeVisible();
 await frame.locator('.find-dialog-input').first().fill('코덱스입력검증');
 await frame.locator('.find-dialog .dialog-close').click();await expect(frame.locator('.find-dialog')).toBeHidden();
 record('Host zoom buttons change the rhwp Canvas scale and Find opens the studio search dialog');
 await saveCurrent(page);
 assert.ok(text(await readFile(hwpx)).includes('코덱스입력검증'));record('Korean input edits the rhwp document and saves HWPX in place');
 console.log('SAVE_RPC',await page.evaluate(()=>window.__verificationRpc));
 await app.evaluate(({dialog})=>{globalThis.__verificationClosePrompts=[];dialog.showMessageBoxSync=(_w,options)=>{globalThis.__verificationClosePrompts.push(options.message);return 2;};});
 await area.click({position:{x:350,y:160}});await page.keyboard.insertText('즉시종료취소검증');
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close());
 await expect.poll(()=>app.evaluate(()=>globalThis.__verificationClosePrompts.length)).toBe(1);
 assert.equal(app.windows().length,1);assert.equal(page.isClosed(),false);
 await app.evaluate(({app})=>app.quit());
 await expect.poll(()=>app.evaluate(()=>globalThis.__verificationClosePrompts.length)).toBe(2);
 assert.equal(app.windows().length,1);record('Immediate native close and Quit both ask to save; cancel keeps the edited document open');
 await saveCurrent(page);
 // Hold an already-produced export response while new input arrives, as a slow iframe RPC can do.
 await page.evaluate(()=>{window.__verificationDelayExportCount=1;window.__verificationReleaseExport=null;});
 await menu('file.save');await expect.poll(()=>page.evaluate(()=>typeof window.__verificationReleaseExport)).toBe('function');
 await area.click({position:{x:350,y:150}});await page.keyboard.insertText('내보내기응답중입력');
 await page.evaluate(()=>window.__verificationReleaseExport());
 await expect(page.getByTestId('save-status')).not.toContainText('저장 중');
 assert.ok(!text(await readFile(hwpx)).includes('내보내기응답중입력'));
 await expect(page.getByTestId('save-status')).toContainText('변경사항 있음');await saveCurrent(page);
 assert.ok(text(await readFile(hwpx)).includes('내보내기응답중입력'));record('Input while an export response is delayed stays unsaved until its own bytes are persisted');
 // Hold the saved notification before it reaches the engine; input after disk persistence must stay unsaved.
 await page.evaluate(()=>{window.__verificationDelayNotify=true;window.__verificationReleaseNotify=null;});
 await menu('file.save');await expect.poll(()=>page.evaluate(()=>typeof window.__verificationReleaseNotify)).toBe('function');
 await area.click({position:{x:350,y:150}});await page.keyboard.insertText('저장후상태응답중입력');
 await page.evaluate(()=>window.__verificationReleaseNotify());
 await expect(page.getByTestId('save-status')).not.toContainText('저장 중');
 assert.ok(!text(await readFile(hwpx)).includes('저장후상태응답중입력'));
 await expect(page.getByTestId('save-status')).toContainText('변경사항 있음');await saveCurrent(page);
 assert.ok(text(await readFile(hwpx)).includes('저장후상태응답중입력'));record('Input after disk persistence but before notifySaved stays dirty until its own bytes are saved');
 // A clean document can be replaced while export is in flight. Its path must not receive the next document.
 const firstStateOther=path.join(out,'첫 상태 응답 중 문서교체.hwpx');await cp('samples/01-korean.hwpx',firstStateOther);
 const originalSavedHash=sha(await readFile(hwpx));
 await page.evaluate(()=>{window.__verificationDelayExportCount=1;window.__verificationReleaseExport=null;});
 await menu('file.save');await expect.poll(()=>page.evaluate(()=>typeof window.__verificationReleaseExport)).toBe('function');
 await send(firstStateOther);await expect.poll(async()=>(await page.title()).normalize('NFC')).toBe('첫 상태 응답 중 문서교체.hwpx');
 await expect(page.locator('.hwp-import-notice')).toBeHidden();await waitPaint(frame);
 await page.evaluate(()=>window.__verificationReleaseExport());
 await expect(page.getByTestId('save-status')).not.toContainText('저장 중');
 assert.equal(sha(await readFile(hwpx)),originalSavedHash,'Replacing a document during export must not write to its old path');
 assert.equal((await page.title()).normalize('NFC'),'첫 상태 응답 중 문서교체.hwpx');
 await send(hwpx);await expect.poll(async()=>(await page.title()).normalize('NFC')).toBe('편집 검증.hwpx');await expect(page.locator('.hwp-import-notice')).toBeHidden();await waitPaint(frame);
 record('Replacing a clean document during export cancels the write and preserves the old path');
 const beforeLoadHash=sha(await readFile(hwpx));
 await page.evaluate(()=>{window.__verificationDelayLoad=true;window.__verificationReleaseLoad=null;});
 await send(firstStateOther);await expect.poll(()=>page.evaluate(()=>typeof window.__verificationReleaseLoad)).toBe('function');
 await menu('file.save');
 await expect(page.getByRole('alert').filter({hasText:'문서를 여는 중이라 저장하지 않았습니다'})).toBeVisible();
 assert.equal(sha(await readFile(hwpx)),beforeLoadHash);
 await page.evaluate(()=>window.__verificationReleaseLoad());
 await expect.poll(async()=>(await page.title()).normalize('NFC')).toBe('첫 상태 응답 중 문서교체.hwpx');await expect(page.locator('.hwp-import-notice')).toBeHidden();
 await send(hwpx);await expect.poll(async()=>(await page.title()).normalize('NFC')).toBe('편집 검증.hwpx');await expect(page.locator('.hwp-import-notice')).toBeHidden();await waitPaint(frame);
 record('Save requested while a replacement load is in flight refuses the write and preserves the previous file');
 const sameBytesOther=path.join(out,'같은 내용의 다른 문서.hwpx');await cp(hwpx,sameBytesOther);
 await page.evaluate(()=>{window.__verificationDelayNotify=true;window.__verificationReleaseNotify=null;});
 await menu('file.save');await expect.poll(()=>page.evaluate(()=>typeof window.__verificationReleaseNotify)).toBe('function');
 await send(sameBytesOther);await expect.poll(async()=>(await page.title()).normalize('NFC')).toBe('같은 내용의 다른 문서.hwpx');
 await expect(page.locator('.hwp-import-notice')).toBeHidden();await waitPaint(frame);
 await page.evaluate(()=>window.__verificationReleaseNotify());
 await expect(page.getByTestId('save-status')).not.toContainText('저장 중');
 const staleNotify=await page.evaluate(()=>window.__verificationRpc.filter(r=>r.method==='notifySaved').at(-1).result);
 console.log('REPLACEMENT_NOTIFY',staleNotify);
 assert.equal((await page.title()).normalize('NFC'),'같은 내용의 다른 문서.hwpx');
 await menu('file.print');await expect.poll(()=>app.windows().length,{timeout:120000}).toBe(2);
 const replacementPrint=app.windows().find(w=>w!==page);
 await expect.poll(async()=>(await replacementPrint.title()).normalize('NFC'),{timeout:120000}).toContain('같은 내용의 다른 문서');
 await replacementPrint.close();
 await area.click({position:{x:350,y:150}});await page.keyboard.insertText('같은내용새경로검증');await saveCurrent(page);
 assert.ok(text(await readFile(sameBytesOther)).includes('같은내용새경로검증'));
 assert.ok(!text(await readFile(hwpx)).includes('같은내용새경로검증'));
 await send(hwpx);await expect.poll(async()=>(await page.title()).normalize('NFC')).toBe('편집 검증.hwpx');await expect(page.locator('.hwp-import-notice')).toBeHidden();await waitPaint(frame);
 record('A delayed save acknowledgement cannot mark a replacement document saved even when both documents contain identical bytes');
 const raceSaved=path.join(out,'저장 경합.hwpx');
 await app.evaluate(({dialog})=>{globalThis.__verificationReleaseSave=null;dialog.showSaveDialog=()=>new Promise(resolve=>{globalThis.__verificationReleaseSave=resolve;});});
 await menu('file.saveAs');await expect.poll(()=>app.evaluate(()=>typeof globalThis.__verificationReleaseSave)).toBe('function');
 await area.click({position:{x:350,y:150}});await page.keyboard.insertText('저장중추가검증');
 await app.evaluate((_electron,file)=>globalThis.__verificationReleaseSave({canceled:false,filePath:file}),raceSaved);
 await expect(page.getByRole('status').filter({hasText:/저장 중 (추가한|바뀐) 내용은 아직 저장되지 않았습니다/})).toBeVisible();
 assert.ok(!text(await readFile(raceSaved)).includes('저장중추가검증'));
 await expect(page.getByTestId('save-status')).toContainText('변경사항 있음');await saveCurrent(page);
 assert.ok(text(await readFile(raceSaved)).includes('저장중추가검증'));record('Edits during Save As remain dirty and the next save persists them without losing the earlier snapshot');
 const other=path.join(out,'저장 중 다른 문서.hwpx');await cp('samples/01-korean.hwpx',other);
 await app.evaluate(({dialog})=>{globalThis.__verificationReleaseSave=null;dialog.showSaveDialog=()=>new Promise(resolve=>{globalThis.__verificationReleaseSave=resolve;});});
 await menu('file.saveAs');await expect.poll(()=>app.evaluate(()=>typeof globalThis.__verificationReleaseSave)).toBe('function');
 await send(other);await expect.poll(async()=>(await page.title()).normalize('NFC')).toBe('저장 중 다른 문서.hwpx');
 await expect(page.locator('.hwp-import-notice')).toBeHidden();
 const oldExport=path.join(out,'이전 문서 저장.hwpx');
 await app.evaluate((_electron,file)=>globalThis.__verificationReleaseSave({canceled:false,filePath:file}),oldExport);
 await expect(page.getByRole('status').filter({hasText:'저장 중 다른 문서를 열어'})).toBeVisible();
 assert.equal((await page.title()).normalize('NFC'),'저장 중 다른 문서.hwpx');
 assert.ok(text(await readFile(oldExport)).includes('저장중추가검증'));
 await area.click({position:{x:350,y:150}});await page.keyboard.insertText('새문서경로검증');await saveCurrent(page);
 assert.ok(text(await readFile(other)).includes('새문서경로검증'));assert.ok(!text(await readFile(oldExport)).includes('새문서경로검증'));
 record('Opening another document during Save As preserves its title and save path while persisting only the captured old document');
 await menu('file.print');await expect.poll(()=>app.windows().length,{timeout:120000}).toBe(2);
 const preview=app.windows().find(w=>w!==page);await expect.poll(()=>preview.evaluate(()=>Boolean(document.querySelector('svg'))),{timeout:120000}).toBe(true);
 assert.equal(await preview.evaluate(()=>typeof window.hancraft),'undefined');assert.equal(preview.url(),'https://studio.jaegeul.local/print.html');
 await preview.getByRole('button',{name:'인쇄',exact:true}).click();
 await expect.poll(()=>preview.evaluate(()=>window.__verificationPrintCalls||0),{timeout:120000}).toBeGreaterThan(0);
 const previewContents=await app.browserWindow(preview);
 const pdf=await previewContents.evaluate(async w=>Array.from(await w.webContents.printToPDF({pageSize:'A4',printBackground:true,preferCSSPageSize:true})));
 assert.equal(Buffer.from(pdf).subarray(0,5).toString(),'%PDF-');await writeFile(path.join(out,'rhwp-print.pdf'),Buffer.from(pdf));
 await preview.close();record('Print uses the isolated same-origin SVG preview and reaches window.print (OS dialog replaced for verification)');
 await menu('file.exportPdf');await expect(frame.getByTestId('pdf-print-dialog')).toBeVisible();
 await frame.locator('[role=dialog] .dialog-btn-primary').click();
 await expect.poll(()=>frame.evaluate(()=>window.__verificationPdfPrint?.svg||0),{timeout:120000}).toBeGreaterThan(0);
 assert.equal(await frame.evaluate(()=>window.__verificationPdfPrint.url),'https://studio.jaegeul.local/print.html');
 record('PDF command renders the rhwp print surface (physical OS printing is not asserted)');
 // Wait for a genuinely different document title; the old title cannot prove reload completion.
 const reopened=path.join(out,'저장 재열기.hwpx');await cp(hwpx,reopened);await send(reopened);
 await expect.poll(async()=>(await page.title()).normalize('NFC'),{timeout:40000}).toBe('저장 재열기.hwpx');
 await expect(page.locator('.hwp-import-notice')).toBeHidden({timeout:120000});
 await page.screenshot({path:path.join(out,'hwpx-saved.png')});
 await area.click({position:{x:350,y:150}});await page.keyboard.insertText('되돌림검증');
 await expect(page.getByTestId('save-status')).toContainText('변경사항 있음');
 await expect(page.getByRole('button',{name:'되돌리기',exact:true})).toBeEnabled();await page.getByRole('button',{name:'되돌리기',exact:true}).click();await saveCurrent(page);
 assert.ok(!text(await readFile(reopened)).includes('되돌림검증'));
 await expect(page.getByRole('button',{name:'다시 실행',exact:true})).toBeEnabled();await page.getByRole('button',{name:'다시 실행',exact:true}).click();await expect(page.getByTestId('save-status')).toContainText('변경사항 있음');
 await saveCurrent(page);
 assert.ok(text(await readFile(reopened)).includes('되돌림검증'));record('Native undo/redo commands target rhwp and both undone/restored edits match saved bytes');
 await send(hwp);await expect.poll(async()=>(await page.title()).normalize('NFC'),{timeout:120000}).toBe('10-import (HWP 변환).hwpx');
 await expect(page.locator('.hwp-import-notice')).toContainText('원본은 그대로 두고 HWPX 사본으로 저장합니다',{timeout:120000});
 await expect.poll(()=>frame.locator('#scroll-content .document-page-canvas').count()).toBeGreaterThan(0);
 await expect.poll(async()=>Number((await page.getByTestId('character-count').innerText()).replace(/[^\d]/g,'')),{timeout:40000}).toBe(8);
 await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},saved);
 await saveCurrent(page);
 await expect.poll(async()=>{try{return (await readFile(saved)).length}catch{return 0}}).toBeGreaterThan(0);
 assert.equal(sha(await readFile(hwp)),sourceHash);await send(saved);
 await expect.poll(async()=>(await page.title()).normalize('NFC')).toBe('한글 별도 저장.hwpx');
 await expect(page.locator('.hwp-import-notice')).toBeHidden({timeout:120000});
 await waitPaint(frame);
 await page.screenshot({path:path.join(out,'hwp-reopened.png')});record('Real HWP opens, exports separately to HWPX and reopens while preserving the HWP original');
 await send(hwpx);await expect.poll(async()=>(await page.title()).normalize('NFC')).toBe('편집 검증.hwpx');await expect(page.locator('.hwp-import-notice')).toBeHidden();await waitPaint(frame);
 await area.click({position:{x:350,y:150}});await page.keyboard.insertText('미저장확인');await send(saved);
 await expect(page.getByRole('button',{name:'계속 편집',exact:true})).toBeVisible();await page.getByRole('button',{name:'계속 편집',exact:true}).click();
 assert.equal((await page.title()).normalize('NFC'),'편집 검증.hwpx');record('Immediate external open after input asks before replacing unsaved rhwp edits');
 await saveCurrent(page);
 await area.click({position:{x:350,y:160}});await page.keyboard.insertText('종료저장검증');
 await app.evaluate(({dialog})=>{dialog.showMessageBoxSync=()=>0;});
 await app.evaluate(({app})=>app.quit());
 await expect.poll(async()=>text(await readFile(hwpx)).includes('종료저장검증'),{timeout:40000}).toBe(true);
 await expect.poll(()=>applicationProcess.exitCode,{timeout:40000}).not.toBeNull();
 record('Save-and-Quit persists actual rhwp edits before exiting');
 assert.equal(sha(await readFile(hwp)),sourceHash);assert.deepEqual(errors,[]);
 passed=true;
}finally{
 if(app&&!passed){try{const p=app.windows()[0];console.log('RPC_TIMELINE',JSON.stringify(await p.evaluate(()=>window.__verificationRpc?.filter(r=>r.method!=='automation.context'||r.started>performance.now()-2000))));await p.screenshot({path:path.join(out,'failure.png')});console.log('RENDER_DIAGNOSTIC',await p.evaluate(()=>({url:location.href,iframe:document.querySelector('.rhwp-area iframe')?.src,dialogs:[...document.querySelectorAll('.modal-backdrop')].map(x=>x.textContent),messages:[...document.querySelectorAll('[role=alert]')].map(x=>x.textContent),rpc:window.__verificationRpc?.slice(-35)})));const f=p.frames().find(f=>f.url().includes('studio.jaegeul.local'));console.log('STUDIO_DOM',await f?.evaluate(()=>({html:document.querySelector('#scroll-content')?.innerHTML.slice(0,2500),canvas:document.querySelectorAll('canvas').length,svg:document.querySelectorAll('svg').length,alerts:document.querySelector('[role=alert]')?.textContent,dialogs:[...document.querySelectorAll('.modal-backdrop')].map(x=>x.textContent)})));}catch{}}
 if(app){await Promise.race([app.close().catch(()=>{}),new Promise(r=>setTimeout(r,5000))]);if(applicationProcess.exitCode===null){try{process.kill(applicationProcess.pid,'SIGTERM')}catch{}}}
 await writeFile(path.join(out,'verification.json'),JSON.stringify({passed,checks,hwpOriginalUnchanged:sha(await readFile(hwp))===sourceHash,clipboardUntouched:true,printDialogStubbed:true,physicalMacIme:false},null,2));
 await rm(sandbox,{recursive:true,force:true});
}
