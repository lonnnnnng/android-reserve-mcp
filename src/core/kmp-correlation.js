// long: 同订单回复与同continuation恢复分别验证；值相等或时间接近不能生成两对象之间的因果边。
export function correlateKmpCausal(events) {
  const reasons=[],chain=[],fail=r=>{if(!reasons.includes(r))reasons.push(r);};
  const validId=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9:._-]{1,255}$/.test(v);
  const finish=()=>({status:reasons.length?'partial':'passed',partial:!!reasons.length,contract:'kmp-owned-release-v1',reasons,chain:reasons.length?[]:chain,limitation:'仅核对自有固定订单协议的两种对象身份；不认证mapping构建身份，不把同continuation与订单对象连接成已验证关系'});
  if(!Array.isArray(events)||!events.length||events.length>4000){fail('events-missing-or-budget');return finish();}
  const first=events[0],enters=new Map(),exits=new Map(),hooks=new Map();
  if(!validId(first?.traceId)||!Number.isSafeInteger(first?.pid)||first.pid<1){fail('capture-identity');return finish();}
  if(first.event!=='java-group-ready'||!Array.isArray(first.hooks)||first.hooks.length!==3)fail('hook-contract');
  for(const hook of Array.isArray(first.hooks)?first.hooks:[])if(hook&&['submit','rendered','resume'].includes(hook.id)&&typeof hook.methodKey==='string')hooks.set(hook.id,hook.methodKey);
  if(hooks.size!==3)fail('hook-contract');
  const selector=id=>/^(.+)\.([^.(]+)\(([^)]*)\):(.+)$/.exec(hooks.get(id)||'');
  const submitType=selector('submit'),renderType=selector('rendered'),resumeType=selector('resume');
  if(new Set(hooks.values()).size!==3||!submitType||!renderType||!resumeType||submitType[1]!==renderType[1]||!submitType[3].includes('.')||submitType[3].includes(',')||renderType[3]!==submitType[3]+',int'||submitType[4]!=='void'||renderType[4]!=='void'||resumeType[3]!=='java.lang.Object'||resumeType[4]!=='java.lang.Object')fail('selector-shape');
  for(const [index,row]of events.entries()) {
    if(!row||typeof row.event!=='string'){fail('invalid-event');continue;}
    if(row.traceId!==first.traceId||row.pid!==first.pid||row.sequence!==index+1)fail('mixed-capture-or-sequence');
    if(row.partial||row.observationFailed||/error|timeout|budget|identity-history-lost/.test(row.event))fail('capture-incomplete');
    if(!['java-enter','java-exit'].includes(row.event))continue;
    const map=row.event==='java-enter'?enters:exits;
    if(!validId(row.invocationId)||map.has(row.invocationId)||!hooks.has(row.hookId)||hooks.get(row.hookId)!==row.methodKey||row.parentInvocationId!==null||!Number.isSafeInteger(row.threadId)||row.threadId<1)fail('call-frame');
    map.set(row.invocationId,row);
  }
  const rows=[...enters.values()],select=id=>rows.filter(row=>row.hookId===id),submits=select('submit'),renders=select('rendered'),resumes=select('resume');
  if(events.filter(row=>row?.event==='java-group-ready').length!==1||enters.size!==4||exits.size!==4||submits.length!==1||renders.length!==1||resumes.length!==2){fail('call-count');return finish();}
  for(const enter of rows){const end=exits.get(enter.invocationId);if(!end||end.outcome!=='return'||end.sequence<=enter.sequence||end.hookId!==enter.hookId||end.methodKey!==enter.methodKey||end.threadId!==enter.threadId||end.parentInvocationId!==enter.parentInvocationId)fail('call-return');if(!Array.isArray(enter.arguments)||enter.arguments.some(arg=>!arg||arg.truncated))fail('argument-incomplete');}
  const submit=submits[0],render=renders[0],request=submit.correlation,reply=render.correlation,returned=exits.get(render.invocationId)?.correlation;
  if(submit.arguments?.length!==1||submit.arguments?.[0]?.className!==submitType?.[3]||render.arguments?.[0]?.className!==submitType?.[3]||request?.multiReply||reply?.requestThreadId!==submit.threadId||returned?.requestThreadId!==submit.threadId)fail('order-argument-or-thread');
  if(request?.state!=='request'||request.requestId!==submit.invocationId||!validId(request.objectId)||request.group!=='order'||reply?.state!=='reply-attempt'||reply.group!=='order'||reply.association!=='jni-isSameObject'||reply.requestId!==submit.invocationId||reply.objectId!==request.objectId||returned?.state!=='reply-returned'||returned.association!=='jni-isSameObject'||returned.group!=='order'||returned.requestId!==submit.invocationId||returned.objectId!==request.objectId||render.arguments?.length!==2||render.arguments?.[1]?.value!==2300)fail('order-reply-identity');
  const identity=row=>row.receiverIdentity?.association==='jni-object-identity-history'&&validId(row.receiverIdentity.objectId)?row.receiverIdentity.objectId:null;
  if(!identity(resumes[0])||identity(resumes[0])!==identity(resumes[1])||resumes[0].arguments?.length!==1||resumes[1].arguments?.length!==1||resumes[0].arguments?.[0]?.value!==1250||resumes[1].arguments?.[0]?.value!==200||exits.get(resumes[1].invocationId)?.returnValue?.value!==2300)fail('continuation-identity-or-values');
  if(identity(resumes[0])===request?.objectId||exits.get(resumes[1].invocationId)?.returnValue?.truncated)fail('continuation-type-or-return');
  if((exits.get(submit.invocationId)?.sequence||Infinity)>=resumes[0].sequence||(exits.get(resumes[0].invocationId)?.sequence||Infinity)>=resumes[1].sequence||(exits.get(resumes[1].invocationId)?.sequence||Infinity)>=render.sequence)fail('fixture-local-order');
  chain.push({from:submit.invocationId,to:render.invocationId,relation:'same-order-object-reply',objectId:request?.objectId},{from:resumes[0].invocationId,to:resumes[1].invocationId,relation:'same-continuation-resumed',objectId:identity(resumes[0])});
  return finish();
}
