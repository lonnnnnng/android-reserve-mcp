import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createContext,device,framework} from '../src/actions.js';
import {waitForJob} from './job-wait.js';
import {ownedIdentity} from './fixtures/process-identity.js';
import {parseRnLogcatCapture} from '../src/core/rn-cdp.js';
import {WINDOW_TAG,WINDOW_TTL_MS} from '../src/core/logcat-window.js';

const operationId='rn-operation-123', packageName='com.facebook.react.uiapp';
const row=(tag,message,pid=42)=>`12-06 14:00:00.100 ${pid} 44 I ${tag}: ${message}`;
const stages=()=>[
  row('ReactNativeJS','RN_CHAIN_STAGE jsi-call '+operationId),
  row('RNReserveCausal','native-marker=RN_NATIVE_MARKER:'+operationId),
  row('ReactNativeJS','RN_CHAIN_STAGE native-echo '+operationId),
  row('RNReserveFabric','fabric-operation='+operationId+' view=9'),
  row('ReactNativeJS','RN_CHAIN_STAGE fabric-ack '+operationId),
  row('ReactNativeJS','RN_CHAIN_STAGE render-commit '+operationId+' sequence=1')
];
const args={action:'logcat-start',serial:'owned',pid:42,packageName,captureProfile:'rn-owned-v3',allowLogMarker:true};
async function fixture() {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-logcat-window-'));
  const state={lines:stages(),calls:[],identity:{...ownedIdentity(),packageName,cmdline:packageName},truncate:false,loseBegin:false};
  const c=await createContext({workspace:root,allowedRoots:[root],disabled:true,adb:async(serial,parameters)=>{
    state.calls.push(parameters);
    if(parameters[0]==='shell') state.lines.push(row(WINDOW_TAG,parameters.at(-1),2000));
    if(state.cancelOnMark && parameters[0]==='shell') state.cancelOnMark();
    let lines=state.lines;
    if(parameters[0]==='logcat') {
      const tags=parameters.slice(parameters.indexOf('-s')+1).map(s=>s.split(':')[0]);
      lines=lines.filter(line=>tags.some(tag=>line.includes(' I '+tag+':')));
      if(state.hideBegin>0){state.hideBegin--;lines=lines.filter(line=>!line.includes('AR_WINDOW_BEGIN:'));}
      if(state.hideEnd>0){state.hideEnd--;lines=lines.filter(line=>!line.includes('AR_WINDOW_END:'));}
      if(state.changeOnDump)state.identity.starttime='200';
    }
    if(state.loseBegin) lines=lines.filter(line=>!line.includes('AR_WINDOW_BEGIN:'));
    return {code:0,stdout:lines.join('\n'),stderr:'',truncated:state.truncate,timedOut:false,canceled:false,exitSignal:null};
  }});
  c.processIdentity=async()=>structuredClone(state.identity);
  const result=async start=>{const job=await waitForJob(c.jobs,await start);return {job,value:job.result?JSON.parse(await fs.readFile(path.join(job.dir,job.result))):null};};
  return {c,state,result,start:()=>result(device(c,args)),stop:id=>result(device(c,{action:'logcat-stop',sessionId:id}))};
}

test('新鲜窗口只关联边界内六阶段，保留真实行号和进程身份',async()=>{
  const f=await fixture();
  try {
    const opened=await f.start(); assert.equal(opened.job.state,'succeeded',opened.job.error);
    f.state.lines.push(...stages());
    const captured=await f.stop(opened.value.sessionId); assert.equal(captured.job.state,'succeeded',captured.job.error);
    // long: 窗口前后各放同ID的完整旧链，避免仅靠去重或PID让测试假通过。
    captured.value.stdout+='\n'+stages().join('\n');
    const parsed=parseRnLogcatCapture(captured.value,{operationId,captureId:captured.job.id});
    assert.deepEqual(parsed.reasons,[]); assert.equal(parsed.events.length,6);
    assert.deepEqual(parsed.events.map(e=>e.sequence),[8,9,10,11,12,13]);
    const linked=await f.result(framework(f.c,{action:'correlate',profile:'react-native',sourceJobId:captured.job.id,operationId}));
    assert.equal(linked.job.state,'succeeded',linked.job.error);assert.equal(linked.value.chain.length,5);
    assert.equal(linked.value.source.window.beginLine,7);
    assert.deepEqual(linked.value.source.processIdentity,f.state.identity);
    assert.ok(f.state.calls.every(a=>!a.includes('-c')&&!a.some(v=>v.startsWith('--pid'))));
    await assert.rejects(device(f.c,{action:'logcat-stop',sessionId:opened.value.sessionId}),/不存在/);
  } finally {await f.c.close();}
});

test('缺失/重复/反序边界、串窗口、代次不符、超时与异常输出均拒绝完整链',async()=>{
  const f=await fixture();
  try {
    const opened=await f.start();f.state.lines.push(...stages());const good=(await f.stop(opened.value.sessionId)).value;
    const mutations=[
      ['logcat-window-boundaries-invalid',d=>{d.stdout=d.stdout.replace('AR_WINDOW_BEGIN:','AR_WINDOW_MISSING:');}],
      ['logcat-window-boundaries-invalid',d=>{d.stdout+='\n'+d.capture.window.begin;}],
      ['logcat-window-boundaries-invalid',d=>{d.stdout=d.stdout.split('\n').reverse().join('\n');}],
      ['logcat-window-boundaries-invalid',d=>{d.capture.window.id='00000000-0000-0000-0000-000000000001';}],
      ['logcat-window-process-mismatch',d=>{d.capture.window.identityAfter.starttime='200';}],
      ['logcat-window-process-mismatch',d=>{d.capture.window.identityAfter.bootId='00000000-0000-0000-0000-000000000002';}],
      ['logcat-window-expired',d=>{d.capture.window.elapsedMs=WINDOW_TTL_MS+1;}],
      ['logcat-capture-incomplete',d=>{d.truncated=true;}],
      ['logcat-capture-incomplete',d=>{d.timedOut=true;}],
      ['logcat-capture-incomplete',d=>{d.canceled=true;}],
      ['logcat-capture-incomplete',d=>{d.code=1;}],
      ['logcat-capture-incomplete',d=>{d.exitSignal='SIGTERM';}],
      ['logcat-pid-or-tag',d=>{d.stdout=d.stdout.replaceAll('42 44','99 44');}],
      ['logcat-pid-or-tag',d=>{d.stdout=d.stdout.replaceAll('RNReserveFabric:','WrongTag:');}]
    ];
    for(const [reason,mutate] of mutations){
      const value=structuredClone(good);mutate(value);
      assert.ok(parseRnLogcatCapture(value,{operationId,captureId:'capture-owned'}).reasons.includes(reason),reason);
      const source=await f.result(f.c.jobs.start('ADB logcat',async()=>value));
      const linked=await f.result(framework(f.c,{action:'correlate',profile:'react-native',sourceJobId:source.job.id,operationId}));
      assert.equal(linked.job.state,'partial',reason);assert.deepEqual(linked.value.chain,[],reason);
    }
  } finally {await f.c.close();}
});

test('窗口外旧链不补齐本次缺失阶段，滚落边界产生partial',async()=>{
  const f=await fixture();
  try {
    const opened=await f.start();f.state.lines.push(...stages().slice(0,5));const captured=await f.stop(opened.value.sessionId);
    const linked=await f.result(framework(f.c,{action:'correlate',profile:'react-native',sourceJobId:captured.job.id,operationId}));
    assert.equal(linked.job.state,'partial');assert.deepEqual(linked.value.chain,[]);
    const second=await f.start();f.state.loseBegin=true;const lost=await f.stop(second.value.sessionId);
    assert.equal(lost.job.state,'partial');assert.ok(lost.value.reasons.includes('logcat-window-boundaries-invalid'));
  } finally {await f.c.close();}
});

test('缺少显式授权、跨包或身份替换不得写入或复用窗口',async()=>{
  const f=await fixture();
  try {
    await assert.rejects(device(f.c,{...args,allowLogMarker:false}),/allowLogMarker/);
    await assert.rejects(device(f.c,{...args,packageName:'third.party.app'}),/RNTester/);
    await assert.rejects(device(f.c,{...args,action:'logcat'}),/仅用于/);
    assert.equal(f.state.calls.length,0);
    const opened=await f.start();
    await assert.rejects(device(f.c,{action:'logcat-stop',sessionId:opened.value.sessionId,serial:'other'}),/沿用/);
    f.state.identity.starttime='200';const changed=await f.stop(opened.value.sessionId);
    assert.equal(changed.job.state,'failed');assert.match(changed.job.error,/身份改变/);
    assert.equal(f.c.logcatWindows.size,0);
  } finally {await f.c.close();}
});

test('取消排队/执行中的开始窗口释放预留，截断和过期不得返回ready',async()=>{
  const f=await fixture();let release;
  try {
    const gate=new Promise(resolve=>{release=resolve;});
    await f.c.jobs.start('hold1',async()=>{await gate;return{};});await f.c.jobs.start('hold2',async()=>{await gate;return{};});
    const pending=await device(f.c,args);assert.equal(f.c.logcatWindows.size,1);
    await f.c.jobs.cancel(pending.id);assert.equal(f.c.logcatWindows.size,0);release();
    await Promise.all([...f.c.jobs.running.values()].map(c=>c.completion));
    f.state.cancelOnMark=()=>{for(const controller of f.c.jobs.running.values())controller.abort();};
    const canceled=await f.start();assert.equal(canceled.job.state,'canceled');assert.equal(f.c.logcatWindows.size,0);
    f.state.cancelOnMark=null;f.state.truncate=true;
    const truncated=await f.start();assert.equal(truncated.job.state,'failed');assert.equal(f.c.logcatWindows.size,0);
    f.state.truncate=false;const opened=await f.start();f.c.logcatWindows.get(opened.value.sessionId).started-=WINDOW_TTL_MS+1;
    await assert.rejects(device(f.c,{action:'logcat-stop',sessionId:opened.value.sessionId}),/过期/);
  } finally {release?.();await f.c.close();}
});

test('边界延迟可见有限重读，每侧仅写一次且不被无关main日志挤出',async()=>{
  const f=await fixture();
  try {
    f.state.hideBegin=1;const opened=await f.start();assert.equal(opened.job.state,'succeeded',opened.job.error);
    f.state.lines.push(...Array.from({length:600},()=>row('OtherTag','unrelated')),...stages());f.state.hideEnd=1;
    const stopped=await f.stop(opened.value.sessionId);assert.equal(stopped.job.state,'succeeded',stopped.job.error);
    assert.equal(f.state.calls.filter(a=>a[0]==='shell').length,2);
    assert.ok(f.state.calls.filter(a=>a[0]==='shell').every(a=>!a.includes('-b')));
    assert.ok(f.state.calls.filter(a=>a[0]==='logcat').every(a=>!a.includes('-t')));
    assert.deepEqual(parseRnLogcatCapture(stopped.value,{operationId,captureId:'capture-owned'}).reasons,[]);
  } finally {await f.c.close();}
});

test('队列拒收停止任务后可重试，并发停止与已接收取消只消费一次',async()=>{
  const f=await fixture();let release;const original=f.c.jobs.start;
  try {
    const opened=await f.start();
    f.c.jobs.start=async()=>{throw new Error('等待任务过多');};
    await assert.rejects(device(f.c,{action:'logcat-stop',sessionId:opened.value.sessionId}),/等待任务/);
    assert.equal(f.c.logcatWindows.size,1);f.c.jobs.start=original;
    const save=f.c.jobs.save;
    f.c.jobs.save=async function(job){if(job.label==='ADB logcat')throw new Error('登记写盘失败');return save.call(this,job);};
    try{await assert.rejects(device(f.c,{action:'logcat-stop',sessionId:opened.value.sessionId}),/登记写盘失败/);}
    finally{f.c.jobs.save=save;}
    assert.equal(f.c.logcatWindows.size,1);assert.equal(f.state.calls.filter(a=>a[0]==='shell').length,1);
    const gate=new Promise(resolve=>{release=resolve;});
    await f.c.jobs.start('hold1',async()=>{await gate;return{};});await f.c.jobs.start('hold2',async()=>{await gate;return{};});
    const accepted=await device(f.c,{action:'logcat-stop',sessionId:opened.value.sessionId});
    await assert.rejects(device(f.c,{action:'logcat-stop',sessionId:opened.value.sessionId}),/正在停止/);
    await f.c.jobs.cancel(accepted.id);assert.equal(f.c.logcatWindows.size,0);
  } finally {f.c.jobs.start=original;release?.();await f.c.close();}
});

test('排队或身份读取跨期限不会写标记，读取结束代次改变拒绝',async()=>{
  const f=await fixture();let release;
  try {
    const gate=new Promise(resolve=>{release=resolve;});
    await f.c.jobs.start('hold1',async()=>{await gate;return{};});await f.c.jobs.start('hold2',async()=>{await gate;return{};});
    const queued=await device(f.c,args);for(const entry of f.c.logcatWindows.values())entry.started-=WINDOW_TTL_MS+1;
    release();const expired=await f.result(queued);assert.equal(expired.job.state,'failed');assert.equal(f.state.calls.length,0);
    const opened=await f.start(),entry=f.c.logcatWindows.get(opened.value.sessionId),identity=f.c.processIdentity;
    f.c.processIdentity=async()=>{entry.started-=WINDOW_TTL_MS+1;return identity();};
    const stopped=await f.stop(opened.value.sessionId);assert.equal(stopped.job.state,'failed');assert.equal(f.state.calls.filter(a=>a[0]==='shell').length,1);
    f.c.processIdentity=identity;const another=await f.start();f.state.changeOnDump=true;
    const changed=await f.stop(another.value.sessionId);assert.equal(changed.job.state,'failed');assert.match(changed.job.error,/身份改变/);
  } finally {release?.();await f.c.close();}
});

test('窗口内行预算与512KB读取预算分别拒绝，结束标记持续不可见降级',async()=>{
  const f=await fixture();
  try {
    const opened=await f.start();f.state.lines.push(...stages());
    const limited=await f.result(device(f.c,{action:'logcat-stop',sessionId:opened.value.sessionId,limit:1}));
    assert.equal(limited.job.state,'partial');assert.ok(limited.value.reasons.includes('logcat-window-line-budget'));
    const second=await f.start();f.state.hideEnd=4;const missing=await f.stop(second.value.sessionId);
    assert.equal(missing.job.state,'partial');assert.ok(missing.value.reasons.includes('logcat-window-boundaries-invalid'));
    f.state.hideEnd=0;const third=await f.start();f.state.lines.push(row('ReactNativeJS','x'.repeat(512001)));
    const large=await f.stop(third.value.sessionId);assert.equal(large.job.state,'failed');assert.match(large.job.error,/预算/);
  } finally {await f.c.close();}
});
