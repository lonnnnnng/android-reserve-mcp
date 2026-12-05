import { sameProcess, validProcessIdentity } from './process-identity.js';
import { createHash } from 'node:crypto';

export const OWNED_WEBVIEW_SOURCE_SHA256 = 'cb77b5a4f65147af69e66bb04d1174599323665184044bd94f0e85d39379da61';
const origin = 'https://owned-fixture.invalid';
const defaultMethods = { submit: 'dev.androidreserve.fixture.MainActivity$OwnedBridge.submit(int,int):void', complete: 'dev.androidreserve.fixture.MainActivity$OwnedBridge.complete(int,int):void' };

export function correlateWebviewCausal(value) {
  const inventory=value?.contract==='webview-owned-inventory-v1';
  const contract=inventory?'webview-owned-inventory-v1':'webview-owned-v1';
  const sourceHash=inventory?'fea6d212d99b2f5bd28f01ea944c9c9064d879400c855b3196f5a502680f9fb9':OWNED_WEBVIEW_SOURCE_SHA256;
  const methods=inventory?{submit:'dev.androidreserve.fixture.MainActivity$OwnedBridge.submitReservation(int,int,int):void',complete:'dev.androidreserve.fixture.MainActivity$OwnedBridge.settleReservation(int,int,int,int):void'}:defaultMethods;
  const reasons=[],chain=[],operations=[];
  const validId=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9:._-]{0,255}$/.test(value);
  const fail=reason=>{if(!reasons.includes(reason))reasons.push(reason);};
  const finish=()=>({status:reasons.length?'partial':'passed',partial:!!reasons.length,contract,reasons,operations,chain:reasons.length?[]:chain,limitation:'仅验证固定自有JS源码与显式operationId协议；CDP与Frida不比较跨时钟时间，输入来源不作认证'});
  const web=value?.web,frida=value?.frida,network=web?.network,source=web?.source,opened=web?.opened;
  const observation=frida?.status?.structuredContent?.normalized_result,record=frida?.status?.structuredContent;
  if(!['webview-owned-v1','webview-owned-inventory-v1'].includes(value?.contract)||!network||!source||!opened||!observation||!Array.isArray(network.requests)||!Array.isArray(observation.messages)||!Array.isArray(web.domSnapshots)) {fail('capture-structure');return finish();}
  if(network.requests.length>100||observation.messages.length>4000||web.domSnapshots.length!==(inventory?1:2)){fail('capture-budget-or-round-count');return finish();}
  if(web.domSnapshots.some(row=>!row||typeof row!=='object'||!row.capture)){fail('invalid-dom-snapshot');return finish();}
  if (!validProcessIdentity(opened.processIdentity) || [network, source, ...web.domSnapshots.map(row=>row.capture)].some(row=>!sameProcess(opened.processIdentity,row.processIdentity)) || !sameProcess(opened.processIdentity,frida.status.processIdentity)) fail('cross-tool-process-identity-unverified-or-mismatch');
  if (validProcessIdentity(opened.processIdentity) && (opened.processEpoch !== opened.processIdentity.bootId + ':' + opened.processIdentity.starttime || opened.pid !== opened.processIdentity.pid || network.serial !== opened.processIdentity.serial)) fail('process-identity-fields-mismatch');
  const sameScope=row=>row?.sessionId===opened.sessionId&&row?.processEpoch===opened.processEpoch&&row?.pid===opened.pid&&row?.serial===network.serial;
  if(!validId(opened.sessionId)||!validId(opened.processEpoch)||!validId(network.serial)||!Number.isSafeInteger(opened.pid)||opened.pid<1||!validId(opened.target?.id)||opened.target.url!==origin+'/')fail('webview-identity');
  if(!sameScope(network)||!sameScope(source)||web.domSnapshots.some(row=>!sameScope(row.capture)))fail('mixed-webview-session');
  if(network.partial!==false||network.captureClosed||source.partial!==false||web.domSnapshots.some(row=>row.capture?.partial!==false))fail('webview-capture-incomplete');
  if(typeof web.sourceText!=='string'||Buffer.byteLength(web.sourceText)>32000||createHash('sha256').update(web.sourceText).digest('hex')!==sourceHash||source.sha256!==sourceHash||source.metadata?.url!==origin+'/main.js'||!source.metadata?.scriptId)fail('unknown-fixture-source');
  if(!validId(frida.sessionId)||record.operation!=='frida_session_status'||record.parameters?.session_id!==frida.sessionId||observation.session_id!==frida.sessionId||observation.pid!==opened.pid||observation.device_id!==network.serial||!validId(frida.scriptId))fail('frida-process-or-session');
  if(observation.messages_truncated!==false||record.partial||observation.partial||frida.status.isError)fail('frida-capture-incomplete');
  if(observation.messages.some(row=>!row||typeof row!=='object')){fail('invalid-message');return finish();}
  const messages=observation.messages.filter(row=>row.script_id===frida.scriptId),events=messages.map(row=>row.payload);
  if(!events.length||messages.some(row=>row.type!=='send'||!row.payload||Object.entries(row).some(([key,v])=>(key==='partial'||key==='truncated'||key.endsWith('_truncated'))&&v!==false))){fail('frida-message-incomplete');return finish();}
  const traceId=events[0].traceId,enters=new Map(),exits=new Map();
  for(const [index,row] of events.entries()) {
    if(typeof row!=='object'||typeof row.event!=='string'){fail('invalid-event');continue;}
    if(!validId(traceId)||row.traceId!==traceId||row.pid!==opened.pid||row.sequence!==index+1)fail('event-identity-or-sequence');
    if(row.partial||row.observationFailed||/error|timeout|budget|identity-history-lost/.test(row.event))fail('event-incomplete');
    if(row.event==='java-enter'||row.event==='java-exit') {
      const calls=row.event==='java-enter'?enters:exits;
      if(!validId(row.invocationId)||calls.has(row.invocationId)||!['submit','complete'].includes(row.hookId)||row.methodKey!==methods[row.hookId]||row.parentInvocationId!==null||!Number.isSafeInteger(row.threadId)||row.threadId<1)fail('call-frame');
      calls.set(row.invocationId,row);
    }
  }
  if(events.filter(row=>row.event==='java-group-ready').length!==1||enters.size!==4||exits.size!==4)fail('call-count');
  const ready=events[0];
  if(ready.event!=='java-group-ready'||!Array.isArray(ready.hooks)||ready.hooks.length!==2||Object.entries(methods).some(([hook,method])=>ready.hooks.filter(row=>row?.id===hook&&row.methodKey===method).length!==1))fail('observer-ready-contract');
  for(const [id,enter] of enters) {
    const exit=exits.get(id);
    if(!exit||exit.outcome!=='return'||exit.parentInvocationId!==enter.parentInvocationId||exit.sequence<=enter.sequence||exit.hookId!==enter.hookId||exit.methodKey!==enter.methodKey||exit.threadId!==enter.threadId)fail('call-return');
    if(!Array.isArray(enter.arguments)||enter.arguments.length!==(inventory?(enter.hookId==='submit'?3:4):2)||enter.arguments.some(arg=>!Number.isSafeInteger(arg?.value)||arg.truncated))fail('call-arguments');
  }
  const requests=[];
  for(const row of network.requests) {
    let url;try{url=new URL(row?.url);}catch{fail('invalid-request');continue;}
    if(url.origin!==origin||url.pathname!=='/api.json')continue;
    const phase=url.searchParams.get('phase'),id=url.searchParams.get('id');
    const fields=inventory?(phase==='begin'?['sku','qty']:['sku','decision','remaining']):['value'];
    if(!['begin','ack'].includes(phase)||!/^\d{1,9}$/.test(id||'')||url.searchParams.getAll('id').length!==1||url.searchParams.getAll('phase').length!==1||fields.some(field=>!/^\d{1,4}$/.test(url.searchParams.get(field)||'')||url.searchParams.getAll(field).length!==1)) {fail('request-marker');continue;}
    const values=fields.map(field=>Number(url.searchParams.get(field)));
    if(!validId(row.requestId)||row.method!=='GET'||row.finished!==true||row.failure||row.redirectsTruncated||!Array.isArray(row.redirects)||row.redirects.length||!Number.isFinite(row.timestamp)||!Number.isFinite(row.terminalTimestamp)||row.terminalTimestamp<row.timestamp||row.response?.status!==200||row.initiator?.partial||!Array.isArray(row.initiator?.frames)||!row.initiator.frames.some(frame=>frame?.scriptId===source.metadata?.scriptId&&frame?.scriptObserved===true&&frame?.url===origin+'/main.js'&&frame?.functionName===(inventory?(phase==='begin'?'beginReservationBatch':'inventoryReply'):(phase==='begin'?'beginOwnedOperation':'ownedReply'))))fail('request-source-or-terminal');
    requests.push({row,phase,id:Number(id),values});
  }
  if(requests.length!==4||new Set(requests.map(r=>r.row.requestId)).size!==4)fail('request-count-or-duplicate');
  const starts=requests.filter(row=>row.phase==='begin');
  if(starts.length!==2||new Set(starts.map(row=>row.id)).size!==2)fail('operation-identity');
  let receiver,previousJavaEnd=0,previousCdpEnd=-Infinity;
  for(const [index,start] of starts.entries()) {
    const ack=requests.filter(row=>row.phase==='ack'&&row.id===start.id);
    const select=hook=>[...enters.values()].filter(row=>row.hookId===hook&&row.arguments?.[0]?.value===start.id);
    const submits=select('submit'),completes=select('complete'),submit=submits[0],complete=completes[0];
    const expectedInput=inventory?(index===0?[41,3]:[52,4]):[17],expectedOutput=inventory?(index===0?[41,1,4]:[52,0,2]):[54];
    const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b),args=row=>Array.isArray(row?.arguments)?row.arguments.slice(1).map(arg=>arg?.value):null;
    if(ack.length!==1||submits.length!==1||completes.length!==1||start.id<1||!equal(start.values,expectedInput)||!equal(ack[0]?.values,expectedOutput)||!equal(args(submit),expectedInput)||!equal(args(complete),expectedOutput)){fail('operation-stage-mismatch');continue;}
    // long: 唯一操作ID与同一bridge对象贯穿异步边；CDP/Frida的绝对时间无法证明先后，明确不用它们配对。
    const object=row=>row.receiverIdentity?.association==='jni-object-identity-history'&&validId(row.receiverIdentity.objectId)&&row.receiverIdentity.objectId;
    receiver ||= object(submit);
    if(!receiver||object(submit)!==receiver||object(complete)!==receiver||complete.sequence<=(exits.get(submit.invocationId)?.sequence||Infinity)||complete.threadId===submit.threadId)fail('async-bridge-identity');
    // long: 只比较各自采集域内的已知顺序，拒绝ack先于begin或两轮Java调用互相覆盖。
    if(start.row.terminalTimestamp>ack[0].row.timestamp||!inventory&&(start.row.timestamp<=previousCdpEnd||submit.sequence<=previousJavaEnd))fail('operation-local-order');
    previousCdpEnd=ack[0].row.terminalTimestamp;previousJavaEnd=exits.get(complete.invocationId)?.sequence||Infinity;
    const domIndex=inventory?0:index,html=web.domSnapshots[domIndex]?.html;
    const markup=typeof html==='string'?html.replace(/<!--[\s\S]*?-->/g,'').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,''):'';
    if(inventory){
      if(/<template\b/i.test(markup))fail('inactive-dom-content');
      const lists=[...markup.matchAll(/<ol\b([^>]*)>([\s\S]*?)<\/ol>/gi)].filter(match=>/(?:^|\s)id="results"(?:\s|$)/.test(match[1]));
      const rows=lists.length===1?[...lists[0][2].matchAll(/<li\b([^>]*)>([^<]*)<\/li>/gi)]:[],row=rows[1-index];
      const attrs=row?Object.fromEntries([...row[1].matchAll(/([\w-]+)="([^"]*)"/g)].map(match=>[match[1],match[2]])):{};
      if(row&&[...row[1].matchAll(/([\w-]+)="([^"]*)"/g)].length!==Object.keys(attrs).length)fail('duplicate-dom-attribute');
      if(rows.length!==2||attrs['data-operation']!==String(start.id)||attrs['data-sku']!==String(expectedOutput[0])||attrs['data-decision']!==String(expectedOutput[1])||attrs['data-remaining']!==String(expectedOutput[2])||row?.[2]!=='RESERVED:'+start.id+':'+expectedOutput.join(':'))fail('dom-ack-mismatch');
    }else{
      const bodies=[...markup.matchAll(/<body\b([^>]*)>/gi)],statuses=[...markup.matchAll(/<pre\b([^>]*)>([^<]*)<\/pre>/gi)].filter(match=>/(?:^|\s)id="status"(?:\s|$)/.test(match[1]));
      const attrs=bodies.length===1?bodies[0][1]:'';
      if(!new RegExp('(?:^|\\s)data-operation="'+start.id+'"(?:\\s|$)').test(attrs)||!/(?:^|\s)data-result="54"(?:\s|$)/.test(attrs)||statuses.length!==1||statuses[0][2]!=='DONE:'+start.id+':54')fail('dom-ack-mismatch');
    }
    if(typeof html!=='string'||Buffer.byteLength(html)>2*1024*1024||createHash('sha256').update(html).digest('hex')!==web.domSnapshots[domIndex]?.capture?.sha256)fail('dom-content-identity');
    operations.push({operationId:start.id,input:inventory?expectedInput:expectedInput[0],result:inventory?expectedOutput:expectedOutput[0],submitInvocationId:submit.invocationId,completeInvocationId:complete.invocationId});
    chain.push({from:start.row.requestId,to:submit.invocationId,relation:'explicit-js-operation-to-java',operationId:start.id},{from:submit.invocationId,to:complete.invocationId,relation:'explicit-async-java-operation',operationId:start.id},{from:complete.invocationId,to:ack[0].row.requestId,relation:'explicit-java-to-js-ack',operationId:start.id},{from:'/web/domSnapshots/'+domIndex,to:ack[0].row.requestId,relation:'owned-js-dom-commit-before-ack',operationId:start.id});
  }
  if(inventory&&operations.length===2){
    const [a,b]=operations,ack=requests.filter(row=>row.phase==='ack');
    if(b.operationId!==a.operationId+1||requests.map(row=>row.phase).join(',')!=='begin,begin,ack,ack')fail('inventory-operation-order');
    if(ack.length!==2||ack[0].id!==b.operationId||ack[1].id!==a.operationId||starts[1].row.timestamp<=starts[0].row.terminalTimestamp||ack[0].row.timestamp<=starts[1].row.terminalTimestamp||ack[1].row.timestamp<=ack[0].row.timestamp)fail('inventory-cdp-order');
    const sa=enters.get(a.submitInvocationId),sb=enters.get(b.submitInvocationId),ca=enters.get(a.completeInvocationId),cb=enters.get(b.completeInvocationId);
    if(sb.sequence<=(exits.get(sa.invocationId)?.sequence||Infinity)||cb.sequence<=(exits.get(sb.invocationId)?.sequence||Infinity)||ca.sequence<=(exits.get(cb.invocationId)?.sequence||Infinity))fail('inventory-java-order');
  }
  return finish();
}
