import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {catalogFixture,updateText} from './fixtures/catalog.js';
import {correlateCatalog,catalogRecovery} from '../src/core/catalog-correlation.js';
import {createContext,framework} from '../src/actions.js';
import {waitForJob} from './job-wait.js';
import {buildObservePlan} from '../src/core/observe-plan.js';
import {parseMethodId,runtimeSelector} from '../src/core/method-id.js';

test('Catalog按两个请求ID关联同值正文/Java回执/DOM，顺序反转不靠时间猜测',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-catalog-')),value=catalogFixture();
  [value.records.dom0,value.records.dom1]=[value.records.dom1,value.records.dom0];
  for(const role of ['dom0','dom1']){value.records[role].reference.role=role;value.records[role].artifact.role=role;}
  value.records.network.value.requests.forEach(r=>{r.initiator.frames[0].scriptObserved=true;});
  const result=await correlateCatalog(value,{dir});assert.equal(result.status,'passed',JSON.stringify(result.gaps));assert.equal(result.chain.length,6);assert.equal(result.operations.length,2);
  assert.notEqual(result.operations[0].httpRequestId,result.operations[1].httpRequestId);assert.equal(result.operations[0].stock,result.operations[1].stock);
});

test('Catalog错会话/重启/方法/重复ID/缺返回/DOM嵌套伪造拒绝通过',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-catalog-bad-'));
  const mutations=[
    ['process-identity-mismatch',v=>{v.records.body0.value.processIdentity={...v.records.body0.value.processIdentity,starttime:'200'};}],
    ['webview-session-mismatch',v=>{v.records.body0.value.sessionId='other';}],
    ['body-request-mismatch',v=>{v.records.body0.value.metadata.captureRevision++;}],
    ['http-request-id-ambiguous',v=>{v.records.network.value.requests[1].response.headers['x-request-id']=v.records.network.value.requests[0].response.headers['x-request-id'];}],
    ['java-return-missing-or-duplicate',v=>{v.records.frida.value.structuredContent.normalized_result.messages.pop();}],
    ['java-return-mismatch',v=>{v.records.frida.value.structuredContent.normalized_result.messages[3].payload.outcome='throw';}],
    ['java-capture-incomplete',v=>{v.records.frida.value.structuredContent.normalized_result.messages[1].payload.sequence=9;}],
    ['catalog-source-unsupported',v=>updateText(v,'source',v.records.source.text+'\n// change')],
    ['dom-stock-ambiguous',v=>updateText(v,'dom0',v.records.dom0.text+v.records.dom0.text)],
    ['dom-receipt-missing',v=>updateText(v,'dom0','<script>'+v.records.dom0.text+'</script>')],
    ['dom-receipt-mismatch',v=>updateText(v,'dom0',v.records.dom0.text.replace('7 件','8 件'))],
    ['dex-definition-unverified',v=>{const d=JSON.parse(v.records.dex.text);d.selection.definitionId='a'.repeat(64);updateText(v,'dex',JSON.stringify(d));}]
  ];
  for(const [reason,mutate]of mutations){const value=catalogFixture();mutate(value);const result=await correlateCatalog(value,{dir});assert.equal(result.status,'partial',reason);assert.deepEqual(result.chain,[],reason);assert.ok(result.reasons.includes(reason),reason+':'+result.reasons);}
  const altered=catalogFixture();altered.records.body0.text+=' ';await assert.rejects(correlateCatalog(altered,{dir}),/清单/);
});

test('缺正文仅向当前同代会话建议补读，DOM缺失需要重新复现',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-catalog-gaps-')),value=catalogFixture();delete value.records.body0;delete value.records.dom1;
  const result=await correlateCatalog(value,{dir}),opened=value.records.open.value;
  const context={webviews:{entries:new Map([[opened.sessionId,{owner:{processIdentity:opened.processIdentity},cdp:{closed:false,requests:new Map([['cdp-0',value.records.network.value.requests[0]]])}}]])}};
  const live=catalogRecovery(structuredClone(result),value,context);assert.deepEqual(live.nextSteps,[{tool:'webview',arguments:{action:'body',sessionId:opened.sessionId,requestId:'cdp-0'}}]);
  assert.ok(live.gaps.some(g=>g.code==='dom-receipt-missing'&&g.kind==='recapture'));
  const offline=catalogRecovery(structuredClone(result),value,null);assert.deepEqual(offline.nextSteps,[]);assert.ok(offline.gaps.every(g=>g.kind!=='read-existing'));
  context.webviews.entries.get(opened.sessionId).cdp.closed=true;assert.deepEqual(catalogRecovery(structuredClone(result),value,context).nextSteps,[]);
  context.webviews.entries.get(opened.sessionId).cdp.closed=false;context.webviews.entries.get(opened.sessionId).cdp.requests.set('cdp-0',{...value.records.network.value.requests[0],captureRevision:99});assert.deepEqual(catalogRecovery(structuredClone(result),value,context).nextSteps,[]);
});

test('正式Catalog任务消费角色原件、拒绝重复任务与正文替换',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-catalog-jobs-')),c=await createContext({workspace:root,allowedRoots:[root],disabled:true}),fixture=catalogFixture(),sourceJobs={body:[],dom:[]};
  try{
    for(const [role,record]of Object.entries(fixture.records)){
      const label=role==='frida'?'Frida status':role==='dex'?'原始DEX class':'WebView '+role.replace(/\d+$/,'');
      const j=await waitForJob(c.jobs,await c.jobs.start(label,async(_,dir)=>{if(record.text!==undefined)await fs.writeFile(path.join(dir,record.artifact.artifact),record.text);return record.value;}));
      if(/^(body|dom)/.test(role))sourceJobs[role.replace(/\d+$/,'')].push(j.id);else sourceJobs[role]=j.id;
    }
    const args={action:'correlate',profile:'webview',contract:fixture.contract,scriptId:fixture.scriptId,methodId:fixture.methodId,sourceJobs};
    const j=await waitForJob(c.jobs,await framework(c,args));assert.equal(j.state,'succeeded',j.error);
    await assert.rejects(framework(c,{...args,sourceJobs:{...sourceJobs,body:[sourceJobs.body[0],sourceJobs.body[0]]}}),/重复/);
    const body=await c.jobs.get(sourceJobs.body[0]);await fs.appendFile(path.join(body.dir,'captured.body'),' ');
    const bad=await waitForJob(c.jobs,await framework(c,args));assert.equal(bad.state,'failed');assert.match(bad.error,/SHA/);
  }finally{await c.close();}
});

test('静态计划使用精确原始签名，重复定义/缩窄/截断与构造器不自动选',()=>{
  const input=catalogFixture(),report=JSON.parse(input.records.dex.text),id=input.methodId;
  const good=buildObservePlan(report,[id]);assert.equal(good.partial,false);assert.deepEqual(good.groupTemplate.argumentsTemplate.javaHooks[0].argumentTypes,['int','int','java.lang.String']);assert.deepEqual(good.nextSteps,[]);
  for(const change of [r=>r.methods.push(structuredClone(r.methods[0])),r=>r.classes.push({className:'a.b'}),r=>{r.selection.definitionId='a'.repeat(64);},r=>{r.rawCoverageIncomplete=true;},r=>{r.methods[0].accessFlags=0x400;}]){const r=structuredClone(report);change(r);const plan=buildObservePlan(r,[id]);assert.equal(plan.partial,true);assert.deepEqual(plan.templates,[]);}
  assert.throws(()=>buildObservePlan(report,[id,'a.b.b(IILjava/lang/String;)Ljava/lang/String;']),/重复/);
  const longId='La/b;->b(L'+'x'.repeat(201)+';)V',long=structuredClone(report);long.methods[0]={...long.methods[0],...parseMethodId(longId),runtimeSelector:runtimeSelector(parseMethodId(longId))};assert.equal(buildObservePlan(long,[longId]).partial,true);
});

test('Catalog完整原件仍拒绝缺字段、孤立调用、网络冲突及不可见DOM',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-catalog-strict-'));
  const events=v=>v.records.frida.value.structuredContent.normalized_result.messages;
  for(const mutate of [
    v=>events(v).forEach(m=>delete m.payload.traceId),
    v=>events(v).forEach(m=>delete m.payload.threadId),
    v=>events(v).forEach(m=>{if(m.payload.hookId)m.payload.hookId='unregistered';}),
    v=>{const rows=events(v);rows.push({...rows[1],payload:{...rows[1].payload,invocationId:'orphan',sequence:rows.length+1}});},
    v=>{delete v.records.network.value.requests[0].response.status;delete v.records.body0.value.metadata.response.status;},
    v=>{delete v.records.network.value.requests[0].captureRevision;delete v.records.body0.value.metadata.captureRevision;},
    v=>{v.records.body0.value.metadata.responseTimestamp=123;v.records.body0.value.metadata.redirectsTruncated=true;},
    v=>{v.records.body0.value.metadata.initiator.frames[0].scriptId='other';},
    v=>{delete v.records.network.value.requests[0].redirects;delete v.records.body0.value.metadata.redirects;},
    v=>{events(v)[3].payload.returnValue.kind='void';},
    v=>{events(v)[2].payload.arguments[0].kind='object';},
    v=>updateText(v,'dom0','<noscript>'+v.records.dom0.text+'</noscript>'),
    v=>updateText(v,'dom0','<noscript></template>'+v.records.dom0.text+'</noscript>'),
    v=>updateText(v,'dom0','<textarea></noscript>'+v.records.dom0.text+'</textarea>'),
    v=>{for(const r of Object.values(v.records))if(r.value.processEpoch)r.value.processEpoch='bad:1';},
    v=>{v.records.dex.value.resolution={status:'ambiguous'};}
  ]){const value=catalogFixture();mutate(value);const result=await correlateCatalog(value,{dir});assert.equal(result.status,'partial');assert.deepEqual(result.chain,[]);}
});

test('Catalog拒绝正文角色错配与缺失引用，不能生成指向其他请求的原件引用',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-catalog-reference-'));
  for(const mutate of [v=>{[v.records.body0.artifact.role,v.records.body1.artifact.role]=[v.records.body1.artifact.role,v.records.body0.artifact.role];},v=>{delete v.records.network.reference;},v=>{v.records.body0.artifact.artifact='captured.html';}]){
    const value=catalogFixture();mutate(value);await assert.rejects(correlateCatalog(value,{dir}),/引用角色或文件/);
  }
});
