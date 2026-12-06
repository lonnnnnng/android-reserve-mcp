import { ownedIdentity } from './fixtures/process-identity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createContext,framework } from '../src/actions.js';
import { waitForJob } from './job-wait.js';
import { webviewCausalFixture } from './fixtures/webview-causal.js';
import { parseRnLogcatCapture,correlateRnNativeFabricCausal } from '../src/core/rn-cdp.js';
import { correlateKmpCausal } from '../src/core/kmp-correlation.js';

export function kmpEvents(){
  let sequence=0;const method=id=>id==='submit'?'owned.App.submit(owned.Order):void':id==='rendered'?'owned.App.rendered(owned.Order,int):void':'owned.State.resume(java.lang.Object):java.lang.Object';const hooks=['submit','resume','rendered'].map(id=>({id,methodKey:method(id)})),rows=[];
  const push=row=>rows.push({traceId:'trace-owned',pid:42,sequence:++sequence,...row});push({event:'java-group-ready',hooks});
  for(const [index,hookId,values,extra,result] of [[1,'submit',[{className:'owned.Order'}],{correlation:{state:'request',requestId:'call-1',objectId:'order-1',group:'order'}},null],[2,'resume',[{value:1250}],{receiverIdentity:{objectId:'continuation-1',association:'jni-object-identity-history'}},null],[3,'resume',[{value:200}],{receiverIdentity:{objectId:'continuation-1',association:'jni-object-identity-history'}},2300],[4,'rendered',[{className:'owned.Order'},{value:2300}],{correlation:{state:'reply-attempt',requestThreadId:42,requestId:'call-1',objectId:'order-1',group:'order',association:'jni-isSameObject'}},null]]){
    const frame={hookId,invocationId:'call-'+index,parentInvocationId:null,methodKey:method(hookId),threadId:42};push({...frame,event:'java-enter',arguments:values,...extra});push({...frame,event:'java-exit',outcome:'return',returnValue:{value:result},...(hookId==='rendered'?{correlation:{...extra.correlation,state:'reply-returned'}}:{})});
  }return rows;
}

test('WebView多个任务直连保存角色原件并拒绝正文篡改、重复角色、错误label',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-job-input-')),c=await createContext({allowedRoots:[root],workspace:root,disabled:true});
  const fixture=webviewCausalFixture(),jobs={};
  const add=async(role,label,value,file,text)=>{jobs[role]=await waitForJob(c.jobs,await c.jobs.start(label,async(_,dir)=>{if(file){await fs.writeFile(path.join(dir,file),text);value={...value,artifact:file,kind:file.endsWith('.js')?'js':'html',bytes:Buffer.byteLength(text)};}return value;}));return jobs[role].id;};
  try{
    const sourceJobs={open:await add('open','WebView open',fixture.web.opened),source:await add('source','WebView source',fixture.web.source,'captured.js',fixture.web.sourceText),network:await add('network','WebView network',fixture.web.network),frida:await add('frida','Frida status',fixture.frida.status),dom:[]};
    for(const [i,row]of fixture.web.domSnapshots.entries())sourceJobs.dom.push(await add('dom'+i,'WebView dom',row.capture,'captured.html',row.html));
    const args={action:'correlate',profile:'webview',contract:'webview-owned-v1',scriptId:fixture.frida.scriptId,sourceJobs};
    const job=await waitForJob(c.jobs,await framework(c,args)),result=JSON.parse(await fs.readFile(path.join(job.dir,'result.json')));assert.equal(result.status,'passed',JSON.stringify(result));assert.equal(result.source.artifacts.length,9);
    await assert.rejects(framework(c,{...args,sourceJobs:{...sourceJobs,network:sourceJobs.source}}),/重复/);
    await assert.rejects(framework(c,{...args,sourceJobs:{...sourceJobs,network:sourceJobs.dom[0],dom:[sourceJobs.network,sourceJobs.dom[1]]}}),/WebView network/);
    await fs.appendFile(path.join(jobs.source.dir,'captured.js'),'altered');const bad=await waitForJob(c.jobs,await framework(c,args));assert.equal(bad.state,'failed');assert.match(bad.error,/SHA/);
    await fs.writeFile(path.join(jobs.source.dir,'captured.js'),fixture.web.sourceText);
    let release;const gate=new Promise(resolve=>{release=resolve;});await c.jobs.start('hold1',async()=>{await gate;return{};});await c.jobs.start('hold2',async()=>{await gate;return{};});
    const pending=await framework(c,args);
    try{await fs.rename(path.join(jobs.source.dir,'captured.js'),path.join(jobs.source.dir,'original.js'));await fs.writeFile(path.join(jobs.source.dir,'captured.js'),fixture.web.sourceText);}finally{release();}
    const replaced=await waitForJob(c.jobs,pending);assert.equal(replaced.state,'failed');assert.match(replaced.error,/排队期间改变/);
    for(const role of ['source','network']){const file=path.join(jobs[role].dir,'result.json'),data=JSON.parse(await fs.readFile(file));data.padding='x'.repeat(2200000);await fs.writeFile(file,JSON.stringify(data));}
    const overBudget=await waitForJob(c.jobs,await framework(c,args));assert.equal(overBudget.state,'failed');assert.match(overBudget.error,/4MiB/);
  }finally{await c.close();}
});

test('输入排队期间原路径或普通文件被替换会拒绝，任务ID不接受伪造',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-pinned-')),c=await createContext({workspace:root,allowedRoots:[root],disabled:true});let release;
 try{
  const file=path.join(root,'capture.json'),replacement=path.join(root,'replacement.json'),link=path.join(root,'link.json');await fs.writeFile(file,'[]');await fs.writeFile(replacement,'[]');await fs.symlink(file,link);
  const gate=new Promise(resolve=>{release=resolve;});await c.jobs.start('hold1',async()=>{await gate;return{};});await c.jobs.start('hold2',async()=>{await gate;return{};});
  const pending=await framework(c,{action:'correlate',profile:'compose',path:link});await fs.rename(link,path.join(root,'old-link'));await fs.symlink(replacement,link);release();
  const result=await waitForJob(c.jobs,pending);assert.equal(result.state,'failed');assert.match(result.error,/排队期间改变/);
  const job=await waitForJob(c.jobs,await c.jobs.start('Frida status',async()=>({})));const jobFile=path.join(job.dir,'job.json'),data=JSON.parse(await fs.readFile(jobFile));data.id='11111111-1111-4111-8111-111111111111';await fs.writeFile(jobFile,JSON.stringify(data));c.jobs.records.delete(job.id);
  await assert.rejects(framework(c,{action:'correlate',profile:'compose',sourceJobId:job.id,scriptId:'script'}),/ID一致/);
 }finally{release?.();await c.close();}
});

test('RN原始logcat保留行号并核对PID/tag、截断、重复与未知操作',async()=>{
  const id='rn-operation-123',messages=[['ReactNativeJS','RN_CHAIN_STAGE jsi-call '+id],['RNReserveCausal','native-marker=RN_NATIVE_MARKER:'+id],['ReactNativeJS','RN_CHAIN_STAGE native-echo '+id],['RNReserveFabric','fabric-operation='+id+' view=9'],['ReactNativeJS','RN_CHAIN_STAGE fabric-ack '+id],['ReactNativeJS','RN_CHAIN_STAGE render-commit '+id+' sequence=1']];
  const value={serial:'owned',code:0,truncated:false,timedOut:false,canceled:false,capture:{profile:'rn-owned-v2',packageName:'com.facebook.react.uiapp',format:'threadtime',pid:42},stdout:messages.map(([tag,text])=>'12-05 13:10:00.100 42 44 I '+tag+': '+text).join('\n')};
  const parsed=parseRnLogcatCapture(value,{operationId:id,captureId:'capture-owned'});assert.ok(parsed.reasons.includes('logcat-buffer-ownership-unverified'));assert.equal(correlateRnNativeFabricCausal(parsed).status,'passed');assert.equal(parsed.events[5].sequence,6);
  assert.deepEqual(parseRnLogcatCapture({...value,stdout:value.stdout+'\n12-05 13:10:00.100 42 44 I ReactNativeJS: RN_CHAIN_STAGE jsi-call rn-operation-1234'},{operationId:id,captureId:'capture-owned'}).reasons,parsed.reasons);
  assert.throws(()=>parseRnLogcatCapture({...value,capture:{...value.capture,packageName:'wrong'}},{operationId:id,captureId:'capture-owned'}),/固定格式/);
  for(const [reason,mutate] of [['logcat-capture-incomplete',d=>{d.truncated=true;}],['logcat-pid-or-tag',d=>{d.stdout=d.stdout.replace('42 44','99 44');}],['logcat-pid-or-tag',d=>{d.stdout=d.stdout.replace('RNReserveFabric:','WrongTag:');}]]){const data=structuredClone(value);mutate(data);assert.ok(parseRnLogcatCapture(data,{operationId:id,captureId:'capture-owned'}).reasons.includes(reason));}
  assert.equal(correlateRnNativeFabricCausal(parseRnLogcatCapture({...value,stdout:value.stdout+'\n'+value.stdout},{operationId:id,captureId:'capture-owned'})).status,'partial');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rn-job-input-')),c=await createContext({workspace:root,allowedRoots:[root],disabled:true});
  try{for(const truncated of [false,true]){const source=await waitForJob(c.jobs,await c.jobs.start('ADB logcat',async()=>({...value,truncated})));const job=await waitForJob(c.jobs,await framework(c,{action:'correlate',profile:'react-native',sourceJobId:source.id,operationId:id}));assert.equal(job.state,'partial',job.error);if(truncated)assert.deepEqual(JSON.parse(await fs.readFile(path.join(job.dir,'result.json'))).chain,[]);}}finally{await c.close();}
});

test('KMP只输出两种对象身份边，缺失正常返回或错误continuation均降级',async()=>{
  const input=kmpEvents();assert.equal(correlateKmpCausal(input).status,'passed');assert.equal(correlateKmpCausal(input).chain.length,2);
  for(const mutate of [r=>r.pop(),r=>{r[5].receiverIdentity.objectId='different';},r=>{r[8].correlation.objectId='wrong';},r=>{r[3].arguments[0].value=1249;},r=>{r[4].outcome='throw';},r=>{r[2].methodKey='other';},r=>{r[5].sequence++;}]){const rows=structuredClone(input);mutate(rows);assert.equal(correlateKmpCausal(rows).status,'partial');}
  for(const mutate of [r=>{r[0].hooks={};},r=>{r[1].arguments=[];},r=>{r[6].returnValue.truncated=true;},r=>{r[7].correlation.requestThreadId=9;},r=>{for(const row of r)if(row.correlation)row.correlation.objectId='continuation-1';},r=>{r.push({...r[0],sequence:r.length+1});},r=>{const end=r.splice(2,1)[0];r.push(end);r.forEach((row,i)=>row.sequence=i+1);}]){const rows=structuredClone(input);mutate(rows);assert.equal(correlateKmpCausal(rows).status,'partial');}
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'kmp-job-input-')),c=await createContext({workspace:root,allowedRoots:[root],disabled:true});
  try{const value={processIdentity:ownedIdentity(),structuredContent:{operation:'frida_session_status',parameters:{session_id:'session-owned'},normalized_result:{session_id:'session-owned',pid:42,device_id:'owned',messages_truncated:false,messages:input.map(payload=>({script_id:'script-owned',type:'send',payload}))}}};const source=await waitForJob(c.jobs,await c.jobs.start('Frida status',async()=>value));const job=await waitForJob(c.jobs,await framework(c,{action:'correlate',profile:'kmp',sourceJobId:source.id,scriptId:'script-owned'}));assert.equal(job.state,'succeeded',job.error);}finally{await c.close();}
});
