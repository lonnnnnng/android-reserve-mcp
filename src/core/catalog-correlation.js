import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {sameProcess,validProcessIdentity} from './process-identity.js';
import {fridaCapture} from './correlation-input.js';
import {parseMethodId,runtimeSelector} from './method-id.js';
import {run,tool,checked} from './process.js';
import {validateJavaEvents,javaValueMatches} from './java-events.js';

const sourceSha='4c34e8f1e6e446f61448059a3a08c9ba7459f8fa3ccff987c10cdb310c5e3ff2';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const hash=text=>createHash('sha256').update(text).digest('hex');
const header=(r,name)=>{const rows=Object.entries(r?.response?.headers||{}).filter(([key])=>key.toLowerCase()===name);return rows.length===1?rows[0][1]:null;};
const reference=(record,pointer='',body=false)=>({...record?.[body?'artifact':'reference'],jsonPointer:pointer});
const truncated=value=>!!value&&typeof value==='object'&&(value.partial===true||value.captureClosed===true||Object.entries(value).some(([k,v])=>(k==='truncated'||k.endsWith('_truncated'))&&v===true||typeof v==='object'&&truncated(v)));
const key=selector=>`${selector.className}.${selector.methodName}(${selector.argumentTypes.join(',')}):${selector.returnType}`;
const stable=value=>JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
// long: Network输出会补充scriptObserved展示注解，正文仍保留原始CDP帧；比较原始来源字段，不能把展示差异当成请求冲突。
const initiatorIdentity=value=>value?{...value,frames:value.frames?.map(({scriptObserved,...frame})=>frame)}:value;
export const sameRequest=(a,b)=>['requestId','url','method','timestamp','captureRevision','responseTimestamp','terminalTimestamp','response','redirects','redirectsTruncated','finished','failure','encodedDataLength'].every(k=>stable(a?.[k])===stable(b?.[k]))&&stable(initiatorIdentity(a?.initiator))===stable(initiatorIdentity(b?.initiator));

export async function correlateCatalog(input,{dir,signal}={}) {
  if(input?.contract!=='catalog-request-v1'||!input.records||typeof input.records!=='object')throw new Error('无效Catalog合同');
  const records=input.records,gaps=[],chain=[],operations=[],observations=[],fail=(code,role,kind='conflict',detail={})=>{
    if(!gaps.some(g=>g.code===code&&g.role===role&&g.requestId===detail.requestId))gaps.push({code,role,kind,...detail});
  };
  const supported=/^(open|source|network|frida|dex|body[0-7]|dom[0-7])$/;
  for(const [role,record]of Object.entries(records)){
    if(!supported.test(role)||!record?.value)throw new Error('Catalog角色格式不符');
    // long: 引用角色必须与装载槽位相同，防止离线重算把一个请求的正文引用改写到另一个请求。
    const file=role==='source'?'captured.js':role==='dex'?'dex.json':role.startsWith('body')?'captured.body':'captured.html';
    if(record.reference?.role!==role||record.reference.artifact!=='result.json'||record.text!==undefined&&(record.artifact?.role!==role||record.artifact.artifact!==file))throw new Error('Catalog引用角色或文件不符:'+role);
    if(record.rawResult!==undefined&&(hash(record.rawResult)!==record.reference?.sha256||stable(JSON.parse(record.rawResult))!==stable(record.value)))throw new Error('Catalog结果原文哈希或字段不符:'+role);
    if(record.text!==undefined){
      if(typeof record.text!=='string'||record.artifact?.sha256!==hash(record.text)||record.artifact?.bytes!==Buffer.byteLength(record.text))throw new Error('Catalog快照正文清单不符:'+role);
      if(role!=='dex'&&(record.value.sha256!==hash(record.text)||record.value.bytes!==Buffer.byteLength(record.text)))throw new Error('Catalog正文元数据不符:'+role);
    }
    if(truncated(record.value))fail('source-incomplete',role,'recapture');
  }
  for(const role of ['open','source','network','frida','dex'])if(!records[role])fail('source-missing',role,'recapture');
  const opened=records.open?.value,identity=opened?.processIdentity;
  if(opened&&(!validProcessIdentity(identity)||identity.packageName!=='dev.androidreserve.catalog'||opened.pid!==identity.pid||opened.serial!==identity.serial||!uuid.test(opened.sessionId||'')||opened.target?.url!=='http://127.0.0.1:18765/'))fail('webview-target-identity','open');
  if(opened&&opened.processEpoch!==identity?.bootId+':'+identity?.starttime)fail('webview-epoch-conflict','open');
  for(const [role,record]of Object.entries(records))if(role!=='dex'){
    const value=record.value;
    if(identity&&!sameProcess(identity,value.processIdentity))fail('process-identity-mismatch',role);
    if(!['frida','open'].includes(role)&&opened&&(value.sessionId!==opened.sessionId||value.pid!==opened.pid||value.serial!==opened.serial||value.processEpoch!==opened.processEpoch))fail('webview-session-mismatch',role);
  }
  const source=records.source,sourceId=source?.value.metadata?.scriptId;
  if(source&&(typeof sourceId!=='string'||!sourceId))fail('source-script-identity-missing','source','recapture');
  if(source&&(source.value.kind!=='js'||source.value.metadata?.url!=='http://127.0.0.1:18765/app.js'||hash(source.text||'')!==sourceSha))fail('catalog-source-unsupported','source','unsupported');
  let selector,method;
  if(records.dex){
    const report=JSON.parse(records.dex.text);
    records.dex.report=report;
    // long: 摘要必须固定原始DEX正文，避免替换方法身份后仍沿用旧任务的构建声明。
    if(!records.dex.value.reportSha256)fail('dex-report-integrity-missing','dex','recapture');
    else if(records.dex.value.reportSha256!==hash(records.dex.text)||records.dex.value.reportBytes!==Buffer.byteLength(records.dex.text))fail('dex-report-integrity-conflict','dex');
    for(const field of ['resolution','inputs','mapping','partial'])if(stable(records.dex.value[field])!==stable(report[field]))fail('dex-summary-conflict','dex');
    if(report.kind!=='raw-dex-query'||!['class','method'].includes(report.action)||report.rawCoverageIncomplete||report.resolution?.status!=='unique'||report.selection?.definitionId||report.partial)fail('dex-definition-unverified','dex','recapture');
    const matches=(report.methods||[]).filter(row=>row.methodId===input.methodId);
    if(matches.length!==1)fail('dex-method-not-unique','dex');
    else{
      method=matches[0];selector=runtimeSelector(parseMethodId(input.methodId));
      const owners=(report.classes||[]).filter(row=>row.className===selector.className);
      if(JSON.stringify(method.runtimeSelector)!==JSON.stringify(selector)||!method.hasCode||!method.definitionId||!method.identity?.inputSha256||owners.length!==1||owners[0].definitionId!==method.classDefinitionId)fail('dex-selector-mismatch','dex');
      if(selector.argumentTypes.join(',')!=='int,int,java.lang.String'||selector.returnType!=='java.lang.String')fail('catalog-method-shape','dex','unsupported');
    }
  }
  let events=[],indices=[],trace;
  if(records.frida){
    const projected=fridaCapture(records.frida.value,input.scriptId);events=projected.events;indices=projected.source.messageIndices;
    projected.reasons.forEach(reason=>fail(reason,'frida','recapture'));
    validateJavaEvents(events).reasons.forEach(reason=>fail(reason,'frida','recapture'));
    const ready=events.filter(e=>e.event==='java-group-ready');
    if(ready.length!==1)fail('java-ready-missing-or-duplicate','frida','recapture');else trace=ready[0].traceId;
    let sequence=0;
    for(const event of events){
      if(event.traceId!==trace||!Number.isSafeInteger(event.sequence)||event.sequence!==sequence+1||event.pid!==identity?.pid||truncated(event))fail('java-capture-incomplete','frida','recapture');
      sequence=event.sequence;
    }
    if(selector&&ready.length===1&&(ready[0].hooks||[]).filter(h=>h.methodKey===key(selector)).length!==1)fail('java-hook-signature-mismatch','frida');
  }
  const requests=records.network?.value.requests;
  if(requests&&!Array.isArray(requests)||requests?.length>200)throw new Error('Catalog请求预算或结构不符');
  const inventory=(requests||[]).map((r,index)=>({r,index})).filter(({r})=>/^http:\/\/127\.0\.0\.1:18765\/api\/inventory\/[1-9][0-9]*$/.test(r.url||''));
  if(inventory.length>8)fail('inventory-request-budget','network','recapture');
  if(records.network&&!inventory.length)fail('inventory-request-missing','network','recapture');
  const domRecords=Object.entries(records).filter(([role])=>role.startsWith('dom'));
  let doms=[];
  if(domRecords.length){
    const file=path.join(dir,'catalog-dom-input.json');await fs.writeFile(file,JSON.stringify(domRecords.map(([,record])=>record.text)));
    const result=checked(await run(await tool('python3'),[fileURLToPath(new URL('../../helpers/business-dom.py',import.meta.url)),file],{signal,timeoutMs:10000,maxBytes:128000}),'Catalog DOM解析');
    if(result.truncated)throw new Error('DOM解析结果超预算');doms=JSON.parse(result.stdout);
    for(const [i,dom]of doms.entries())if(dom.errors.length||dom.stocks.length>1)fail('dom-stock-ambiguous',domRecords[i][0]);
  }
  const seenIds=new Set(),seenCdp=new Set(),usedBodies=new Set(),usedDom=new Set();
  for(const {r,index}of inventory){
    const httpId=header(r,'x-request-id'),detail={requestId:r.requestId,httpRequestId:httpId},prefix='/requests/'+index;
    if(typeof httpId!=='string'||!uuid.test(httpId)||seenIds.has(httpId)||seenCdp.has(r.requestId)){fail('http-request-id-ambiguous','network','conflict',detail);continue;}
    seenIds.add(httpId);seenCdp.add(r.requestId);
    if(typeof r.requestId!=='string'||!r.requestId||!Number.isSafeInteger(r.captureRevision)||r.captureRevision<1||!Number.isInteger(r.response?.status)||r.response.status<100||r.response.status>599||r.method!=='GET'||r.finished!==true||r.failure||!Array.isArray(r.redirects)||r.redirects.length||r.redirectsTruncated||truncated(r)){fail('network-request-incomplete','network','recapture',detail);continue;}
    if(source&&!r.initiator?.frames?.some(f=>f.scriptId===sourceId&&f.url===source.value.metadata.url&&f.lineNumber===3&&f.columnNumber===25))fail('request-source-unmatched','source','unsupported',detail);
    const bodies=Object.entries(records).filter(([role,record])=>role.startsWith('body')&&record.value.metadata?.requestId===r.requestId);
    if(bodies.length!==1){fail(bodies.length?'response-body-duplicate':'response-body-missing','body',bodies.length?'conflict':'read-existing',detail);continue;}
    const [bodyRole,body]=bodies[0];usedBodies.add(bodyRole);const meta=body.value.metadata;
    if(body.value.kind!=='body'||!sameRequest(meta,r)||header(meta,'x-request-id')!==httpId||meta.finished!==true||meta.failure||meta.redirects?.length||meta.redirectsTruncated||truncated(meta))fail('body-request-mismatch',bodyRole,'conflict',detail);
    let payload;try{payload=JSON.parse(body.text);}catch{fail('body-json-invalid',bodyRole,'unsupported',detail);continue;}
    const enters=events.map((e,i)=>({e,i})).filter(({e})=>e.event==='java-enter'&&selector&&e.methodKey===key(selector)&&e.arguments?.[2]?.value===httpId);
    if(r.response.status<200||r.response.status>=300){
      if(enters.length)fail('http-error-has-update','frida','conflict',detail);
      observations.push({kind:'http-error',status:r.response.status,...detail,statement:'此状态快照中未观察到匹配请求ID的库存更新；不证明其他脚本或窗口从未调用',references:[reference(records.network,prefix),reference(body,'',true)]});continue;
    }
    const sku=Number(r.url.split('/').at(-1));
    if(payload?.sku!==sku||!Number.isSafeInteger(payload.stock)||payload.stock<0){fail('inventory-body-shape',bodyRole,'unsupported',detail);continue;}
    if(enters.length!==1){fail(enters.length?'java-invocation-ambiguous':'java-invocation-missing','frida',enters.length?'conflict':'recapture',detail);continue;}
    const {e:enter,i:enterIndex}=enters[0];
    if(enter.arguments?.length!==3||!['int','int','java.lang.String'].every((type,i)=>javaValueMatches(enter.arguments?.[i],type))||enter.arguments[0]?.value!==sku||enter.arguments[1]?.value!==payload.stock||typeof enter.receiverIdentity?.objectId!=='string'||!enter.receiverIdentity.objectId||enter.receiverIdentity.association!=='jni-object-identity-history')fail('java-request-fields-mismatch','frida','conflict',detail);
    const exits=events.map((e,i)=>({e,i})).filter(({e})=>e.event==='java-exit'&&e.invocationId===enter.invocationId);
    if(exits.length!==1){fail('java-return-missing-or-duplicate','frida','recapture',detail);continue;}
    const {e:exit,i:exitIndex}=exits[0];let receipt;
    try{if(!javaValueMatches(exit.returnValue,'java.lang.String'))throw new Error('回执不是String');receipt=JSON.parse(exit.returnValue.value);}catch{fail('java-receipt-invalid','frida','conflict',detail);continue;}
    if(exitIndex<=enterIndex||exit.methodKey!==enter.methodKey||exit.hookId!==enter.hookId||exit.threadId!==enter.threadId||exit.parentInvocationId!==enter.parentInvocationId||exit.outcome!=='return'||exit.exception||receipt.sku!==sku||receipt.stock!==payload.stock||receipt.requestId!==httpId)fail('java-return-mismatch','frida','conflict',detail);
    const matchingDom=doms.flatMap((dom,i)=>dom.stocks.filter(stock=>stock.attributes['data-request-id']===httpId).map(stock=>({stock,i})));
    if(matchingDom.length!==1){fail(matchingDom.length?'dom-receipt-ambiguous':'dom-receipt-missing','dom',matchingDom.length?'conflict':'recapture',detail);continue;}
    const {stock,i}=matchingDom[0],[domRole,dom]=domRecords[i];usedDom.add(domRole);
    if(stock.attributes['data-sku']!==String(sku)||stock.text.trim()!==`可售库存：${payload.stock} 件`)fail('dom-receipt-mismatch',domRole,'conflict',detail);
    const refs={request:reference(records.network,prefix),body:reference(body,'',true),enter:reference(records.frida,'/structuredContent/normalized_result/messages/'+indices[enterIndex]),exit:reference(records.frida,'/structuredContent/normalized_result/messages/'+indices[exitIndex]),dom:{...reference(dom,'',true),selector:'#stock'},dex:reference(records.dex,'/methods/'+records.dex.report.methods.findIndex(m=>m.methodId===input.methodId),true)};
    operations.push({...detail,sku,stock:payload.stock,invocationId:enter.invocationId,receiverObjectId:enter.receiverIdentity?.objectId,methodId:input.methodId,definitionId:method?.definitionId,references:refs});
    chain.push({from:'http:'+httpId,to:'java:'+enter.invocationId,kind:'explicit-request-identity',references:[refs.request,refs.body,refs.enter]},{from:'java:'+enter.invocationId,to:'receipt:'+httpId,kind:'same-invocation-return',references:[refs.enter,refs.exit]},{from:'receipt:'+httpId,to:'dom:'+domRole,kind:'receipt-id-in-dom-snapshot',references:[refs.exit,refs.dom]});
  }
  for(const role of Object.keys(records).filter(r=>r.startsWith('body')))if(!usedBodies.has(role))fail('body-not-selected',role);
  for(const [i,dom]of doms.entries())if(dom.stocks.some(stock=>stock.attributes['data-request-id'])&&!usedDom.has(domRecords[i][0]))fail('dom-unmatched-receipt',domRecords[i][0]);
  if(!operations.length)fail('no-complete-success-operation','contract','recapture');
  return {status:gaps.length?'partial':'passed',partial:!!gaps.length,contract:input.contract,reasons:gaps.map(g=>g.code),gaps,chain:gaps.length?[]:chain,operations,observations,
    artifactIdentity:method?.identity?{...method.identity,association:'static-definition-matches-observed-signature; installed APK bytes not authenticated',mapping:records.dex?.report?.mapping?.association}:null,
    candidates:['JS Promise调度和连续JS→Java执行栈','具体DOM写入执行帧','SharedPreferences.apply磁盘持久化'],limitation:'只验证自有Catalog固定源码的显式请求身份传播；不把相同值/时间或未观察到事件当作通用因果/全局否定。'};
}

export function catalogRecovery(analysis,input,context){
  const nextSteps=[];
  for(const gap of analysis.gaps||[]){
    if(gap.kind!=='read-existing')continue;
    const opened=input.records?.open?.value,entry=context?.webviews?.entries.get(opened?.sessionId),original=input.records?.network?.value.requests?.find(r=>r.requestId===gap.requestId),current=entry?.cdp?.requests.get(gap.requestId);
    // long: 原件可补读只针对本实例仍持有的同代会话；离线/关闭会话不生成失效或跨代命令。
    const network=input.records?.network?.value;
    const sourceConflict=analysis.gaps.some(g=>['open','network','source'].includes(g.role)&&g.code!=='inventory-request-missing'||g.code==='process-identity-mismatch'||g.code==='webview-session-mismatch');
    if(!sourceConflict&&entry&&!entry.cdp.closed&&network?.sessionId===opened.sessionId&&sameProcess(network?.processIdentity,opened.processIdentity)&&sameProcess(entry.owner?.processIdentity,opened.processIdentity)&&current?.finished&&sameRequest(entry.cdp.snapshotRequest?entry.cdp.snapshotRequest(current):current,original)){
      gap.recovery={tool:'webview',arguments:{action:'body',sessionId:opened.sessionId,requestId:gap.requestId}};nextSteps.push(gap.recovery);
    }else{gap.kind='recapture';gap.message='原WebView会话不可确认，重新执行该业务并采集网络与正文';}
  }
  for(const gap of analysis.gaps||[])if(!gap.message)gap.message=gap.kind==='recapture'?'缺少原始时点证据；重新复现并保留所列角色，不能用后来快照补造历史':gap.kind==='unsupported'?'当前合同不支持该结构或源码版本':gap.kind==='conflict'?'来源存在冲突，请核对并重新采集；不得自动挑选成功结果':'可在原会话仍有效时补读正文';
  return {...analysis,nextSteps};
}

export async function materializeCatalogReferences(input,analysis,dir){
  const manifest=[],byRole=new Map();
  await fs.mkdir(path.join(dir,'sources'),{recursive:true});
  // long: 重算恢复包内原件，只用固定角色生成路径；历史路径不参与写盘或本次引用。
  for(const [role,record]of Object.entries(input.records)){
    const originals=[['reference','result.json',record.rawResult??JSON.stringify(record.value)]];
    if(record.text!==undefined)originals.push(['artifact',role==='source'?'captured.js':role==='dex'?'dex.json':role.startsWith('body')?'captured.body':'captured.html',record.text]);
    for(const [type,file,text]of originals){
      const snapshot=`sources/${role}-${file}`;
      await fs.writeFile(path.join(dir,snapshot),text);
      const ref={role,jobId:path.basename(dir),artifact:snapshot,snapshot,sha256:hash(text),bytes:Buffer.byteLength(text),originJobId:record[type]?.jobId,originArtifact:file};
      manifest.push(ref);byRole.set(role+':'+file,ref);
    }
  }
  const refs=[...analysis.operations.flatMap(op=>Object.values(op.references)),...analysis.chain.flatMap(edge=>edge.references),...analysis.observations.flatMap(row=>row.references)];
  const visited=new Set();
  for(const ref of refs){if(visited.has(ref))continue;visited.add(ref);const current=byRole.get(ref.role+':'+ref.artifact);if(current)Object.assign(ref,current);}
  return manifest;
}
