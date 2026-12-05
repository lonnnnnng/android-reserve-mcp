import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { webviewCausalFixture,inventoryCausalFixture } from './fixtures/webview-causal.js';
import { correlateWebviewCausal } from '../src/core/webview-correlation.js';
import { createContext, framework } from '../src/actions.js';
import { waitForJob } from './job-wait.js';
import { createHash } from 'node:crypto';

test('第二套库存业务允许重叠与逆序回执，批准和拒绝均按ID关联',()=>{
 const sample=inventoryCausalFixture(),result=correlateWebviewCausal(sample);assert.equal(result.status,'passed',JSON.stringify(result.reasons));assert.equal(result.chain.length,8);assert.deepEqual(result.operations.map(row=>row.result),[[41,1,4],[52,0,2]]);
 for(const mutate of [
  d=>{d.contract='webview-owned-v1';},d=>{d.web.network.requests[2].url=d.web.network.requests[2].url.replace('sku=52','sku=41');},
  d=>{[d.web.network.requests[2],d.web.network.requests[3]]=[d.web.network.requests[3],d.web.network.requests[2]];},
  d=>{d.web.network.requests.pop();},d=>{d.web.network.requests.push(d.web.network.requests[2]);},
  d=>{const m=d.frida.status.structuredContent.normalized_result.messages;m[5].payload.receiverIdentity.objectId='unrelated';},
  d=>{const h=d.web.domSnapshots[0];h.html=h.html.replace('RESERVED:101:52:0:2','RESERVED:101:52:1:2');h.capture.sha256=createHash('sha256').update(h.html).digest('hex');},
  d=>{d.web.sourceText+=';';d.web.source.sha256=createHash('sha256').update(d.web.sourceText).digest('hex');}
  ,d=>{d.web.network.requests=[...d.web.network.requests.slice(2),...d.web.network.requests.slice(0,2)];}
  ,d=>{const row=d.web.domSnapshots[0];row.html='<template>'+row.html+'</template>';row.capture.sha256=createHash('sha256').update(row.html).digest('hex');}
  ,d=>{const row=d.web.domSnapshots[0];row.html=row.html.replace('data-decision="0"','data-decision="1" data-decision="0"');row.capture.sha256=createHash('sha256').update(row.html).digest('hex');}
  ,d=>{d.frida.status.structuredContent.normalized_result.messages[1].payload.arguments[1]=null;}
  ,d=>{d.frida.status.structuredContent.normalized_result.messages[1].payload.arguments={0:{value:100},1:{value:41},2:{value:3}};}
 ]){const input=inventoryCausalFixture();mutate(input);const actual=correlateWebviewCausal(input);assert.equal(actual.status,'partial',mutate.toString());assert.deepEqual(actual.chain,[]);}
});

test('自有WebView操作ID串联两个异步调用及各自DOM回执，正式入口保存原始快照',async()=>{
  const input=webviewCausalFixture(),result=correlateWebviewCausal(input);
  assert.equal(result.status,'passed',JSON.stringify(result.reasons));assert.equal(result.chain.length,8);
  assert.equal(result.operations[0].input,17);assert.equal(result.operations[0].result,54);
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'web-causal-')),context=await createContext({workspace:root,allowedRoots:[root],disabled:true});
  try {
    const file=path.join(root,'capture.json');await fs.writeFile(file,JSON.stringify(input));
    const job=await waitForJob(context.jobs,await framework(context,{action:'correlate',profile:'webview',path:file}));assert.equal(job.state,'succeeded',job.error);
    assert.equal(JSON.parse(await fs.readFile(path.join(job.dir,'result.json'))).status,'passed');
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(job.dir,'correlation-input.json'))),input);
  }finally{await context.close();}
});

test('WebView缺阶段、错误操作/会话/脚本、重复、异常、截断或篡改源码一律partial',()=>{
  for(const mutate of [
    d=>{d.web.network.requests.pop();},d=>{d.web.network.requests.push(d.web.network.requests[0]);},
    d=>{d.web.network.requests[1].url=d.web.network.requests[1].url.replace('id=100','id=101');},
    d=>{d.web.network.requests[1].initiator.frames[0].scriptId='other';},
    d=>{d.web.network.requests[1].initiator.frames[0].functionName='unrelated';},
    d=>{d.web.network.requests[1].finished=false;},d=>{d.web.network.requests[1].failure={errorText:'failed'};},
    d=>{d.web.network.requests[1].timestamp=0;},d=>{d.web.network.requests[1].method='POST';},
    d=>{d.web.network.requests[1].finished='true';},d=>{d.web.network.requests[1].redirects.push({url:'other'});},
    d=>{d.web.domSnapshots[0]=null;},d=>{d.web.domSnapshots[0].html='<!-- data-operation="100" data-result="54" DONE:100:54 --><body><pre id="status">READY</pre></body>';d.web.domSnapshots[0].capture.sha256=createHash('sha256').update(d.web.domSnapshots[0].html).digest('hex');},
    d=>{d.web.sourceText+=';';},d=>{d.web.source.processEpoch='other';},d=>{d.web.network.partial=true;},
    d=>{d.web.domSnapshots[1].html=d.web.domSnapshots[0].html;},d=>{d.frida.scriptId='other';},
    d=>{d.frida.status.structuredContent.normalized_result.pid=55;},
    d=>{d.frida.status.structuredContent.normalized_result.messages_truncated=true;},
    d=>{d.frida.status.structuredContent.normalized_result.messages[1].payload_truncated=true;},
    d=>{d.frida.status.structuredContent.normalized_result.messages[2].payload.outcome='throw';},
    d=>{d.frida.status.structuredContent.normalized_result.messages[3].payload.receiverIdentity.objectId='other';},
    d=>{d.frida.status.structuredContent.normalized_result.messages[3].payload.arguments[0].value=101;},
    d=>{d.frida.status.structuredContent.normalized_result.messages[3].payload.sequence++;},
    d=>{d.frida.status.structuredContent.normalized_result.messages.push(null);}
    ,d=>{delete d.frida.sessionId;delete d.frida.status.structuredContent.parameters.session_id;delete d.frida.status.structuredContent.normalized_result.session_id;}
    ,d=>{d.frida.status.structuredContent.normalized_result.messages[1].payload.invocationId='';}
    ,d=>{d.frida.status.structuredContent.normalized_result.messages[1].payload.observationFailed=true;}
    ,d=>{d.frida.status.structuredContent.normalized_result.messages[1].payload.event={toString:null};}
    ,d=>{for(const row of d.frida.status.structuredContent.normalized_result.messages)if(row.payload.receiverIdentity)row.payload.receiverIdentity.objectId=1;}
  ]) {const input=webviewCausalFixture();mutate(input);const result=correlateWebviewCausal(input);assert.equal(result.status,'partial',mutate.toString());assert.deepEqual(result.chain,[]);}
  assert.equal(correlateWebviewCausal(null).status,'partial');
});
