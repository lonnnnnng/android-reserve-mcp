import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {correlateOkHttp} from '../src/core/okhttp-correlation.js';
import {createContext,framework,evidence} from '../src/actions.js';
import {waitForJob} from './job-wait.js';
import {ownedIdentity} from './fixtures/process-identity.js';
import {replayDigest,replayExpected} from '../src/core/replay.js';
import {fridaCapture,captureHash} from '../src/core/correlation-input.js';

import {okhttpEvents} from './fixtures/okhttp.js';

test('OkHttp同Call跨线程关联200/503/连接失败及回调内业务方法',()=>{
  const result=correlateOkHttp(okhttpEvents());assert.equal(result.status,'passed',JSON.stringify(result));assert.equal(result.chain.length,6);assert.deepEqual(result.operations.map(o=>o.kind),['success','http-error','transport-error']);
});
test('OkHttp拒绝错对象/线程/父调用/重复回调/丢失返回及预算截断',()=>{
  for(const mutate of [r=>{r[5].correlation.objectId='wrong';},r=>{r[5].threadId=1;},r=>{r[7].parentInvocationId='other';},r=>{r[9].correlation.state='reply-threw';},r=>{r[8].outcome='throw';},r=>{r[2].sequence=12;},r=>r.splice(8,1),r=>{r[7].arguments[2].truncated=true;},r=>r.push({...r[5],sequence:r.length+1})]){
    const events=okhttpEvents();mutate(events);const result=correlateOkHttp(events);assert.equal(result.status,'partial');assert.deepEqual(result.chain,[]);
  }
});
test('OkHttp来源任务报告导出并在新工作区离线重算，篡改输入拒绝',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-okhttp-report-')),c=await createContext({workspace:path.join(root,'work'),allowedRoots:[root],disabled:true}),scriptId='00000000-0000-0000-0000-000000000011';
  const complete=async p=>{const job=await waitForJob(c.jobs,await p);assert.ok(['succeeded','partial'].includes(job.state),job.error);return {job,value:JSON.parse(await fs.readFile(path.join(job.dir,'result.json')))};};
  try{
    const value={processIdentity:{...ownedIdentity(),packageName:'dev.androidreserve.network',cmdline:'dev.androidreserve.network'},structuredContent:{operation:'frida_session_status',parameters:{session_id:'session-owned'},normalized_result:{session_id:'session-owned',pid:42,device_id:'owned',messages_truncated:false,messages:okhttpEvents().map(payload=>({script_id:scriptId,type:'send',payload}))}}};
    const source=await complete(c.jobs.start('Frida status',async()=>value));
    const linked=await complete(framework(c,{action:'correlate',profile:'okhttp',sourceJobId:source.job.id,scriptId}));assert.equal(linked.value.status,'passed');
    for(const op of linked.value.operations)for(const ref of Object.values(op.references)){assert.equal(ref.jobId,linked.job.id);assert.equal(ref.originJobId,source.job.id);}
    const foreign=structuredClone(value);foreign.processIdentity.packageName='dev.owned.app';foreign.processIdentity.cmdline='dev.owned.app';
    const foreignSource=await complete(c.jobs.start('Frida status',async()=>foreign));
    const rejected=await complete(framework(c,{action:'correlate',profile:'okhttp',sourceJobId:foreignSource.job.id,scriptId}));assert.equal(rejected.value.status,'partial');assert.ok(rejected.value.reasons.includes('okhttp-target-package-mismatch'));
    const report=await complete(evidence(c,{action:'report',sourceJobId:linked.job.id}));const copied=path.join(root,'portable.json');await fs.copyFile(report.value.replayPath,copied);
    const markdown=await fs.readFile(path.join(report.job.dir,'report.md'),'utf8');assert.match(markdown,/503/);assert.match(markdown,/java.net.ConnectException/);assert.match(markdown,/transport-error/);
    const second=await createContext({workspace:path.join(root,'offline'),allowedRoots:[root],disabled:true});let replay;
    try{const job=await waitForJob(second.jobs,await framework(second,{action:'correlate',profile:'okhttp',path:copied}));assert.equal(job.state,'succeeded',job.error);replay={job,value:JSON.parse(await fs.readFile(path.join(job.dir,'result.json')))};assert.equal(replay.value.replay.matchedExpected,true);
      const exported=await waitForJob(second.jobs,await evidence(second,{action:'report',sourceJobId:job.id}));assert.equal(exported.state,'succeeded',exported.error);const original=JSON.parse(await fs.readFile(copied)),next=JSON.parse(await fs.readFile(path.join(exported.dir,'replay.json')));assert.deepEqual(next.origin,original.origin);assert.deepEqual(next.originalInput,original.originalInput);assert.equal(next.exports.length,2);
      for(const op of replay.value.operations)for(const ref of Object.values(op.references)){
        assert.equal(ref.jobId,job.id);const owner=await second.jobs.get(ref.jobId),bytes=await fs.readFile(await second.paths.artifact(owner.dir,ref.artifact));assert.equal(captureHash(bytes),ref.sha256);
        const pointed=ref.jsonPointer.split('/').slice(1).reduce((value,key)=>value[key],JSON.parse(bytes));assert.ok(pointed?.event);assert.ok(!ref.jsonPointer.includes('undefined'));
      }
    }finally{await second.close();}
    const mismatch=JSON.parse(await fs.readFile(copied));mismatch.expected.status='partial';mismatch.bundleSha256=replayDigest(mismatch);const mismatchFile=path.join(root,'mismatch.json');await fs.writeFile(mismatchFile,JSON.stringify(mismatch));
    const changed=await complete(framework(c,{action:'correlate',profile:'okhttp',path:mismatchFile}));assert.equal(changed.value.status,'partial');assert.equal(changed.value.replay.matchedExpected,false);
    const refused=await waitForJob(c.jobs,await evidence(c,{action:'report',sourceJobId:changed.job.id}));assert.equal(refused.state,'failed');assert.match(refused.error,/不匹配/);
    const data=JSON.parse(await fs.readFile(copied));data.payload.structuredContent.normalized_result.messages[1].payload.threadId=99;await fs.writeFile(copied,JSON.stringify(data));
    const bad=await waitForJob(c.jobs,await framework(c,{action:'correlate',profile:'okhttp',path:copied}));assert.equal(bad.state,'failed');assert.match(bad.error,/哈希/);
    const mixed=path.join(root,'mixed.json');await fs.writeFile(mixed,JSON.stringify({...value,events:okhttpEvents()}));
    const mixedLinked=await complete(framework(c,{action:'correlate',profile:'okhttp',path:mixed})),mixedReport=await complete(evidence(c,{action:'report',sourceJobId:mixedLinked.job.id}));
    const mixedReplay=await complete(framework(c,{action:'correlate',profile:'okhttp',path:mixedReport.value.replayPath}));assert.equal(mixedReplay.value.replay.matchedExpected,true);assert.equal(mixedReplay.value.status,'passed');
  }finally{await c.close();}
});

test('Java缺身份/返回/回调参数及孤立诊断不能通过，过滤消息保留正确原索引',()=>{
  for(const mutate of [
    r=>r.forEach(e=>delete e.traceId),r=>r.forEach(e=>delete e.threadId),r=>r.forEach(e=>delete e.returnValue),
    r=>{r[9].correlation.requestThreadId=999;},r=>{r[23].arguments.pop();},r=>{r[25].arguments[2].value='java.net.SocketTimeoutException';},
    r=>r.push({...r[9],invocationId:'orphan',sequence:r.length+1}),r=>r.push({event:'java-cleanup-error',traceId:r[0].traceId,pid:42,sequence:r.length+1}),
    r=>{r.push({...r[5],correlation:{...r[5].correlation,requestId:'unknown'},sequence:r.length+1});}
    ,r=>{for(const i of [2,5,9])r[i].correlation.objectId=1;},r=>{r[7].arguments[1].value=[r[7].arguments[1].value];},r=>{r[7].arguments[0].kind='object';}
  ]){const rows=okhttpEvents();mutate(rows);assert.equal(correlateOkHttp(rows).status,'partial');}
  const value={processIdentity:ownedIdentity(),structuredContent:{operation:'frida_session_status',parameters:{session_id:'s'},normalized_result:{session_id:'s',pid:42,device_id:'owned',messages_truncated:false,messages:[{script_id:'a',type:'log',payload:{}},{script_id:'a',type:'send',payload:{event:'one',pid:42}},{script_id:'a',type:'send',payload:{event:'two',pid:42}}]}}};
  assert.deepEqual(fridaCapture(value,'a').source.messageIndices,[1,2]);
});

test('离线期望同时保留业务状态与结果，Java装箱String保持可核验',()=>{
  const original=okhttpEvents(),changed=okhttpEvents();changed[7].arguments[0].value=201;
  assert.notDeepEqual(replayExpected(correlateOkHttp(original)),replayExpected(correlateOkHttp(changed)));
  original[7].arguments[1]={kind:'object',className:'java.lang.String',value:original[7].arguments[1].value};assert.equal(correlateOkHttp(original).status,'passed');
});
