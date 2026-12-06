import {okhttpHooks} from '../../src/core/okhttp-correlation.js';
export function okhttpEvents(){
  const keys=Object.fromEntries(okhttpHooks.map(h=>[h.id,`${h.className}.${h.methodName}(${h.argumentTypes.join(',')}):${h.returnType}`]));
  const rows=[{event:'java-group-ready',hooks:okhttpHooks.map(h=>({id:h.id,methodKey:keys[h.id]}))}];
  for(const [i,code]of [200,503,-1].entries()){
    const id='request-'+i,objectId='object-'+i,callback=code<0?'failure':'response',r={invocationId:id,hookId:'submit',methodKey:keys.submit,threadId:1,parentInvocationId:null};
    const common={requestId:id,objectId,group:'http-call'},cb={invocationId:'reply-'+i,hookId:callback,methodKey:keys[callback],threadId:2,parentInvocationId:null},business={invocationId:'business-'+i,hookId:'business',methodKey:keys.business,threadId:2,parentInvocationId:cb.invocationId};
    rows.push({...r,event:'java-call-observed'},{...r,event:'java-enter',arguments:[{kind:'object',className:'okhttp3.internal.connection.RealCall'}],correlation:{...common,state:'request'}},{...r,event:'java-exit',outcome:'return',returnValue:{kind:'void'}});
    rows.push({...cb,event:'java-call-observed'},{...cb,event:'java-enter',arguments:[{kind:'object',className:'okhttp3.internal.connection.RealCall'},{kind:'object',className:code<0?'java.net.ConnectException':'okhttp3.Response'}],correlation:{...common,state:'reply-attempt',association:'jni-isSameObject',requestThreadId:1}});
    rows.push({...business,event:'java-call-observed'},{...business,event:'java-enter',arguments:[{kind:'number',value:code},{kind:'string',value:code<0?'':'00000000-0000-0000-0000-00000000000'+i},{kind:'string',value:code<0?'java.net.ConnectException':'response'}]},{...business,event:'java-exit',outcome:'return',returnValue:{kind:'void'}});
    rows.push({...cb,event:'java-exit',outcome:'return',returnValue:{kind:'void'},correlation:{...common,state:'reply-returned',association:'jni-isSameObject',requestThreadId:1}});
  }
  return rows.map((r,i)=>({...r,traceId:'trace-owned',pid:42,sequence:i+1}));
}
