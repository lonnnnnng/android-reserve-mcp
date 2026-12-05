import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Jobs } from '../src/core/jobs.js';
import { waitForJob } from './job-wait.js';

const barrier = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
async function fixture() { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reserve-job-publication-')); const jobs = new Jobs(root); await jobs.init(); return { root, jobs }; }

test('诊断和终态提交期间查询保持running，发布后本地与磁盘立即一致', { timeout: 10000 }, async t => {
  const { root, jobs } = await fixture(), reader = new Jobs(root);
  await reader.init();
  const writing = barrier(), diagnostic = barrier(), saving = barrier(), commit = barrier();
  const originalWrite = fs.writeFile, originalSave = jobs.save.bind(jobs);
  t.mock.method(fs, 'writeFile', async (file, ...args) => {
    if (String(file).startsWith(root) && String(file).endsWith('/error.json')) { writing.resolve(); await diagnostic.promise; }
    return originalWrite.call(fs, file, ...args);
  });
  jobs.save = async job => { if (job.state === 'failed') { saving.resolve(); await commit.promise; } return originalSave(job); };
  try {
    const initial = await jobs.start('diagnostic', async () => { throw Object.assign(new Error('owned failure'), { diagnostic: { message: 'full diagnostic' } }); });
    await writing.promise;
    for (const source of [jobs, reader]) assert.equal((await source.get(initial.id)).state, 'running');
    assert.equal((await jobs.list())[0].finishedAt, undefined);
    diagnostic.resolve(); await saving.promise;
    assert.equal((await jobs.get(initial.id)).state, 'running');
    assert.equal((await reader.get(initial.id)).errorArtifact, undefined);
    commit.resolve();
    const done = await waitForJob(jobs, initial), persisted = await reader.get(initial.id);
    assert.equal(done.state, 'failed'); assert.equal(done.errorArtifact, 'error.json'); assert.ok(done.finishedAt);
    assert.deepEqual(jobs.summary(done), jobs.summary(persisted));
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(done.dir, done.errorArtifact))), { message: 'full diagnostic' });
  } finally { diagnostic.resolve(); commit.resolve(); await jobs.close(); await reader.close(); }
});

test('成功结果在终态保存后才可见，诊断写失败不返回不存在的产物', async t => {
  const { root, jobs } = await fixture(), saving = barrier(), commit = barrier(), save = jobs.save.bind(jobs);
  jobs.save = async job => { if (job.state === 'succeeded') { saving.resolve(); await commit.promise; } return save(job); };
  try {
    const initial = await jobs.start('success', async () => ({ value: 46 })); await saving.promise;
    assert.equal((await jobs.get(initial.id)).state, 'running'); commit.resolve();
    const done = await waitForJob(jobs, initial); assert.equal(done.state, 'succeeded'); assert.ok(done.finishedAt);
    assert.equal(JSON.parse(await fs.readFile(path.join(done.dir, done.result))).value, 46);
    const write = fs.writeFile;
    t.mock.method(fs, 'writeFile', async (file, ...args) => {
      if (String(file).startsWith(root) && String(file).endsWith('/error.json')) throw new Error('owned diagnostic disk failure');
      return write.call(fs, file, ...args);
    });
    const failed = await waitForJob(jobs, await jobs.start('diagnostic-failure', async () => { throw Object.assign(new Error('business failure'), { diagnostic: {} }); }));
    assert.equal(failed.state, 'failed'); assert.equal(failed.errorArtifact, undefined);
    assert.match(failed.error, /business failure/); assert.match(failed.diagnosticError, /disk failure/); assert.ok(failed.finishedAt);
  } finally { commit.resolve(); await jobs.close(); }
});

test('终态落盘失败释放执行槽，但退出必须报告持久化未确认', async () => {
  const { jobs } = await fixture(), save = jobs.save.bind(jobs), gate = barrier(), entered = barrier();
  jobs.save = async job => { if (job.label === 'broken-save' && job.finishedAt) throw new Error('owned terminal disk failure'); return save(job); };
  try {
    const first = await jobs.start('broken-save', async () => { entered.resolve(); await gate.promise; return {}; });
    await entered.promise;
    const second = await jobs.start('holding', async () => { await gate.promise; return {}; });
    const third = await jobs.start('queued', async () => ({ value: 3 })); assert.equal(third.state, 'queued');
    gate.resolve();
    const failed = await waitForJob(jobs, first);
    assert.equal(failed.state, 'failed'); assert.equal(failed.recordedState, 'succeeded'); assert.match(failed.persistenceError, /disk failure/);
    assert.equal((await waitForJob(jobs, second)).state, 'succeeded'); assert.equal((await waitForJob(jobs, third)).state, 'succeeded');
    const report = await jobs.close(); assert.equal(report.closed, false); assert.match(report.warning, /持久化/); assert.equal(jobs.running.size, 0);
  } finally { gate.resolve(); await jobs.close(); }
});

test('排队cancel与close并发只释放一次预留并等待同一终态提交', async () => {
  const { jobs } = await fixture(), gate = barrier(), saving = barrier(), commit = barrier(), save = jobs.save.bind(jobs);
  let canceled = 0, executions = 0;
  jobs.save = async job => { if (job.label === 'queued' && job.state === 'canceled') { saving.resolve(); await commit.promise; } return save(job); };
  try {
    await jobs.start('holding-1', async () => { await gate.promise; return {}; });
    await jobs.start('holding-2', async () => { await gate.promise; return {}; });
    const initial = await jobs.start('queued', async () => { executions++; return {}; }, { onQueuedCancel() { canceled++; } });
    const cancel = jobs.cancel(initial.id); await saving.promise;
    const repeat = jobs.cancel(initial.id), closing = jobs.close();
    assert.equal(canceled, 1); assert.equal((await jobs.get(initial.id)).state, 'queued');
    gate.resolve(); commit.resolve();
    assert.equal((await cancel).state, 'canceled'); assert.equal((await repeat).state, 'canceled'); assert.equal((await closing).closed, true);
    assert.equal(canceled, 1); assert.equal(executions, 0); assert.ok((await jobs.get(initial.id)).finishedAt);
  } finally { gate.resolve(); commit.resolve(); await jobs.close(); }
});

test('登记期间取消及首次落盘失败不会执行或遗留queued预留', async () => {
  for(const mode of ['cancel','save-failure']) {
    const {jobs}=await fixture(), gate=barrier(), ready=barrier(),save=jobs.save.bind(jobs);
    let id,executed=0,released=0;
    jobs.save=async job=>{if(job.state==='queued'){id=job.id;ready.resolve();await gate.promise;if(mode==='save-failure')throw new Error('initial disk failure');}return save(job);};
    const start=jobs.start('registering',async()=>{executed++;return{};},{onQueuedCancel(){released++;}});
    const outcome=start.catch(error=>error); await ready.promise;
    assert.deepEqual(await jobs.list(),[]);
    const cancellation=mode==='cancel'?jobs.cancel(id):null;
    gate.resolve();const result=await outcome;
    if(cancellation){assert.equal((await cancellation).state,'canceled');assert.equal(result.state,'canceled');}
    else {assert.match(result.message,/disk failure/);assert.equal(jobs.records.has(id),false);}
    assert.equal(executed,0);assert.equal(released,1);assert.equal((await jobs.close()).closed,true);
  }
});

test('运行前保存失败或取消释放预留，空值拒绝仍发布完整失败终态',async()=>{
  for(const mode of ['save-failure','cancel','null']) {
    const {jobs}=await fixture(), gate=barrier(), ready=barrier(),save=jobs.save.bind(jobs);
    let executed=0,released=0;
    jobs.save=async job=>{if(job.state==='running'){ready.resolve();await gate.promise;if(mode==='save-failure')throw new Error('running disk failure');}return save(job);};
    const initial=await jobs.start(mode,async()=>{executed++;throw null;},{onQueuedCancel(){released++;}});await ready.promise;
    if(mode==='cancel')await jobs.cancel(initial.id);gate.resolve();
    const result=await waitForJob(jobs,initial);assert.ok(result.finishedAt);assert.equal(result.state,mode==='cancel'?'canceled':'failed');
    assert.equal(executed,mode==='null'?1:0);assert.equal(released,mode==='null'?0:1);assert.equal(jobs.running.size,0);await jobs.close();
  }
});

test('同步排队取消与close等待同一提交，owner账本失败仍返回清理报告',async t=>{
  const {root,jobs}=await fixture(),gate=barrier();let releases=0;
  await jobs.start('hold1',async()=>{await gate.promise;return{};});await jobs.start('hold2',async()=>{await gate.promise;return{};});
  const queued=await jobs.start('queued',async()=>({}),{onQueuedCancel(){releases++;}});
  const cancel=jobs.cancel(queued.id),closing=jobs.close();gate.resolve();assert.equal((await cancel).state,'canceled');assert.equal((await closing).closed,true);assert.equal(releases,1);
  const another=new Jobs(root);await another.init();const write=fs.writeFile;
  t.mock.method(fs,'writeFile',async(file,...args)=>{if(file===another.ownerFile)throw new Error('owner disk failure');return write.call(fs,file,...args);});
  const report=await another.close();assert.equal(report.closed,false);assert.match(report.warning,/owner disk failure/);
});

test('操作返回后写产物期间的新取消保留资源结果与续读入口',async t=>{
 const {jobs}=await fixture(),original=fs.writeFile;let canceled=false;
 t.mock.method(fs,'writeFile',async(file,...args)=>{if(String(file).endsWith('/result.json')){canceled=true;for(const controller of jobs.running.values())controller.abort();}return original(file,...args);});
 try{const initial=await jobs.start('committed resource',async()=>({sessionId:'owned'})),job=await waitForJob(jobs,initial);assert.ok(canceled);assert.equal(job.state,'succeeded');assert.equal(jobs.summary(job).nextSteps[0].arguments.path,'result.json');}finally{await jobs.close();}
});
