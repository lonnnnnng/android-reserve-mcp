// long: 明确构造跨线程异步完成与独立状态对象，负例只改变一个身份或边以验证拒绝串链。
export function composeCausalFixture() {
  const rows = []; let invocation = 0;
  const push = row => rows.push({ traceId: 'trace-owned', pid: 1234, sequence: rows.length + 1, ...row });
  const enter = (hookId, objectId, values, parentInvocationId = null) => {
    const row = { event: 'java-enter', hookId, invocationId: 'call-' + ++invocation, parentInvocationId, threadId: 42, methodKey: 'owned.'+hookId, receiverIdentity: { objectId, association: 'jni-object-identity-history' }, arguments: values.map(value => ({ value })) };
    push(row); return row;
  };
  const exit = row => push({ event: 'java-exit', hookId: row.hookId, invocationId: row.invocationId, parentInvocationId: row.parentInvocationId, threadId: row.threadId, methodKey: row.methodKey, outcome: 'return' });
  const call = (...args) => { const row = enter(...args); exit(row); return row; };
  for (const [kind, count, second, route, writes] of [['click','1','10','home',[['state-counter','1']]],['multi','2','15','home',[['state-counter','2'],['state-secondary','15']]],['navigate','2','15','detail',[['state-route','detail']]]]) {
    const id = 'operation-' + kind, op = enter('operation', 'owner-counter', [kind, id]);
    for (const [state, value] of writes) call('write', state, [id, value], op.invocationId);
    exit(op);
    for (const [state, value] of [['state-counter',count],['state-secondary',second],['state-route',route]]) call('render',state,[id,value]);
    call('derived','owner-counter',[id,Number(count)*2]);
    call('coroutineStart','state-counter',[id,'coroutine-'+kind,count]);
    call('coroutineComplete','state-counter',[id,'coroutine-'+kind,count]);
  }
  return rows;
}
