import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createContext, frida } from '../src/actions.js';
import { readProcessIdentity, sameProcess } from '../src/core/process-identity.js';
import { identityAdb, ownedIdentity } from './fixtures/process-identity.js';
import { waitForJob } from './job-wait.js';
import { webviewCausalFixture } from './fixtures/webview-causal.js';
import { correlateWebviewCausal } from '../src/core/webview-correlation.js';
import { cdpFixture } from './cdp-fixture.js';
import { webview } from '../src/core/webview.js';

test('共享身份拒绝读取期间设备重启、PID复用和包名不符',async()=>{
 for(const mode of ['boot','start','package']){
  let bootReads=0,statReads=0;
  const adb=async(serial,args)=>{const result=await identityAdb(serial,args),text=args.join(' ');if(text.includes('boot_id')&&++bootReads>1&&mode==='boot')result.stdout=result.stdout.replace(/1$/,'2');if(text.includes('/stat')&&++statReads>1&&mode==='start')result.stdout=result.stdout.replace(/100$/,'200');return result;};
  await assert.rejects(readProcessIdentity(adb,{serial:'owned',pid:42,packageName:mode==='package'?'dev.other.app':'dev.owned.app'}),/重启|不属于/);
 }
 assert.ok(sameProcess(await readProcessIdentity(identityAdb,{serial:'owned',pid:42}),ownedIdentity()));
});

test('Frida创建期间重启或取消须清理；清理失败留下可close句柄并阻止复用',async()=>{
 for(const mode of ['restart','cancel','cleanup-failed','wrong-device','reboot-spawn']){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-epoch-'));let changed=false,calls=[],controller;
  const adb=async(serial,args)=>{const result=await identityAdb(serial,args);if(changed&&args.join(' ').includes(mode==='reboot-spawn'?'boot_id':'/stat'))result.stdout=mode==='reboot-spawn'?result.stdout.replace(/1$/,'2'):result.stdout.replace(/100$/,'200');return result;};
  const c=await createContext({workspace:root,allowedRoots:[root],adb,backend:{async call(name,args,signal){calls.push(name);if(name==='start_frida_session'){changed=mode!=='wrong-device';if(mode==='cancel')controller.abort();return{structuredContent:{session_id:'session-test',device_id:mode==='wrong-device'?'wrong':args.device_id,pid:42}};}if(name==='close_frida_session'&&mode==='cleanup-failed')throw new Error('owned cleanup failure');return{};},async close(){}}});
  try{
   const start=await frida(c,{action:mode==='reboot-spawn'?'spawn':'attach',deviceId:'owned',pid:42,packageName:'dev.owned.app'});controller=c.jobs.running.get(start.id);
   const job=await waitForJob(c.jobs,start);assert.ok(['failed','canceled'].includes(job.state),job.error);assert.ok(calls.includes('close_frida_session'));
   assert.equal(c.sessions.size,mode==='cleanup-failed'?1:0);
   if(mode==='cleanup-failed'){assert.equal(job.errorArtifact,'error.json');const again=await waitForJob(c.jobs,await frida(c,{action:'status',sessionId:'session-test'}));assert.equal(again.state,'failed');assert.ok(!calls.includes('frida_session_status'));}
  }finally{await c.close();}
 }
});

test('Frida status前后代次核对且变更后不再执行注入或resume',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-epoch-status-'));let changed=false,calls=[];
 const adb=async(serial,args)=>{const r=await identityAdb(serial,args);if(changed&&args.join(' ').includes('/stat'))r.stdout=r.stdout.replace(/100$/,'200');return r;};
 const c=await createContext({workspace:root,allowedRoots:[root],adb,backend:{async call(name,args){calls.push(name);if(name==='start_frida_session')return{structuredContent:{session_id:'test',device_id:'owned',pid:42}};if(name==='frida_session_status'){if(calls.filter(n=>n==='frida_session_status').length>1)changed=true;return{structuredContent:{pid:42,device_id:'owned',state:'running'}};}return{structuredContent:{}};},async close(){}}});
 try{await waitForJob(c.jobs,await frida(c,{action:'attach',deviceId:'owned',pid:42}));assert.equal((await waitForJob(c.jobs,await frida(c,{action:'status',sessionId:'test'}))).state,'failed');assert.equal((await waitForJob(c.jobs,await frida(c,{action:'resume',sessionId:'test'}))).state,'failed');assert.ok(!calls.includes('resume_frida_session'));}finally{await c.close();}
});

test('旧Frida和新WebView即使PID相同也不能组成通过的链',()=>{
 for(const mode of ['bootId','starttime','missing','scope']){
  const value=webviewCausalFixture();if(mode==='missing')delete value.frida.status.processIdentity;else if(mode==='scope')value.web.network.processIdentity={...ownedIdentity('other')};else value.frida.status.processIdentity={...value.frida.status.processIdentity,[mode]:mode==='bootId'?'00000000-0000-0000-0000-000000000002':'200'};
  const result=correlateWebviewCausal(value);assert.equal(result.status,'partial');assert.deepEqual(result.chain,[]);
 }
});

test('WebView DOM和源码回包期间重启不发布捕获文件',async()=>{
 for(const action of ['dom','source']){
  const f=await cdpFixture(),root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-epoch-cdp-')),c=await createContext({workspace:root,allowedRoots:[root],adb:f.adb,disabled:true});
  try{const job=await waitForJob(c.jobs,await webview(c,{action:'open',serial:'owned-device',packageName:'dev.owned.app',pid:42})),opened=JSON.parse(await fs.readFile(path.join(job.dir,'result.json'))),entry=c.webviews.entries.get(opened.sessionId),original=entry.cdp.call.bind(entry.cdp);
   entry.cdp.call=async(method,...args)=>{const result=await original(method,...args);if(['DOM.getOuterHTML','Debugger.getScriptSource'].includes(method))f.restart();return result;};
   const capture=await waitForJob(c.jobs,await webview(c,{action,sessionId:opened.sessionId,scriptId:'1'}));assert.equal(capture.state,'failed');assert.equal(f.forward,false);assert.ok(!(await fs.readdir(capture.dir)).some(file=>file.startsWith('captured.')));
  }finally{await c.close();await f.close();}
 }
});

test('副作用派发后取消仍保留回包并清理新会话，确认卸载立即释放所有权',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-cancel-ack-'));let controller,closeCount=0,unloadCount=0;
 const c=await createContext({workspace:root,allowedRoots:[root],adb:identityAdb,backend:{async call(name,args,signal){
  if(name==='start_frida_session'){controller?.abort();await new Promise((resolve,reject)=>{signal?.addEventListener('abort',()=>reject(new Error('response discarded')),{once:true});setTimeout(resolve,5);});return{structuredContent:{session_id:'owned',device_id:'owned',pid:42,state:'running'}};}
  if(name==='frida_session_status')return{structuredContent:{pid:42,device_id:'owned',state:'running'}};
  if(name==='unload_frida_script'){unloadCount++;controller?.abort();return{structuredContent:{}};}
  if(name==='close_frida_session')closeCount++;return{};
 },async close(){}}});
 try{
  const start=await frida(c,{action:'attach',deviceId:'owned',pid:42});controller=c.jobs.running.get(start.id);const job=await waitForJob(c.jobs,start);assert.equal(job.state,'canceled');assert.equal(closeCount,1);assert.equal(c.sessions.size,0);
  controller=null;await waitForJob(c.jobs,await frida(c,{action:'attach',deviceId:'owned',pid:42}));c.scripts.set('owned',new Set(['script']));c.javaObservers.set('owned',{scriptId:'script',state:'loaded'});
  const unload=await frida(c,{action:'unload',sessionId:'owned',scriptId:'script'});controller=c.jobs.running.get(unload.id);await waitForJob(c.jobs,unload);assert.equal(unloadCount,1);assert.equal(c.scripts.get('owned').size,0);assert.equal(c.javaObservers.size,0);
 }finally{await c.close();}
});

test('WebView forward派发后取消仍按返回端口清理',async()=>{
 const f=await cdpFixture(),controller=new AbortController();let dispatched=false;
 const adb=async(serial,args,signal)=>{const result=await f.adb(serial,args,signal);if(args.includes('--no-rebind')){dispatched=true;controller.abort();if(signal.aborted)throw new Error('lost forward response');}return result;};
 const {WebViews}=await import('../src/core/webview.js'),views=new WebViews(adb);
 try{await assert.rejects(views.open({serial:'owned-device',packageName:'dev.owned.app',pid:42},controller.signal));assert.ok(dispatched);assert.equal(f.forward,false);assert.equal(views.entries.size,0);}finally{await views.close();await f.close();}
});

test('证据图共享进程节点仅表观测归属，进程重启不能合并',async()=>{
 const {indexEvidence}=await import('../src/core/evidence.js');
 const make=(id)=>({processIdentity:id,structuredContent:{normalized_result:{device_id:id.serial,pid:id.pid,session_id:'session',messages:[{script_id:'script',payload:{event:'java-enter',pid:id.pid,sequence:1,invocationId:'call'}}]}}});
 const a=indexEvidence('a',[{file:'result.json',value:make(ownedIdentity())}]),b=indexEvidence('b',[{file:'result.json',value:make({...ownedIdentity(),starttime:'200'})}]);
 assert.notEqual(a.nodes.find(n=>n.kind==='android-process').id,b.nodes.find(n=>n.kind==='android-process').id);assert.ok(a.edges.some(e=>e.relation==='observed-in-process'||e.kind==='observed-in-process'||e.type==='observed-in-process'));
});

test('取消后Frida脚本回滚失败保留诊断、句柄和可执行close入口',async()=>{
 const {artifacts}=await import('../src/actions.js');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-cancel-cleanup-'));let cancel,failUnload=true;
 const c=await createContext({workspace:root,allowedRoots:[root],adb:identityAdb,backend:{async call(name,args){
  if(name==='start_frida_session')return{structuredContent:{session_id:'owned',device_id:'owned',pid:42,state:'running'}};
  if(name==='frida_session_status')return{structuredContent:{pid:42,device_id:'owned',state:'running'}};
  if(name==='load_frida_script'){cancel.abort();return{structuredContent:{normalized_result:{script_id:'pending-script'}}};}
  if(name==='unload_frida_script'&&failUnload)throw new Error('owned unload disconnected');return{structuredContent:{}};
 },async close(){}}});
 try{
  await waitForJob(c.jobs,await frida(c,{action:'attach',deviceId:'owned',pid:42}));
  const started=await frida(c,{action:'runtime',sessionId:'owned'});cancel=c.jobs.running.get(started.id);
  const job=await waitForJob(c.jobs,started);assert.equal(job.state,'canceled');assert.equal(job.cleanupUnconfirmed,true);assert.ok(c.scripts.get('owned').has('pending-script'));
  const step=c.jobs.summary(job).nextSteps[0],diagnostic=JSON.parse((await artifacts(c,step.arguments)).text);assert.equal(diagnostic.scriptId,'pending-script');assert.match(diagnostic.cleanupError,/disconnected/);
  assert.equal((await waitForJob(c.jobs,await frida(c,diagnostic.nextSteps[0].arguments))).state,'succeeded');assert.equal(c.sessions.size,0);
 }finally{failUnload=false;await c.close();}
});

test('取消后WebView转发清理失败可从任务诊断继续close',async()=>{
 const {artifacts}=await import('../src/actions.js');const f=await cdpFixture(),root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-forward-cleanup-'));let cancel;
 const adb=async(serial,args,signal)=>{const result=await f.adb(serial,args,signal);if(args.includes('--no-rebind')){cancel.abort();f.failRemove(true);}return result;};
 const c=await createContext({workspace:root,allowedRoots:[root],adb,disabled:true});
 try{
  const start=await webview(c,{action:'open',serial:'owned-device',pid:42,packageName:'dev.owned.app'});cancel=c.jobs.running.get(start.id);const job=await waitForJob(c.jobs,start);
  assert.equal(job.state,'canceled');assert.equal(job.cleanupUnconfirmed,true);assert.ok(f.forward);
  const diagnostic=JSON.parse((await artifacts(c,c.jobs.summary(job).nextSteps[0].arguments)).text);assert.ok(c.webviews.entries.has(diagnostic.sessionId));
  f.failRemove(false);assert.equal((await waitForJob(c.jobs,await webview(c,diagnostic.nextSteps[0].arguments))).state,'succeeded');assert.equal(f.forward,false);
 }finally{f.failRemove(false);await c.close();await f.close();}
});
