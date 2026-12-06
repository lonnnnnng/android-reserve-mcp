import {validateJavaEvents,javaValueMatches} from './java-events.js';
export const okhttpHooks=[
  {id:'submit',className:'dev.androidreserve.network.RequestRunner',methodName:'submit',argumentTypes:['okhttp3.Call'],returnType:'void',correlation:{group:'http-call',role:'request',argumentIndex:0}},
  {id:'response',className:'dev.androidreserve.network.ResultCallback',methodName:'onResponse',argumentTypes:['okhttp3.Call','okhttp3.Response'],returnType:'void',correlation:{group:'http-call',role:'reply',argumentIndex:0}},
  {id:'failure',className:'dev.androidreserve.network.ResultCallback',methodName:'onFailure',argumentTypes:['okhttp3.Call','java.io.IOException'],returnType:'void',correlation:{group:'http-call',role:'reply',argumentIndex:0}},
  {id:'business',className:'dev.androidreserve.network.NetworkStore',methodName:'applyResult',argumentTypes:['int','java.lang.String','java.lang.String'],returnType:'void'}
];
const methodKey=h=>`${h.className}.${h.methodName}(${h.argumentTypes.join(',')}):${h.returnType}`;
const incomplete=value=>!!value&&typeof value==='object'&&(value.partial===true||value.observationFailed===true||Object.entries(value).some(([k,v])=>(k==='truncated'||k.endsWith('_truncated'))&&v===true||typeof v==='object'&&incomplete(v)));
export function correlateOkHttp(events){
  const reasons=[],chain=[],operations=[],fail=reason=>{if(!reasons.includes(reason))reasons.push(reason);};
  if(!Array.isArray(events)||!events.length||events.length>4000)throw new Error('OkHttp需要最多4000条Java事件');
  validateJavaEvents(events).reasons.forEach(fail);
  const ready=events.filter(e=>e.event==='java-group-ready'),first=ready[0];
  if(ready.length!==1||events[0]!==first)fail('java-ready-missing-or-duplicate');
  let sequence=0;
  for(const event of events){if(!event||event.traceId!==first?.traceId||event.pid!==first?.pid||!Number.isSafeInteger(event.pid)||event.sequence!==++sequence||incomplete(event))fail('java-capture-incomplete');}
  for(const hook of okhttpHooks)if(first?.hooks?.filter(h=>h.id===hook.id&&h.methodKey===methodKey(hook)).length!==1)fail('okhttp-hook-signature-mismatch');
  const enterRows=events.map((e,i)=>({e,i})).filter(({e})=>e.event==='java-enter'),usedReply=new Set(),usedBusiness=new Set(),objects=new Set();
  const finish=(enter)=>{
    const matches=events.map((e,i)=>({e,i})).filter(({e})=>e.event==='java-exit'&&e.invocationId===enter.e.invocationId);
    if(matches.length!==1){fail('java-return-missing-or-duplicate');return null;}
    const exit=matches[0],a=enter.e,b=exit.e;
    if(exit.i<=enter.i||b.methodKey!==a.methodKey||b.hookId!==a.hookId||b.threadId!==a.threadId||b.parentInvocationId!==a.parentInvocationId||b.outcome!=='return'||b.exception)fail('java-return-mismatch');
    return exit;
  };
  const submissions=enterRows.filter(({e})=>e.hookId==='submit');
  if(!submissions.length||submissions.length>50)fail('okhttp-request-count');
  for(const submission of submissions){
    const request=submission.e,c=request.correlation,requestExit=finish(submission);
    if(request.methodKey!==methodKey(okhttpHooks[0])||c?.state!=='request'||c.requestId!==request.invocationId||c.group!=='http-call'||typeof c.objectId!=='string'||!c.objectId||objects.has(c.objectId)||request.arguments?.length!==1||request.arguments[0]?.kind!=='object'||request.arguments[0]?.className!=='okhttp3.internal.connection.RealCall')fail('call-request-identity-invalid');
    objects.add(c?.objectId);
    const replies=enterRows.filter(({e})=>['response','failure'].includes(e.hookId)&&e.correlation?.requestId===request.invocationId);
    if(replies.length!==1){fail('call-reply-missing-or-ambiguous');continue;}
    const reply=replies[0],r=reply.e,rc=r.correlation,exit=finish(reply);usedReply.add(r.invocationId);
    if(reply.i<=submission.i||r.threadId===request.threadId||rc.state!=='reply-attempt'||rc.association!=='jni-isSameObject'||rc.objectId!==c?.objectId||rc.group!==c?.group||rc.requestThreadId!==request.threadId||r.arguments?.[0]?.className!=='okhttp3.internal.connection.RealCall')fail('call-reply-identity-mismatch');
    const returned=exit?.e.correlation;
    if(returned?.state!=='reply-returned'||returned.requestId!==request.invocationId||returned.objectId!==c?.objectId||returned.association!=='jni-isSameObject'||returned.group!==rc.group||returned.requestThreadId!==request.threadId)fail('call-reply-return-unverified');
    const business=enterRows.filter(({e})=>e.hookId==='business'&&e.parentInvocationId===r.invocationId);
    if(business.length!==1){fail('business-call-missing-or-ambiguous');continue;}
    const call=business[0],b=call.e,bexit=finish(call);usedBusiness.add(b.invocationId);
    if(call.i<=reply.i||!exit||!bexit||bexit.i>=exit.i||b.threadId!==r.threadId||b.methodKey!==methodKey(okhttpHooks[3])||b.arguments?.length!==3)fail('business-parent-call-mismatch');
    const status=b.arguments?.[0]?.value,requestId=b.arguments?.[1]?.value,result=b.arguments?.[2]?.value;
    const kind=r.hookId==='failure'?'transport-error':status>=200&&status<300?'success':'http-error';
    if(r.methodKey!==methodKey(okhttpHooks[r.hookId==='failure'?2:1]))fail('callback-signature-mismatch');
    if(r.arguments?.length!==2||r.arguments.some(arg=>arg?.kind!=='object')||r.arguments?.[1]?.className!==(kind==='transport-error'?result:'okhttp3.Response'))fail('callback-argument-mismatch');
    if(!['int','java.lang.String','java.lang.String'].every((type,i)=>javaValueMatches(b.arguments?.[i],type)))fail('business-argument-type-mismatch');
    if(kind==='transport-error'?(status!==-1||requestId!==''||typeof result!=='string'||!result.startsWith('java.net.')):(!Number.isSafeInteger(status)||status<100||status>599||typeof requestId!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(requestId)||typeof result!=='string'))fail('business-result-shape');
    const references=Object.fromEntries(Object.entries({request:submission.i,requestReturn:requestExit?.i,reply:reply.i,replyReturn:exit?.i,business:call.i,businessReturn:bexit?.i}).filter(([,i])=>Number.isSafeInteger(i)).map(([role,i])=>[role,{eventIndex:i}]));
    operations.push({callObjectId:c?.objectId,requestInvocationId:request.invocationId,replyInvocationId:r.invocationId,businessInvocationId:b.invocationId,requestThreadId:request.threadId,replyThreadId:r.threadId,kind,status,httpRequestId:requestId,result,references});
    chain.push({from:request.invocationId,to:r.invocationId,kind:'jni-same-call-object',references:[references.request,references.requestReturn,references.reply,references.replyReturn].filter(Boolean)},{from:r.invocationId,to:b.invocationId,kind:'same-thread-parent-invocation',references:[references.reply,references.business,references.businessReturn].filter(Boolean)});
    if(!requestExit)fail('request-submit-return-missing');
  }
  if(enterRows.some(({e})=>['response','failure'].includes(e.hookId)&&!usedReply.has(e.invocationId)))fail('unmatched-callback');
  if(enterRows.some(({e})=>e.hookId==='business'&&!usedBusiness.has(e.invocationId)))fail('unmatched-business-call');
  return {status:reasons.length?'partial':'passed',partial:!!reasons.length,contract:'okhttp-owned-v1',reasons,chain:reasons.length?[]:chain,operations,gaps:reasons.map(code=>({code,role:'frida',kind:'recapture',message:'重新开始同一脚本窗口并执行请求；缺失/歧义的对象与调用不能用后来状态猜配'})),nextSteps:[],runtime:{target:'owned OkHttp 4.12.0 fixture',experimental:first?.experimental??null,compatibility:first?.compatibility??null,versionEvidence:'build manifest required; events alone do not authenticate library bytes'},candidates:['业务方法向主线程投递后的UI更新','请求正文/敏感头与完整socket链路'],limitation:'只观察固定自有方法边界和Call对象身份，不读取任意Response对象字段，不按URL/时间猜测，不泛化其他OkHttp版本。'};
}
