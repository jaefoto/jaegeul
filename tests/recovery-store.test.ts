// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, utimesSync, rmSync, statSync, writeFileSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import path from 'node:path';

const require = createRequire(import.meta.url);
const sample = readFileSync('samples/01-korean.hwpx');
const other = readFileSync('samples/03-table.hwpx');
const id = randomUUID();
let root: string;
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'jaegeul-recovery-')); });
afterEach(() => rmSync(root, {recursive:true, force:true}));
const store = () => require('../electron/recovery-store.cjs').createRecoveryStore(root);

it('recovers the last complete document after a restart, with private permissions', async () => {
  const app = store();
  app.use(id);
  await app.write(id, '문서.hwpx', sample);
  expect((await store().list())[0]).toMatchObject({id, name:'문서.hwpx', broken:false});
  expect(Buffer.from(await store().read(id))).toEqual(sample);
  const directory = path.join(root, 'Recovery');
  expect(statSync(directory).mode & 0o777).toBe(0o700);
  expect(statSync(path.join(directory,id+'.draft')).mode & 0o777).toBe(0o600);
});

it('does not accept paths, invalid bytes or stale document identities', async () => {
  const app = store();
  for (const invalid of ['../../original.hwpx', '../'+id, id+'.draft', 12, '', 'abc', [id]]) {
    expect(() => app.use(invalid)).toThrow();
    expect(() => app.remove(invalid)).toThrow();
    await expect(app.read(invalid)).rejects.toThrow();
  }
  app.use(id);
  await app.write(id, '/private/작업/문서.hwpx', sample);
  expect((await app.list())[0].name).toBe('문서.hwpx');
  for (const value of [null, [], {}, Buffer.alloc(0), Buffer.from('PK\x03\x04'+'x'.repeat(30)), Buffer.alloc(32*1024*1024+1)]) {
    await expect(app.write(id, '임시', value)).rejects.toThrow();
  }
  app.use(randomUUID());
  await expect(app.write(id, '이전 문서', other)).rejects.toThrow();
  app.use(null);
  app.discardCurrent();
  expect(Buffer.from(await app.read(id))).toEqual(sample);
});

it('preserves the last complete snapshot after a failed write and permits a retry', async () => {
  const {createRecoveryStore} = require('../electron/recovery-store.cjs');
  const {atomicWrite} = require('../electron/atomic-write.cjs');
  let fail = false;
  const app = createRecoveryStore(root, (...args: any[]) => {
    if (fail) throw Object.assign(new Error('공간 부족'), { code:'ENOSPC' });
    return atomicWrite(...args);
  });
  app.use(id);
  await app.write(id, '원본', sample);
  fail = true;
  await expect(app.write(id, '새 내용', other)).rejects.toThrow();
  expect(Buffer.from(await app.read(id))).toEqual(sample);
  fail = false;
  await Promise.all([app.write(id, '원본', sample), app.write(id, '새 내용', other)]);
  expect(Buffer.from(await app.read(id))).toEqual(other);
});

it('invalidates an in-flight commit before synchronous discard and rejects a delayed write', async () => {
  const {createRecoveryStore} = require('../electron/recovery-store.cjs');
  const {atomicWrite} = require('../electron/atomic-write.cjs');
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const app = createRecoveryStore(root, async (...args: any[]) => {
    entered(); await gate;
    return atomicWrite(...args);
  });
  const previous = store();
  const oldId = randomUUID();
  previous.use(oldId); await previous.write(oldId, '다른 문서', sample);
  previous.use(id); await previous.write(id, '문서', sample);
  app.use(id);
  const saving = app.write(id, '새 내용', other);
  await started;
  app.discardCurrent();
  expect(existsSync(path.join(root, 'Recovery', id+'.draft'))).toBe(false);
  resume(); await saving;
  await expect(app.write(id, '지연된 요청', other)).rejects.toThrow();
  expect(() => app.use(id)).toThrow();
  expect((await store().list()).map((r:any)=>r.id)).toEqual([oldId]);
});

it('isolates broken snapshots and never follows links into the original document', async () => {
  const original = path.join(root, '원본.hwpx');
  writeFileSync(original, sample);
  symlinkSync(root, path.join(root, 'Recovery'));
  const app = store();
  app.use(id);
  await expect(app.write(id, '문서', sample)).rejects.toThrow();
  rmSync(path.join(root, 'Recovery'));
  await app.write(id, '문서', sample);
  const bad = randomUUID(), link = randomUUID();
  const directory = path.join(root,'Recovery');
  symlinkSync(original,path.join(directory,link+'.draft'));
  writeFileSync(path.join(directory,bad+'.draft'),Buffer.alloc(500, 65));
  expect((await app.list()).map((r:any)=>r.broken)).toEqual([false,true,true]);
  for (const invalid of [bad,link]) {
    await expect(app.read(invalid)).rejects.toThrow();
    app.remove(invalid);
  }
  expect(readFileSync(original)).toEqual(sample);
  expect(Buffer.from(await store().read(id))).toEqual(sample);
});

it('detects a same-length change to the document payload', async () => {
  const app = store();
  app.use(id);
  await app.write(id, '문서', sample);
  const file=path.join(root,'Recovery',id+'.draft');
  const record=readFileSync(file);
  record[record.byteLength-30]^=1;
  writeFileSync(file,record);
  expect(await store().list()).toMatchObject([{id, broken:true}]);
  await expect(app.read(id)).rejects.toThrow();
});

it('retains only bounded, sanitized local diagnostics and expires previous runs', () => {
  const {diagnostics} = require('../electron/diagnostics.cjs');
  const record=diagnostics(root,'0.9.2');
  const file=path.join(root,'Recovery','diagnostics.jsonl');
  const secret='가상_문서_문구_경로_및_인증값';
  for(let i=0;i<70;i++)record('renderer','error', secret+'\n    at fn (/dir/'+secret+'.js:42:9)');
  record(secret,secret,secret);
  const data=readFileSync(file,'utf8');
  expect(data).not.toContain(secret);
  const lines=data.trim().split('\n').map(line=>JSON.parse(line));
  expect(lines).toHaveLength(64);
  expect(lines[0]).toEqual({ time: expect.any(Number), source:'renderer', reason:'error',location:'42:9',version:'0.9.2' });
  expect(lines.at(-1)).toMatchObject({source:'unknown',reason:'unknown',location:''});
  expect(statSync(file).mode & 0o777).toBe(0o600);
  writeFileSync(file,JSON.stringify({...lines[0],time:Date.now()-8*86400000}));
  diagnostics(root,'0.9.2')();
  expect(existsSync(file)).toBe(false);
});

// Each subprocess explicitly kills itself. It never starts Electron or touches a real profile.
it.each(['before', 'during', 'after'])('recovers after SIGKILL %s the atomic replacement', async stage => {
  const app = store();
  app.use(id);
  await app.write(id, '이전 복구본', sample);
  const child = spawnSync(process.execPath,['-e',`
    const fs = require('node:fs');
    const [root,id,stage] = process.argv.slice(1);
    const stop = () => process.kill(process.pid, 'SIGKILL');
    if(stage === 'during') {
      const write = fs.promises.writeFile.bind(fs.promises);
      fs.promises.writeFile = async (file, data, options) => {
        await write(file, data.subarray(0, 80), options);
        stop();
      };
    }
    const app = require('./electron/recovery-store.cjs').createRecoveryStore(root);
    app.use(id);
    if (stage === 'before') stop();
    app.write(id, '새 복구본', fs.readFileSync('samples/03-table.hwpx')).then(stop);
  `,root,id,stage], {timeout:5000});
  expect(child.signal).toBe('SIGKILL');
  const restarted=store();
  expect(await restarted.list()).toMatchObject([{id, broken:false, name:stage==='after'?'새 복구본':'이전 복구본'}]);
  expect(Buffer.from(await restarted.read(id))).toEqual(stage==='after'?other:sample);
});

function harness() {
  const handlers = new Map<string,(event:any,...args: any[])=>any>();
  const frame={url:'', executeJavaScript:vi.fn(async()=>true)};
  const wc=Object.assign(new EventEmitter(),{
    mainFrame:frame, setWindowOpenHandler:vi.fn(), session:{ setPermissionRequestHandler:vi.fn(),setPermissionCheckHandler:vi.fn() },
    send:vi.fn(),
  });
  const win=Object.assign(new EventEmitter(),{
    webContents:wc, isDestroyed:()=>false, getTitle:()=> '시험용 문서',
    loadURL:vi.fn(async(url:string)=>{frame.url=url;}), close:vi.fn(),
  });
  const app=Object.assign(new EventEmitter(),{
    getPath:()=>root, getVersion:()=> '0.9.2', setName:vi.fn(), whenReady:()=>({then:(cb:()=>void)=>cb()}),
    isPackaged:false, quit:vi.fn(),
  });
  const allowed=vi.fn((_command:string)=>true);
  const dialog=vi.fn(()=>2);
  const incoming={sender:wc,senderFrame:frame};
  const event=Object.assign(new EventEmitter(),{type:'browser', platform:'darwin',env:{}});
  const main = require.resolve('../electron/main.cjs');
  const localRequire = createRequire(main);
  const electron = {
    app, BrowserWindow:function(){return win;},
    ipcMain:{handle:(key:string,fn:any)=>handlers.set(key,fn)},
    dialog:{showMessageBoxSync:dialog,showSaveDialog:vi.fn(async()=>({canceled:true}))},
    Menu:{setApplicationMenu:vi.fn(),buildFromTemplate:vi.fn()},
    session:{defaultSession:{protocol:{handle:vi.fn()}}},
  };
  runInNewContext(readFileSync(main,'utf8'),{
    process:Object.assign(event,{getSystemVersion:()=>'14.6.1'}), __dirname:path.dirname(main),
    require(name:string) {
      if(name==='electron')return electron;
      if(name==='./license-client.cjs') return {createLicenseClient:()=>({allows:allowed,start:()=>{},dispose:()=>{}})};
      if(name==='./window-controls.cjs')return {installWindowControls:vi.fn()};
      return localRequire(name);
    },
  });
  const invoke=async (channel:string,...args:any[])=> handlers.get(channel)!(incoming,...args);
  let bridge:any;
  runInNewContext(readFileSync(require.resolve('../electron/preload.cjs'),'utf8'), {
    process:event,require:()=>({ipcRenderer:{invoke},contextBridge:{exposeInMainWorld:(name:string,api:any)=>{if(name==='hancraft')bridge=api}}}),
  });
  return {app,win,wc,allowed,dialog,incoming,handlers,bridge,event};
}

it('exposes only trusted recovery operations and does not grant original-path save privileges', async () => {
  const {bridge,handlers,incoming,allowed}=harness();
  for(const method of ['recoveryUse','recoveryWrite','recoveryRead','recoveryList','recoveryRemove','reportError']) {
    const run=handlers.get('hancraft:'+method)!;
    expect(bridge[method]).toBeTypeOf('function');
    await expect(Promise.resolve().then(()=>run({...incoming,senderFrame:{url:incoming.senderFrame.url}},id))).rejects.toThrow(/문서 창/);
  }
  await bridge.recoveryUse(id);
  await bridge.recoveryWrite(id,'원본.hwpx',sample);
  expect(Buffer.from(await bridge.recoveryRead(id))).toEqual(sample);
  const original=path.join(root,'원본.hwpx');
  writeFileSync(original,sample);
  await expect(bridge.saveFile(Array.from(other),'원본.hwpx',{mode:'save',path:original})).rejects.toThrow(/경로/);
  expect(readFileSync(original)).toEqual(sample);
  allowed.mockReturnValue(false);
  await expect(bridge.recoveryList()).rejects.toThrow(/승인/);
  await expect(bridge.recoveryRead(id)).rejects.toThrow(/승인/);
  await expect(bridge.recoveryRemove(id)).rejects.toThrow(/승인/);
  allowed.mockImplementation(command=>command==='file.save');
  await bridge.recoveryWrite(id,'원본.hwpx',other);
  await expect(bridge.recoveryRead(id)).rejects.toThrow(/승인/);
  allowed.mockReturnValue(true);
  expect(Buffer.from(await bridge.recoveryRead(id))).toEqual(other);
  await bridge.recoveryRemove(id);
  expect(await bridge.recoveryList()).toEqual([]);
});

it('keeps a draft on cancel and failed save, then discards just the current ID before native close', async () => {
  const {bridge,wc,dialog}=harness();
  const previous=randomUUID();
  await bridge.recoveryUse(previous);
  await bridge.recoveryWrite(previous,'이전 문서',other);
  await bridge.recoveryUse(id);
  await bridge.recoveryWrite(id,'새 문서',sample);
  const preventDefault=vi.fn();
  wc.emit('will-prevent-unload',{preventDefault});
  expect(preventDefault).not.toHaveBeenCalled();
  dialog.mockReturnValue(0);
  wc.emit('will-prevent-unload',{preventDefault});
  expect(wc.send).toHaveBeenCalledWith('hancraft:command','file.saveAndClose');
  expect(await bridge.saveFile(Array.from(sample),'새 문서')).toBeNull();
  await expect(bridge.saveFile([],'새 문서')).rejects.toThrow();
  expect(await bridge.recoveryList()).toHaveLength(2);
  dialog.mockReturnValue(1);
  wc.emit('will-prevent-unload',{preventDefault});
  expect(preventDefault).toHaveBeenCalledOnce();
  await expect(bridge.recoveryUse(id)).rejects.toThrow(/닫는 중/);
  await expect(bridge.recoveryWrite(id,'지연된 요청',sample)).rejects.toThrow(/닫는 중/);
  expect(await store().list()).toMatchObject([{id:previous}]);
});

it('reopens the trusted document shell after renderer exit without stale file handles or sensitive logs',async()=>{
  const {bridge,wc,win,app,event}=harness();
  await bridge.recoveryUse(id);
  await bridge.recoveryWrite(id,'개인문서.hwpx',sample);
  const stack='Error: 개인문서.hwpx\n  at fn (/private/비공개.js:50:2)';
  bridge.reportError('error',stack);
  event.emit('unhandledRejection',{stack});
  event.emit('uncaughtExceptionMonitor',{stack});
  app.emit('child-process-gone',{}, {reason:'oom',name:'비공개'});
  wc.emit('render-process-gone',{}, {reason:'crashed'});
  expect(win.loadURL).toHaveBeenCalledTimes(2);
  expect(win.loadURL).toHaveBeenLastCalledWith('https://jaegeul.local/index.html');
  expect(await bridge.recoveryList()).toMatchObject([{id}]);
  await expect(bridge.recoveryWrite(id,'뒤늦은 요청',other)).rejects.toThrow();
  wc.emit('render-process-gone',{}, {reason:'killed'});
  wc.emit('render-process-gone',{}, {reason:'비공개'});
  expect(win.loadURL).toHaveBeenLastCalledWith(expect.stringMatching(/^data:text\/html/));
  await expect(bridge.recoveryList()).rejects.toThrow(/문서 창/);
  const data=readFileSync(path.join(root,'Recovery','diagnostics.jsonl'),'utf8');
  expect(data).toMatch(/"source":"child","reason":"oom"/);
  expect(data).toMatch(/"source":"renderer","reason":"crashed"/);
  expect(data).toContain('uncaughtException');
  expect(data).toContain('unhandledRejection');
  expect(data).not.toMatch(/개인문서|비공개|private|hwpx/);
});

it('expires only abandoned staging files and preserves every complete draft', async () => {
  const app=store();
  app.use(id);
  await app.write(id,'문서',sample);
  const staging=path.join(root,'Recovery','.hancraft-'+randomUUID()+'.tmp');
  const foreign=path.join(root,'Recovery','other.tmp');
  for (const file of [staging, foreign]) {writeFileSync(file,'partial');utimesSync(file,0,0);}
  expect(await app.list()).toMatchObject([{id, broken:false}]);
  expect(existsSync(staging)).toBe(false);
  expect(existsSync(foreign)).toBe(true);
});

it('reopens a draft when truncating its long Korean name leaves a space', async () => {
  const name = '한'.normalize('NFD') + 'a'.repeat(176) + ' 초안.hwpx';
  expect(name[179]).toBe(' ');
  const app = store();
  app.use(id);
  await app.write(id, name, sample);
  expect(await store().list()).toMatchObject([{ id, broken: false, name: name.slice(0, 179) }]);
  expect(Buffer.from(await store().read(id))).toEqual(sample);
});

it('reads an older draft with a space at the truncation boundary', async () => {
  const { createHash } = await import('node:crypto');
  const app = store();
  app.use(id);
  await app.write(id, '문서.hwpx', sample);
  const name = '가'.repeat(179) + ' ';
  const payload = Buffer.concat([Buffer.from(JSON.stringify({ id, name, time: Date.now() }) + '\n'), sample]);
  const file = path.join(root, 'Recovery', id + '.draft');
  writeFileSync(file, Buffer.concat([createHash('sha256').update(payload).digest(), payload]));
  expect(await store().list()).toMatchObject([{ id, name: name.trimEnd(), broken: false }]);
  expect(Buffer.from(await store().read(id))).toEqual(sample);
});

it('keeps the recovery title valid when an emoji crosses the name limit', async () => {
  const prefix = '한'.normalize('NFD') + 'a'.repeat(176);
  const name = prefix + '📄.hwpx';
  const app = store();
  app.use(id);
  await app.write(id, name, sample);
  const [item] = await store().list();
  expect(item.broken).toBe(false);
  expect(item.name).toBe(prefix);
  const { safeSuggestedName } = require('../electron/security.cjs');
  expect(safeSuggestedName(name)).toBe(prefix + '.hwpx');
  const fits = prefix.slice(0, -1) + '📄.hwpx';
  expect(safeSuggestedName(fits)).toBe(fits);
  const { createHash } = await import('node:crypto');
  const payload = Buffer.concat([Buffer.from(JSON.stringify({ id, name: name.slice(0, 180), time: Date.now() }) + '\n'), sample]);
  writeFileSync(path.join(root, 'Recovery', id + '.draft'), Buffer.concat([createHash('sha256').update(payload).digest(), payload]));
  expect(await store().list()).toMatchObject([{ id, name: prefix, broken: false }]);
  expect(Buffer.from(await store().read(id))).toEqual(sample);
});

it('keeps the recovered filename suffix intact for a second restore', async () => {
  const app = store();
  app.use(id);
  const suffix = ' (복구본).hwpx';
  const stem = '한글' + 'a'.repeat(172);
  await app.write(id, stem + suffix, sample);
  const [item] = await store().list();
  expect(item.name).toBe(stem.slice(0, 180 - suffix.length) + suffix);
  expect(item.broken).toBe(false);
  expect(Buffer.from(await store().read(id))).toEqual(sample);
});
