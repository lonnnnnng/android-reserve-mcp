import fs from 'node:fs';
import { createHash } from 'node:crypto';

export function webviewCausalFixture() {
  const sourceText=fs.readFileSync(new URL('../../examples/fixtures/webview/causal.js',import.meta.url),'utf8');
  const scope={sessionId:'web-owned',processEpoch:'boot:start',serial:'owned-device',pid:42,partial:false};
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
  return {contract:'webview-owned-v1',web:{opened:{...scope,target:{id:'target-1',url:'https://owned-fixture.invalid/'}},source:{...scope,sha256:createHash('sha256').update(sourceText).digest('hex'),metadata:{url:'https://owned-fixture.invalid/main.js',scriptId:'3'}},sourceText,network:{...scope,requests},domSnapshots},frida:{sessionId:'frida-owned',scriptId:'script-owned',status:{structuredContent:{operation:'frida_session_status',parameters:{session_id:'frida-owned'},normalized_result:{session_id:'frida-owned',device_id:scope.serial,pid:42,messages_truncated:false,messages:messages.map((payload,index)=>({script_id:'script-owned',type:'send',payload:{traceId:'trace-owned',pid:42,sequence:index+1,...payload}}))}}}}};
}
