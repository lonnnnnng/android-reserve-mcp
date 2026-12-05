import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createContext, framework } from '../src/actions.js';
import { waitForJob } from './job-wait.js';
import { composeCausalFixture } from './fixtures/compose-causal.js';
import { rnCausalFixture } from './fixtures/rn-causal.js';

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
    await fs.writeFile(file,' '.repeat(4*1024*1024+1));
    const huge=await waitForJob(c.jobs,await framework(c,{action:'correlate',profile:'compose',path:file}));assert.equal(huge.state,'failed');assert.match(huge.error,/4MiB/);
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
