const token=v=>typeof v==='string'&&v.length>0&&v.length<=512;
const frameKeys=['invocationId','hookId','methodKey','threadId','parentInvocationId'];
export function javaValueMatches(view,type){
  // long: 观测器可能直接返回String或解箱final String对象，两者均保留实际类型；不能仅凭value字段猜测Java类型。
  if(type==='int')return view?.kind==='number'&&Number.isSafeInteger(view.value)&&view.value>=-2147483648&&view.value<=2147483647;
  if(type==='java.lang.String')return typeof view?.value==='string'&&(view.kind==='string'||view.kind==='object'&&view.className==='java.lang.String');
  return false;
}
export function validateJavaEvents(events){
  const reasons=[],fail=reason=>{if(!reasons.includes(reason))reasons.push(reason);},calls=new Map(),stacks=new Map();
  const ready=events[0];
  if(ready?.event!=='java-group-ready'||events.filter(e=>e.event==='java-group-ready').length!==1||!token(ready.traceId)||!Number.isSafeInteger(ready.pid)||ready.pid<1||!Array.isArray(ready.hooks)){fail('java-ready-invalid');return {reasons,calls,ready};}
  const hooks=new Map();for(const h of ready.hooks){if(!token(h.id)||!token(h.methodKey)||hooks.has(h.id))fail('java-ready-hook-invalid');hooks.set(h.id,h.methodKey);}
  for(const [index,event]of events.entries()){
    if(event.traceId!==ready.traceId||event.pid!==ready.pid||event.sequence!==index+1)fail('java-event-identity-or-sequence');
    if(index===0)continue;
    if(!['java-call-observed','java-enter','java-exit'].includes(event.event)){fail('java-observer-diagnostic');continue;}
    if(!token(event.invocationId)||!Number.isSafeInteger(event.threadId)||event.threadId<1||!(event.parentInvocationId===null||token(event.parentInvocationId))||hooks.get(event.hookId)!==event.methodKey){fail('java-frame-invalid');continue;}
    const call=calls.get(event.invocationId)||{};calls.set(event.invocationId,call);
    if(call[event.event])fail('java-frame-duplicate');call[event.event]={event,index};
    const stack=stacks.get(event.threadId)||[];stacks.set(event.threadId,stack);
    // long: 线程栈与唯一observed/enter/exit共同认证调用边界，缺字段不能靠undefined相等形成父子关系。
    if(event.event==='java-enter'){
      if(event.parentInvocationId!==(stack.at(-1)??null))fail('java-parent-stack-mismatch');stack.push(event.invocationId);
    }else if(event.event==='java-exit'){
      if(stack.pop()!==event.invocationId)fail('java-exit-stack-mismatch');
      if(event.outcome!=='return'||!event.returnValue||typeof event.returnValue.kind!=='string'||event.exception)fail('java-return-unverified');
      if(event.methodKey.endsWith(':void')?(event.returnValue?.kind!=='void'||Object.hasOwn(event.returnValue,'value')):event.returnValue?.kind==='void')fail('java-return-type-mismatch');
    }
  }
  for(const call of calls.values()){
    const a=call['java-call-observed'],b=call['java-enter'],c=call['java-exit'];
    if(!a||!b||!c){fail('java-call-incomplete');continue;}
    if(!(a.index<b.index&&b.index<c.index)||frameKeys.some(k=>a.event[k]!==b.event[k]||a.event[k]!==c.event[k]))fail('java-call-frame-mismatch');
  }
  if([...stacks.values()].some(s=>s.length))fail('java-call-incomplete');
  return {reasons,calls,ready};
}
