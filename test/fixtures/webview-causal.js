import { ownedIdentity } from './process-identity.js';
import fs from 'node:fs';
import { createHash } from 'node:crypto';

export function webviewCausalFixture() {
  const sourceText=fs.readFileSync(new URL('../../examples/fixtures/webview/causal.js',import.meta.url),'utf8');
  const scope={sessionId:'web-owned',processEpoch:ownedIdentity().bootId+':100',processIdentity:ownedIdentity('owned-device'),serial:'owned-device',pid:42,partial:false};
  const messages=[{event:'java-group-ready',hooks:['submit','complete'].map(id=>({id,methodKey:'dev.androidreserve.fixture.MainActivity$OwnedBridge.'+id+'(int,int):void'}))}],requests=[],domSnapshots=[];
  for(let index=0;index<2;index++) {
    const id=index+100;
    for(const [hookId,value,threadId] of [['submit',17,2],['complete',54,1]]) {
      const invocationId='call-'+id+'-'+hookId,methodKey='dev.androidreserve.fixture.MainActivity$OwnedBridge.'+hookId+'(int,int):void';
      messages.push({event:'java-enter',hookId,invocationId,methodKey,parentInvocationId:null,threadId,receiverIdentity:{association:'jni-object-identity-history',objectId:'bridge-1'},arguments:[{value:id},{value}]});
      messages.push({event:'java-exit',hookId,invocationId,methodKey,parentInvocationId:null,threadId,outcome:'return'});
    }
    for(const [phase,amount,functionName] of [['begin',17,'beginOwnedOperation'],['ack',54,'ownedReply']]) requests.push({requestId:phase+id,url:`https://owned-fixture.invalid/api.json?phase=${phase}&id=${id}&value=${amount}`,method:'GET',redirects:[],timestamp:index*10+(phase==='begin'?1:3),terminalTimestamp:index*10+(phase==='begin'?2:4),finished:true,response:{status:200},initiator:{partial:false,frames:[{scriptId:'3',url:'https://owned-fixture.invalid/main.js',scriptObserved:true,functionName}]}});
    const html=`<body data-operation="${id}" data-result="54"><pre id="status">DONE:${id}:54</pre></body>`;
    domSnapshots.push({capture:{...scope,sha256:createHash('sha256').update(html).digest('hex')},html});
  }
  return {contract:'webview-owned-v1',web:{opened:{...scope,target:{id:'target-1',url:'https://owned-fixture.invalid/'}},source:{...scope,sha256:createHash('sha256').update(sourceText).digest('hex'),metadata:{url:'https://owned-fixture.invalid/main.js',scriptId:'3'}},sourceText,network:{...scope,requests},domSnapshots},frida:{sessionId:'frida-owned',scriptId:'script-owned',status:{processIdentity:scope.processIdentity,structuredContent:{operation:'frida_session_status',parameters:{session_id:'frida-owned'},normalized_result:{session_id:'frida-owned',device_id:scope.serial,pid:42,messages_truncated:false,messages:messages.map((payload,index)=>({script_id:'script-owned',type:'send',payload:{traceId:'trace-owned',pid:42,sequence:index+1,...payload}}))}}}}};
}

export function inventoryCausalFixture(){
  const value=webviewCausalFixture(),web=value.web;
  value.contract='webview-owned-inventory-v1';web.sourceText=fs.readFileSync(new URL('../../examples/fixtures/webview/inventory.js',import.meta.url),'utf8');web.source.sha256=createHash('sha256').update(web.sourceText).digest('hex');
  const method=hook=>'dev.androidreserve.fixture.MainActivity$OwnedBridge.'+(hook==='submit'?'submitReservation(int,int,int)':'settleReservation(int,int,int,int)')+':void';
  const events=[{event:'java-group-ready',hooks:['submit','complete'].map(id=>({id,methodKey:method(id)}))}];
  for(const [hookId,id,values]of [['submit',100,[41,3]],['submit',101,[52,4]],['complete',101,[52,0,2]],['complete',100,[41,1,4]]]){
    const frame={hookId,invocationId:'call-'+id+'-'+hookId,parentInvocationId:null,threadId:hookId==='submit'?2:1,methodKey:method(hookId)};
    events.push({...frame,event:'java-enter',receiverIdentity:{objectId:'inventory-bridge',association:'jni-object-identity-history'},arguments:[id,...values].map(value=>({value}))},{...frame,event:'java-exit',outcome:'return'});
  }
  value.frida.status.structuredContent.normalized_result.messages=events.map((payload,index)=>({script_id:value.frida.scriptId,type:'send',payload:{traceId:'inventory-trace',pid:42,sequence:index+1,...payload}}));
  web.network.requests=[['begin',100,'sku=41&qty=3'],['begin',101,'sku=52&qty=4'],['ack',101,'sku=52&decision=0&remaining=2'],['ack',100,'sku=41&decision=1&remaining=4']].map(([phase,id,fields],i)=>({...web.network.requests[0],requestId:'request-'+i,timestamp:i*2+1,terminalTimestamp:i*2+2,url:`https://owned-fixture.invalid/api.json?phase=${phase}&id=${id}&${fields}`,initiator:{partial:false,frames:[{scriptId:'3',url:'https://owned-fixture.invalid/main.js',scriptObserved:true,functionName:phase==='begin'?'beginReservationBatch':'inventoryReply'}]}}));
  const html='<body><ol id="results">'+[[101,52,0,2],[100,41,1,4]].map(([id,sku,decision,remaining])=>`<li data-operation="${id}" data-sku="${sku}" data-decision="${decision}" data-remaining="${remaining}">RESERVED:${id}:${sku}:${decision}:${remaining}</li>`).join('')+'</ol></body>';
  web.domSnapshots=[{capture:{...web.domSnapshots[0].capture,sha256:createHash('sha256').update(html).digest('hex')},html}];return value;
}
