import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {ownedIdentity} from './process-identity.js';
export const digest=value=>createHash('sha256').update(value).digest('hex');
export function catalogFixture(){
  const processIdentity={...ownedIdentity(),packageName:'dev.androidreserve.catalog',cmdline:'dev.androidreserve.catalog'};
  const scope={processIdentity,sessionId:'00000000-0000-0000-0000-000000000001',serial:'owned',pid:42,processEpoch:processIdentity.bootId+':'+processIdentity.starttime,partial:false};
  const records={},add=(role,value,text)=>{
    const file=role==='source'?'captured.js':role==='dex'?'dex.json':role.startsWith('body')?'captured.body':'captured.html';
    records[role]={value,reference:{role,jobId:'00000000-0000-0000-0000-'+String(Object.keys(records).length+1).padStart(12,'0'),artifact:'result.json'}};
    if(text!==undefined){records[role].text=text;records[role].artifact={...records[role].reference,artifact:file,sha256:digest(text),bytes:Buffer.byteLength(text)};if(role!=='dex')Object.assign(value,{artifact:file,kind:role==='source'?'js':role.startsWith('body')?'body':'html',sha256:digest(text),bytes:Buffer.byteLength(text)});}
  };
  add('open',{...scope,target:{url:'http://127.0.0.1:18765/'}});
  const source=fs.readFileSync(new URL('../../examples/fixtures/catalog/app/src/main/assets/app.js',import.meta.url),'utf8');
  add('source',{...scope,metadata:{scriptId:'3',url:'http://127.0.0.1:18765/app.js'}},source);
  const selector={className:'a.b',methodName:'b',argumentTypes:['int','int','java.lang.String'],returnType:'java.lang.String'},methodId='La/b;->b(IILjava/lang/String;)Ljava/lang/String;',methodKey='a.b.b(int,int,java.lang.String):java.lang.String';
  const method={methodId,runtimeSelector:selector,hasCode:true,definitionId:'a'.repeat(64),classDefinitionId:'b'.repeat(64),accessFlags:1,identity:{inputSha256:'c'.repeat(64)}};
  const report={kind:'raw-dex-query',action:'class',classes:[{className:'a.b',definitionId:method.classDefinitionId}],methods:[method],selection:{},resolution:{status:'unique'},rawCoverageIncomplete:false,partial:false};
  const dexText=JSON.stringify(report);
  add('dex',{kind:'raw-dex-query',report:'dex.json',reportSha256:digest(dexText),reportBytes:Buffer.byteLength(dexText),resolution:report.resolution,partial:false},dexText);records.dex.report=report;
  const events=[{event:'java-group-ready',hooks:[{id:'updateInventory',methodKey}]}],requests=[];
  for(let i=0;i<2;i++){
    const id='00000000-0000-0000-0000-'+String(101+i).padStart(12,'0');
    const request={requestId:'cdp-'+i,url:'http://127.0.0.1:18765/api/inventory/41',method:'GET',finished:true,captureRevision:2,redirects:[],response:{status:200,headers:{'x-request-id':id}},initiator:{frames:[{scriptId:'3',url:'http://127.0.0.1:18765/app.js',lineNumber:3,columnNumber:25}]}};requests.push(request);
    add('body'+i,{...scope,metadata:structuredClone(request)},JSON.stringify({sku:41,stock:7}));
    const common={invocationId:'call-'+i,threadId:99,parentInvocationId:null,hookId:'updateInventory',methodKey};
    events.push({...common,event:'java-call-observed'},{...common,event:'java-enter',arguments:[{kind:'number',value:41},{kind:'number',value:7},{kind:'string',value:id,truncated:false}],receiverIdentity:{objectId:'stock-object',association:'jni-object-identity-history'}});
    events.push({...common,event:'java-exit',outcome:'return',exception:null,returnValue:{kind:'string',value:JSON.stringify({sku:41,stock:7,requestId:id}),truncated:false}});
    add('dom'+i,{...scope},`<html><body><p id="stock" data-sku="41" data-request-id="${id}">可售库存：7 件</p></body></html>`);
  }
  add('network',{...scope,requests});
  const scriptId='00000000-0000-4000-8000-000000000099';
  add('frida',{processIdentity,structuredContent:{operation:'frida_session_status',parameters:{session_id:'frida-owned'},normalized_result:{session_id:'frida-owned',pid:42,device_id:'owned',messages_truncated:false,messages:events.map((event,i)=>({script_id:scriptId,type:'send',payload:{...event,sequence:i+1,traceId:'owned-trace',pid:42}}))}}});
  return {contract:'catalog-request-v1',scriptId,methodId,records};
}
export function updateText(input,role,text){const record=input.records[role];record.text=text;Object.assign(record.artifact,{sha256:digest(text),bytes:Buffer.byteLength(text)});if(role!=='dex')Object.assign(record.value,{sha256:digest(text),bytes:Buffer.byteLength(text)});}
