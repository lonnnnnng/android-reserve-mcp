import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {catalogFixture,digest} from './fixtures/catalog.js';
import {okhttpEvents} from './fixtures/okhttp.js';
import {correlateCatalog,catalogRecovery} from '../src/core/catalog-correlation.js';
import {correlateOkHttp} from '../src/core/okhttp-correlation.js';
import {buildObservePlan} from '../src/core/observe-plan.js';
import {createContext,framework,evidence,dex} from '../src/actions.js';
import {waitForJob} from './job-wait.js';
import {CAPTURE_LIMIT} from '../src/core/correlation-input.js';

test('Catalog缺脚本身份、关闭采集或冲突会话不通过且不生成补读',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-business-identity-'));
  for(const change of [v=>{delete v.records.source.value.metadata.scriptId;v.records.network.value.requests.forEach(r=>delete r.initiator.frames[0].scriptId);},v=>{v.records.network.value.captureClosed=true;},v=>{v.records.network.value.sessionId='other';}]){
    const input=catalogFixture();change(input);delete input.records.body0;
    const open=input.records.open.value;
    const context={webviews:{entries:new Map([[open.sessionId,{owner:{processIdentity:open.processIdentity},cdp:{closed:false,requests:new Map(input.records.network.value.requests.map(r=>[r.requestId,r]))}}]])}};
    const result=catalogRecovery(await correlateCatalog(input,{dir}),input,context);
    assert.equal(result.status,'partial');assert.deepEqual(result.nextSteps,[]);
  }
  const input=catalogFixture();delete input.records.source.value.metadata.scriptId;input.records.network.value.requests.forEach(r=>delete r.initiator.frames[0].scriptId);
  assert.ok((await correlateCatalog(input,{dir})).reasons.includes('source-script-identity-missing'));
});

test('超过Catalog正文角色上限要求重采，不给无法容纳的补读队列',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-business-budget-')),input=catalogFixture(),base=input.records.network.value.requests[0];
  input.records.network.value.requests=Array.from({length:9},(_,i)=>({...base,requestId:'cdp-'+i,response:{status:200,headers:{'x-request-id':'00000000-0000-0000-0000-'+String(101+i).padStart(12,'0')}}}));
  delete input.records.body0;delete input.records.body1;
  const open=input.records.open.value,context={webviews:{entries:new Map([[open.sessionId,{owner:{processIdentity:open.processIdentity},cdp:{closed:false,requests:new Map(input.records.network.value.requests.map(r=>[r.requestId,r]))}}]])}};
  const result=catalogRecovery(await correlateCatalog(input,{dir}),input,context);assert.ok(result.reasons.includes('inventory-request-budget'));assert.deepEqual(result.nextSteps,[]);
});

test('OkHttp拒绝错误Response类与仅长度相同的请求ID',()=>{
  for(const change of [r=>{r[5].arguments[1].className='java.lang.String';},r=>{r[7].arguments[1].value='-'.repeat(36);}]){const rows=okhttpEvents();change(rows);assert.equal(correlateOkHttp(rows).status,'partial');}
});

test('观测计划拒绝不完整摘要、未知定义与方法类归属冲突',()=>{
  const input=catalogFixture(),report=JSON.parse(input.records.dex.text);
  for(const change of [r=>{r.partial=true;},r=>{delete r.resolution;},r=>{r.methods[0].classDefinitionId='d'.repeat(64);}]){const changed=structuredClone(report);change(changed);assert.deepEqual(buildObservePlan(changed,[input.methodId]).templates,[]);}
});

test('DEX正文替换在观测计划中拒绝，旧Catalog摘要明确要求重采',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-dex-integrity-')),context=await createContext({workspace:root,allowedRoots:[root],disabled:true}),input=catalogFixture();
  try{
    const record=input.records.dex,source=await waitForJob(context.jobs,await context.jobs.start('原始DEX class',async(_,dir)=>{await fs.writeFile(path.join(dir,'dex.json'),record.text);return record.value;}));
    for(const extra of [{className:'wrong.Class'},{members:['wrong.apk']},{descriptor:'()V'},{includeSource:false}])await assert.rejects(dex(context,{action:'observe-plan',sourceJobId:source.id,methodIds:[input.methodId],...extra}),/只接受/);
    const changed=JSON.parse(record.text);changed.methods[0].identity.inputSha256='d'.repeat(64);await fs.writeFile(path.join(source.dir,'dex.json'),JSON.stringify(changed));
    const plan=await waitForJob(context.jobs,await dex(context,{action:'observe-plan',sourceJobId:source.id,methodIds:[input.methodId]}));assert.equal(plan.state,'failed');assert.match(plan.error,/SHA/);
    delete record.value.reportSha256;const result=await correlateCatalog(input,{dir:root});assert.ok(result.reasons.includes('dex-report-integrity-missing'));assert.equal(result.status,'partial');
  }finally{await context.close();}
});

test('Catalog移到新工作区重算后所有原件引用可以打开且SHA一致',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-catalog-portable-')),context=await createContext({workspace:path.join(root,'original'),allowedRoots:[root],disabled:true});
  const input=catalogFixture(),file=path.join(root,'capture.json');await fs.writeFile(file,JSON.stringify(input));
  const complete=async(c,p)=>{const job=await waitForJob(c.jobs,await p);assert.equal(job.state,'succeeded',job.error);return {job,result:JSON.parse(await fs.readFile(path.join(job.dir,'result.json')))};};
  try{
    const correlated=await complete(context,framework(context,{action:'correlate',profile:'webview',path:file})),report=await complete(context,evidence(context,{action:'report',sourceJobId:correlated.job.id}));
    const portable=path.join(root,'portable.json');await fs.copyFile(report.result.replayPath,portable);
    const offline=await createContext({workspace:path.join(root,'offline'),allowedRoots:[root],disabled:true});
    try{
      const {job,result}=await complete(offline,framework(offline,{action:'correlate',profile:'webview',path:portable}));assert.equal(result.replay.matchedExpected,true);assert.deepEqual(result.nextSteps,[]);
      for(const operation of result.operations)for(const ref of Object.values(operation.references)){
        assert.equal(ref.jobId,job.id);const bytes=await fs.readFile(path.join(job.dir,ref.artifact));assert.equal(digest(bytes),ref.sha256);
        if(ref.jsonPointer)assert.notEqual(ref.jsonPointer.split('/').slice(1).reduce((v,k)=>v[k],JSON.parse(bytes)),undefined);
      }
    }finally{await offline.close();}
  }finally{await context.close();}
});

test('接近4MiB的合法采集可导出、离线重算与再次导出',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-large-replay-')),context=await createContext({workspace:path.join(root,'work'),allowedRoots:[root],disabled:true});
  try{
    const file=path.join(root,'large.json'),input={events:okhttpEvents(),padding:''};input.padding='x'.repeat(CAPTURE_LIMIT-Buffer.byteLength(JSON.stringify(input))-16);await fs.writeFile(file,JSON.stringify(input));
    const complete=async p=>{const job=await waitForJob(context.jobs,await p);assert.equal(job.state,'succeeded',job.error);return {job,result:JSON.parse(await fs.readFile(path.join(job.dir,'result.json')))};};
    const linked=await complete(framework(context,{action:'correlate',profile:'okhttp',path:file})),report=await complete(evidence(context,{action:'report',sourceJobId:linked.job.id}));
    assert.ok((await fs.stat(report.result.replayPath)).size>CAPTURE_LIMIT);
    const replay=await complete(framework(context,{action:'correlate',profile:'okhttp',path:report.result.replayPath}));assert.equal(replay.result.replay.matchedExpected,true);
    await complete(evidence(context,{action:'report',sourceJobId:replay.job.id}));
  }finally{await context.close();}
});
