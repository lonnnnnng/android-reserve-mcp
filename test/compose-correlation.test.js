import test from 'node:test';
import assert from 'node:assert/strict';
import { composeChainMatches, composeExtendedChainMatches, correlateComposeCausal } from '../src/core/compose-correlation.js';

import { composeCausalFixture } from './fixtures/compose-causal.js';

function fixture({ derived = true } = {}) {
  const receiver = { objectId: 'counter' }, state = { objectId: 'state' };
  const click = { event: 'java-enter', hookId: 'click', invocationId: 'click-1', receiverIdentity: receiver, correlation: { state: 'request' } };
  const write = { event: 'java-enter', hookId: 'write', invocationId: 'write-1', parentInvocationId: 'click-1', arguments: [{ value: 1 }], receiverIdentity: state };
  const content = { event: 'java-enter', hookId: 'content', invocationId: 'content-1', receiverIdentity: receiver };
  const read = { event: 'java-exit', hookId: 'read', invocationId: 'read-1', parentInvocationId: 'content-1', returnValue: { value: 1 }, correlation: { state: 'reply-returned', requestId: 'write-1' } };
  const render = { event: 'java-enter', hookId: 'render', invocationId: 'render-1', arguments: [{ value: 1 }], receiverIdentity: receiver, correlation: { requestId: 'click-1' } };
  const renderExit = { event: 'java-exit', hookId: 'render', invocationId: 'render-1', correlation: { state: 'reply-returned' } };
  const writeExit = { event: 'java-exit', hookId: 'write', invocationId: 'write-1', outcome: 'return' };
  const renderDerived = { event: 'java-enter', hookId: 'renderDerived', arguments: [{ value: 2 }], receiverIdentity: receiver };
  return [click, write, content, read, render, renderExit, writeExit, ...(derived ? [renderDerived] : [])];
}

test('Compose基础链在没有derived配置时保持兼容', () => {
  assert.equal(composeChainMatches(fixture({ derived: false })), true);
});

test('Compose派生链要求同一receiver上的derived值', () => {
  assert.equal(composeChainMatches(fixture(), { requireDerived: true }), true);
  assert.equal(composeChainMatches(fixture({ derived: false }), { requireDerived: true }), false);
});


test('Compose显式操作、状态对象及coroutine构成完整链', () => {
  const report = correlateComposeCausal(composeCausalFixture());
  assert.equal(report.status, 'passed', JSON.stringify(report.reasons));
  assert.equal(report.operations.length, 3); assert.equal(report.chain.length, 7);
});

test('Compose拒绝缺字段、跨对象、跨操作、乱序、重复、异常返回及旧协议', () => {
  const mutations = [
    rows => { delete rows[0].traceId; },
    rows => { rows[1].traceId = 'another-trace'; },
    rows => { rows[1].pid++; },
    rows => { rows.find(r => r.hookId === 'render' && r.event === 'java-enter').receiverIdentity.objectId = 'unrelated-state'; },
    rows => { rows.find(r => r.hookId === 'coroutineComplete' && r.event === 'java-enter').arguments[1].value = 'wrong-coroutine'; },
    rows => { rows.find(r => r.hookId === 'coroutineComplete' && r.event === 'java-enter').arguments[0].value = 'operation-multi'; },
    rows => { rows.find(r => r.hookId === 'coroutineComplete' && r.event === 'java-enter').arguments[2].value = '99'; },
    rows => { rows[2].outcome = 'throw'; },
    rows => { rows.splice(2, 1); },
    rows => { [rows[0],rows[1]] = [rows[1],rows[0]]; },
    rows => { rows.splice(2, 0, structuredClone(rows[1])); },
    rows => { rows[1].parentInvocationId = 'other-call'; },
    rows => { rows[0].partial = true; },
  ];
  for (const mutate of mutations) { const rows = composeCausalFixture(); mutate(rows); assert.equal(composeExtendedChainMatches(rows), false, mutate.toString()); }
  assert.equal(composeExtendedChainMatches(fixture()), false);
});

test('Compose拒绝操作返回前快照、错误调用帧、重复coroutine及坏事件结构',()=>{
  for(const mutate of [
    rows=>{const index=rows.findIndex(r=>r.hookId==='render'&&r.event==='java-enter');const moved=rows.splice(index,2);rows.unshift(...moved);rows.forEach((r,i)=>r.sequence=i+1);},
    rows=>{rows.find(r=>r.hookId==='write'&&r.event==='java-enter').threadId=99;},
    rows=>{rows.find(r=>r.hookId==='render'&&r.event==='java-exit').methodKey='other.method';},
    rows=>{delete rows.find(r=>r.hookId==='render'&&r.event==='java-enter').parentInvocationId;},
    rows=>{for(const row of rows)if(row.hookId.startsWith('coroutine')&&row.arguments)row.arguments[1].value='reused-coroutine';},
    rows=>{rows[1].arguments[0].truncated=true;},
    rows=>{rows[1].arguments={};}, rows=>{rows[1]=null;},
  ]){const rows=composeCausalFixture();mutate(rows);assert.equal(correlateComposeCausal(rows).status,'partial');}
});
