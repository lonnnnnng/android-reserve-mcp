// long: Compose链路必须同时满足点击、状态写入、重组读取和渲染回调，避免只凭单个方法事件下结论。
export function composeChainMatches(events, { requireDerived = false } = {}) {
  const click = events.find(row => row.event === 'java-enter' && row.hookId === 'click' && row.correlation?.state === 'request');
  if (!click) return false;
  const write = events.find(row => row.event === 'java-enter' && row.hookId === 'write' && row.parentInvocationId === click.invocationId && row.arguments[0]?.value === 1);
  const content = events.find(row => row.event === 'java-enter' && row.hookId === 'content' && row.receiverIdentity?.objectId === click.receiverIdentity?.objectId);
  if (!write || !content) return false;
  const read = events.find(row => row.event === 'java-exit' && row.hookId === 'read' && row.parentInvocationId === content.invocationId && row.returnValue?.value === 1 && row.correlation?.state === 'reply-returned' && row.correlation.requestId === write.invocationId);
  const render = events.find(row => row.event === 'java-enter' && row.hookId === 'render' && row.arguments[0]?.value === 1 && row.correlation?.requestId === click.invocationId);
  const derived = !requireDerived || events.some(row => row.event === 'java-enter' && row.hookId === 'renderDerived' && row.arguments[0]?.value === 2 && row.receiverIdentity?.objectId === click.receiverIdentity?.objectId);
  return !!(read && render && derived && events.some(row => row.event === 'java-exit' && row.invocationId === render.invocationId && row.correlation?.state === 'reply-returned') && events.some(row => row.event === 'java-exit' && row.invocationId === write.invocationId && row.outcome === 'return'));
}

// long: 新协议以状态receiver、操作ID和coroutine ID关联；旧的值/时序报告只能作为历史场景证据。
export function composeExtendedChainMatches(events, options = {}) {
  return correlateComposeCausal(events, options).status === 'passed';
}

export function correlateComposeCausal(events, { requireNavigation = true, requireMultiState = true, requireCoroutine = true, expectedRoute = 'detail' } = {}) {
  const reasons = [], chain = [], operations = [];
  const fail = reason => { if (!reasons.includes(reason)) reasons.push(reason); };
  const validId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9:._-]{1,199}$/.test(value);
  if (!Array.isArray(events) || !events.length || events.length > 4000) return { status: 'partial', partial: true, reasons: ['events-missing-or-budget'], chain: [], operations: [] };
  const scope = events[0] || {};
  if (!validId(scope?.traceId) || !Number.isSafeInteger(scope?.pid) || scope.pid < 1) fail('trace-or-process-missing');
  let sequence = 0;
  const enters = new Map(), exits = new Map();
  for (const row of events) {
    if (!row || row.traceId !== scope.traceId || row.pid !== scope.pid) { fail('mixed-trace-or-process'); continue; }
    if (!Number.isSafeInteger(row.sequence) || row.sequence <= sequence) fail('duplicate-or-out-of-order-event');
    // long: helper从1连续编号；缺号可能隐藏另一操作或失败事件，不能仅凭剩余边完整就通过。
    if (row.sequence !== sequence + 1) fail('event-sequence-gap');
    sequence = row.sequence;
    if (row.partial || row.observationFailed || /budget|identity-history-lost|setup-error/.test(row.event || '')) fail('capture-incomplete');
    if (!['java-enter', 'java-exit'].includes(row.event)) continue;
    if (!Array.isArray(row.arguments) && row.event === 'java-enter' || !Object.hasOwn(row, 'parentInvocationId') || !Number.isSafeInteger(row.threadId) || row.threadId < 1 || typeof row.methodKey !== 'string' || !row.methodKey) fail('invalid-call-frame');
    if (Array.isArray(row.arguments) && row.arguments.some(arg => !arg || arg.truncated)) fail('argument-snapshot-incomplete');
    if (!validId(row.invocationId)) fail('invocation-id-missing');
    const map = row.event === 'java-enter' ? enters : exits;
    if (map.has(row.invocationId)) fail('duplicate-invocation');
    map.set(row.invocationId, row);
  }
  const returned = row => {
    const end = exits.get(row?.invocationId);
    return end && end.hookId === row.hookId && end.outcome === 'return' && end.sequence > row.sequence && end.parentInvocationId === row.parentInvocationId && end.threadId === row.threadId && end.methodKey === row.methodKey;
  };
  for (const [id, row] of enters) if (!returned(row)) fail('missing-or-invalid-return');
  for (const id of exits.keys()) if (!enters.has(id)) fail('orphan-return');
  const object = row => row?.receiverIdentity?.association === 'jni-object-identity-history' && validId(row.receiverIdentity.objectId) ? row.receiverIdentity.objectId : null;
  const args = row => Array.isArray(row?.arguments) ? row.arguments.map(arg => arg?.value) : [];
  const rows = [...enters.values()], roots = rows.filter(row => row.hookId === 'operation');
  const kinds = ['click', ...(requireMultiState ? ['multi'] : []), ...(requireNavigation ? ['navigate'] : [])];
  if (roots.length !== kinds.length) fail('operation-count-mismatch');
  const seen = new Set(), coroutineIds = new Set(), stateIds = {}, owner = object(roots[0]);
  if (!owner) fail('operation-receiver-missing');
  let previousEnd = 0;
  for (let i = 0; i < roots.length; i++) {
    const root = roots[i], [kind, operationId] = args(root);
    if (kind !== kinds[i] || !validId(operationId) || seen.has(operationId)) fail('operation-identity-or-order');
    seen.add(operationId);
    if (object(root) !== owner || root.parentInvocationId != null || root.sequence <= previousEnd) fail('operation-receiver-or-overlap');
    const writes = rows.filter(row => row.hookId === 'write' && args(row)[0] === operationId);
    const expected = kind === 'click' ? [['counter', '1']] : kind === 'multi' ? [['counter', '2'], ['secondary', '15']] : [['route', expectedRoute]];
    if (writes.length !== expected.length) fail('state-write-count');
    let lastWrite = root.sequence;
    for (const [name, value] of expected) {
      const matching = writes.filter(row => args(row)[1] === value), write = matching[0], stateId = object(write);
      if (matching.length !== 1 || !stateId || write.parentInvocationId !== root.invocationId || write.threadId !== root.threadId || write.sequence <= root.sequence || !returned(write) || exits.get(write.invocationId).sequence >= (exits.get(root.invocationId)?.sequence || 0)) { fail('state-write-not-owned'); continue; }
      if (stateIds[name] && stateIds[name] !== stateId || Object.entries(stateIds).some(([key, id]) => key !== name && id === stateId)) fail('state-object-mismatch');
      stateIds[name] = stateId;
      lastWrite = Math.max(lastWrite, exits.get(write.invocationId).sequence);
      const renders = rows.filter(row => row.hookId === 'render' && args(row)[0] === operationId && object(row) === stateId);
      if (renders.length !== 1 || args(renders[0])[1] !== value || renders[0].sequence <= lastWrite) fail('state-render-missing-or-conflicting');
      else chain.push({ from: write.invocationId, to: renders[0].invocationId, relation: 'state-write-to-commit', operationId, stateId });
    }
    const counterValue = kind === 'click' ? '1' : '2';
    const counterRender = rows.filter(row => row.hookId === 'render' && args(row)[0] === operationId && object(row) === stateIds.counter && args(row)[1] === counterValue);
    const derived = rows.filter(row => row.hookId === 'derived' && args(row)[0] === operationId);
    if (counterRender.length !== 1 || derived.length !== 1 || object(derived[0]) !== owner || args(derived[0])[1] !== Number(counterValue) * 2 || derived[0].sequence <= (counterRender[0]?.sequence || Infinity)) fail('derived-commit-mismatch');
    if (requireCoroutine) {
      const starts = rows.filter(row => row.hookId === 'coroutineStart' && args(row)[0] === operationId);
      const ends = rows.filter(row => row.hookId === 'coroutineComplete' && args(row)[0] === operationId);
      const start = starts[0], end = ends[0], coroutineId = start && args(start)[1];
      if (coroutineIds.has(coroutineId)) fail('coroutine-id-reused');
      coroutineIds.add(coroutineId);
      if (starts.length !== 1 || ends.length !== 1 || !validId(coroutineId) || args(end)[1] !== coroutineId || object(start) !== stateIds.counter || object(end) !== stateIds.counter || args(start)[2] !== counterValue || args(end)[2] !== counterValue || start.sequence <= lastWrite || end.sequence <= (exits.get(start?.invocationId)?.sequence || Infinity)) fail('coroutine-identity-or-state-mismatch');
      else chain.push({ from: start.invocationId, to: end.invocationId, relation: 'same-coroutine-completed', operationId, coroutineId, stateId: stateIds.counter });
    }
    for (const row of rows.filter(row => row !== root && args(row)[0] === operationId && row.hookId !== 'write')) {
      if (row.sequence <= (exits.get(root.invocationId)?.sequence || Infinity) || row.parentInvocationId !== null) fail('async-event-before-operation-return-or-parent');
    }
    const owned = rows.filter(row => row === root || args(row)[0] === operationId);
    previousEnd = Math.max(...owned.map(row => exits.get(row.invocationId)?.sequence || 0));
    operations.push({ kind, operationId, invocationId: root.invocationId });
  }
  for (const { kind, operationId } of operations) {
    const expected = { counter: kind === 'click' ? '1' : '2', secondary: kind === 'click' ? '10' : '15', route: kind === 'navigate' ? expectedRoute : 'home' };
    const renders = rows.filter(row => row.hookId === 'render' && args(row)[0] === operationId);
    if (renders.length !== 3) fail('render-snapshot-count');
    for (const [name, value] of Object.entries(expected)) {
      if (stateIds[name] && renders.filter(row => object(row) === stateIds[name] && args(row)[1] === value).length !== 1) fail('render-snapshot-state-mismatch');
    }
  }
  for (const row of rows) {
    if (row.hookId !== 'operation' && !seen.has(args(row)[0])) fail('unowned-operation-event');
    if (!['operation','write','render','derived','coroutineStart','coroutineComplete'].includes(row.hookId)) fail('unknown-fixture-hook');
    if (row.hookId === 'render' && !Object.values(stateIds).includes(object(row))) fail('render-state-object-mismatch');
  }
  return { status: reasons.length ? 'partial' : 'passed', partial: reasons.length > 0, contract: 'compose-owned-v1', scope: { traceId: scope.traceId, pid: scope.pid }, reasons, operations, stateIds, chain: reasons.length ? [] : chain,
    limitation: '仅验证自有fixture显式操作、同脚本JNI状态包装对象身份和SideEffect提交标记；不是任意Compose应用的数据流恢复' };
}
