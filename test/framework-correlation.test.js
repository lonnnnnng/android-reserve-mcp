import { ownedIdentity } from './fixtures/process-identity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createContext, framework } from '../src/actions.js';
import { waitForJob } from './job-wait.js';
import { composeCausalFixture } from './fixtures/compose-causal.js';
import { rnCausalFixture } from './fixtures/rn-causal.js';

test('Compose直接消费状态任务且不会把截断、跨进程或错误脚本判为完整链', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reserve-status-correlation-'));
  const c = await createContext({ allowedRoots: [root], workspace: root, disabled: true });
  const scriptId = '11111111-1111-4111-8111-111111111111', sessionId = '22222222-2222-4222-8222-222222222222';
  const status = () => ({ processIdentity:ownedIdentity('owned',1234), structuredContent: { operation: 'frida_session_status', parameters: { session_id: sessionId }, normalized_result: { session_id: sessionId, device_id: 'owned', pid: 1234, messages_truncated: false, messages: composeCausalFixture().map(payload => ({ script_id: scriptId, type: 'send', payload })) } } });
  try {
    for (const variant of ['complete', 'truncated', 'payload_truncated', 'type_truncated', 'description_truncated', 'stack_truncated', 'file_name_truncated', 'wrong-pid', 'script-error', 'duplicate', 'gap']) {
      const value = status(), observation = value.structuredContent.normalized_result;
      if (variant === 'truncated') observation.messages_truncated = true;
      if (variant.endsWith('_truncated')) observation.messages[0][variant] = true;
      if (variant === 'gap') observation.messages.forEach((row, index) => { if (index > 0) row.payload.sequence += 2; });
      if (variant === 'wrong-pid') observation.pid++;
      if (variant === 'script-error') observation.messages.push({ script_id: scriptId, type: 'error', description: 'capture failed' });
      if (variant === 'duplicate') observation.messages.push(observation.messages.at(-1));
      // long: 另一脚本的旧消息不属于本次采集；保留快照但不能参与当前脚本的匹配。
      observation.messages.unshift({ script_id: 'other-script', type: 'error' });
      const source = await waitForJob(c.jobs, await c.jobs.start('Frida status', async () => value));
      const job = await waitForJob(c.jobs, await framework(c, { action: 'correlate', profile: 'compose', sourceJobId: source.id, scriptId }));
      const result = JSON.parse(await fs.readFile(path.join(job.dir, 'result.json')));
      assert.equal(job.state, variant === 'complete' ? 'succeeded' : 'partial');
      assert.equal(result.source.jobId, source.id); assert.equal(result.source.messageIndices[0], 1);
      assert.deepEqual(JSON.parse(await fs.readFile(path.join(job.dir, 'correlation-input.json'))), value);
      if (variant !== 'complete') assert.deepEqual(result.chain, []);
      await assert.rejects(framework(c, { action: 'correlate', profile: 'compose', sourceJobId: source.id, path: 'also.json', scriptId }), /选择一个/);
      await assert.rejects(framework(c, { action: 'correlate', profile: 'react-native', sourceJobId: source.id, scriptId }), /operationId/);
    }
    const wrong = await waitForJob(c.jobs, await c.jobs.start('APK inspect', async () => status()));
    await assert.rejects(framework(c, { action: 'correlate', profile: 'compose', sourceJobId: wrong.id, scriptId }), /Frida status/);
    const source = await waitForJob(c.jobs, await c.jobs.start('Frida status', async () => status()));
    const missing = await waitForJob(c.jobs, await framework(c, { action: 'correlate', profile: 'compose', sourceJobId: source.id, scriptId: sessionId }));
    assert.equal(missing.state, 'failed'); assert.match(missing.error, /没有指定scriptId/);
    const invalid = status(); invalid.structuredContent.normalized_result.messages.push(null);
    const invalidSource = await waitForJob(c.jobs, await c.jobs.start('Frida status', async () => invalid));
    const invalidJob = await waitForJob(c.jobs, await framework(c, { action: 'correlate', profile: 'compose', sourceJobId: invalidSource.id, scriptId }));
    assert.equal(invalidJob.state, 'failed'); assert.match(invalidJob.error, /无效消息结构/);
    let release; const gate = new Promise(resolve => { release = resolve; });
    await c.jobs.start('hold1', async () => { await gate; return {}; }); await c.jobs.start('hold2', async () => { await gate; return {}; });
    const pending = await framework(c, { action: 'correlate', profile: 'compose', sourceJobId: source.id, scriptId });
    try {
      await fs.rename(path.join(source.dir, 'result.json'), path.join(source.dir, 'original.json'));
      await fs.symlink(path.join(invalidSource.dir, 'result.json'), path.join(source.dir, 'result.json'));
    } finally { release(); }
    const moved = await waitForJob(c.jobs, pending); assert.equal(moved.state, 'failed'); assert.match(moved.error, /越界|改变/);
  } finally { await c.close(); }
});

test('正式framework关联入口快照输入、输出缺失环节并守住预算与路径', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'reserve-correlation-')), c = await createContext({allowedRoots:[root],workspace:path.join(root,'work'),disabled:true});
  const file = path.join(root,'events.json');
  try {
    for (const [profile, events] of [['compose',composeCausalFixture()],['react-native',rnCausalFixture()]]) {
      await fs.writeFile(file,JSON.stringify({events}));
      const job = await waitForJob(c.jobs, await framework(c,{action:'correlate',profile,path:file}));
      assert.equal(job.state,'succeeded',job.error);
      const result=JSON.parse(await fs.readFile(path.join(job.dir,'result.json')));
      assert.equal(result.status,'passed'); assert.equal(result.input.sha256.length,64); assert.equal(result.source.jsonPointer,'/events');
      assert.deepEqual(JSON.parse(await fs.readFile(path.join(job.dir,'correlation-input.json'))).events,events);
    }
    await fs.writeFile(file,JSON.stringify({events:rnCausalFixture().slice(1)}));
    const partial=await waitForJob(c.jobs,await framework(c,{action:'correlate',profile:'react-native',path:file}));assert.equal(partial.state,'partial');
    await assert.rejects(framework(c,{action:'correlate',profile:'unknown',path:file}),/profile/);
    await assert.rejects(framework(c,{action:'correlate',profile:'compose',path:'/etc/hosts'}),/allowedRoots/);
    for(const oversized of [' '.repeat(4*1024*1024+1),JSON.stringify({events:composeCausalFixture(),padding:'x'.repeat(4*1024*1024)})]){
      await fs.writeFile(file,oversized);
      const huge=await waitForJob(c.jobs,await framework(c,{action:'correlate',profile:'compose',path:file}));assert.equal(huge.state,'failed');assert.match(huge.error,/4MiB/);
    }
  } finally {await c.close();}
});

test('关联任务排队期间输入改为越界链接时拒绝读取', async () => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-correlation-path-')),outside=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-correlation-outside-'));
  const c=await createContext({allowedRoots:[root],workspace:path.join(root,'work'),disabled:true});
  let release;const gate=new Promise(resolve=>{release=resolve;});
  try {
    await c.jobs.start('hold1',async()=>{await gate;return{};});await c.jobs.start('hold2',async()=>{await gate;return{};});
    const file=path.join(root,'capture.json'),other=path.join(outside,'capture.json');
    await fs.writeFile(file,JSON.stringify({events:rnCausalFixture()}));await fs.writeFile(other,'{"secret":"must-not-read"}');
    const pending=await framework(c,{action:'correlate',profile:'react-native',path:file});
    await fs.rename(file,file+'.original');await fs.symlink(other,file);release();
    const done=await waitForJob(c.jobs,pending);assert.equal(done.state,'failed');assert.match(done.error,/allowedRoots/);
    assert.equal(await fs.stat(path.join(done.dir,'correlation-input.json')).then(()=>true).catch(()=>false),false);
  } finally {release();await c.close();}
});
