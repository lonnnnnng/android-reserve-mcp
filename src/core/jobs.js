import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { evidenceForJob } from './evidence.js';
import { run } from './process.js';
import { withDeadline } from './deadline.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const errorText = error => { try { return String(error?.message ?? error).slice(0,1600); } catch { return '未知任务错误'; } };
let currentEpoch;
async function processEpoch(pid) {
  const result = await run('ps', ['-p', String(pid), '-o', 'lstart='], { timeoutMs: 2000, maxBytes: 1024, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } });
  return result.code === 0 && !result.truncated && !result.timedOut ? result.stdout.trim() || null : null;
}

export class Jobs {
  constructor(workspace, { closeTimeoutMs = 10000 } = {}) {
    this.root = path.join(workspace, 'jobs'); this.ownerRoot = path.join(workspace, '.instances');
    this.instanceId = randomUUID(); this.running = new Map(); this.queue = []; this.records = new Map(); this.registrations = new Map();
    this.canceling = new Map(); this.persistenceFailures = new Map();
    this.closeTimeoutMs = closeTimeoutMs; this.closing = null;
  }
  async init() {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    await fs.mkdir(this.ownerRoot, { recursive: true, mode: 0o700 });
    currentEpoch ||= processEpoch(process.pid).catch(() => null);
    this.owner = { instanceId: this.instanceId, pid: process.pid, processEpoch: await currentEpoch, state: 'active', createdAt: new Date().toISOString() };
    this.ownerFile = path.join(this.ownerRoot, this.instanceId + '.json');
    await fs.writeFile(this.ownerFile, JSON.stringify(this.owner), { flag: 'wx', mode: 0o600 });
  }
  async save(job) {
    if (job.owner?.instanceId !== this.instanceId) throw new Error('不能改写其他实例拥有的任务');
    const file = path.join(job.dir, 'job.json'); await fs.writeFile(file + '.tmp', JSON.stringify(job, null, 2)); await fs.rename(file + '.tmp', file);
  }
  async start(label, operation, { onQueuedCancel } = {}) {
    if (this.stopping) throw new Error('服务正在退出，不再接受新任务');
    if (this.queue.length + this.registrations.size > 30) throw new Error('等待任务过多，请等待现有任务完成');
    const id = randomUUID(), ticket = { id }; this.registrations.set(id, ticket);
    ticket.promise = (async () => {
      const dir = path.join(this.root, id); await fs.mkdir(dir, { mode: 0o700 });
      const job = { id, dir, label, state: 'queued', owner: this.owner, createdAt: new Date().toISOString() };
      try { await this.save(job); }
      catch (error) { onQueuedCancel?.(); throw error; }
      this.records.set(id, job);
      // long: 目录登记让出事件循环时可能已经开始退出；取消这份登记并释放预留，不能留下不会再执行的queued任务。
      if (this.stopping || ticket.canceled) await this.cancelQueued({ job, onQueuedCancel });
      else { this.queue.push({ job, operation, onQueuedCancel }); this.pump(); }
      return this.summary(this.records.get(id));
    })();
    try { return await ticket.promise; } finally { this.registrations.delete(id); }
  }
  pump() {
    if (this.stopping) return;
    // long: JADX 和 apktool 都可能占用大量内存，默认最多并行两个任务，避免拖垮正在使用的开发环境。
    while (this.running.size < 2 && this.queue.length) {
      const next = this.queue.shift();
      if (next.job.state === 'canceled') continue;
      const controller = new AbortController(); this.running.set(next.job.id, controller);
      const task = this.execute(next, controller);
      controller.completion = task;
    }
  }
  async execute({ job, operation, onQueuedCancel }, controller) {
    let terminal, started = false, canceledAtOutcome;
    try {
      try {
        job.state = 'running'; await this.save(job);
        if (controller.signal.aborted) throw new Error('任务在执行前已取消');
        started = true;
        const result = await operation(controller.signal, job.dir);
        // long: 操作返回即资源提交边界；写产物期间的新取消不能把已提交资源藏在canceled终态。
        canceledAtOutcome = controller.signal.aborted;
        await fs.writeFile(path.join(job.dir, 'result.json'), JSON.stringify(result, null, 2));
        terminal = { result: 'result.json', state: result?.partial ? 'partial' : 'succeeded' };
        try { terminal.evidence=await evidenceForJob(job,result); } catch(error) { terminal.evidenceWarning=errorText(error).slice(0,300); }
      } catch (error) {
        terminal = { state: 'failed', error: errorText(error), ...(error?.diagnostic?.cleanupUnconfirmed?{cleanupUnconfirmed:true}:{}) };
        // long: 对外保留可读修复提示，完整后端诊断留在任务内，避免双重JSON转义挤掉关键原因。
        if (error?.diagnostic) {
          try { await fs.writeFile(path.join(job.dir, 'error.json'), JSON.stringify(error.diagnostic, null, 2)); terminal.errorArtifact = 'error.json'; }
          catch (diagnosticError) { terminal.diagnosticError = errorText(diagnosticError); }
        }
      }
      if (!started) {
        try { onQueuedCancel?.(); }
        catch (error) { terminal.cleanupUnconfirmed = true; terminal.diagnosticError = errorText(error); }
      }
      // long: 操作完成前的取消优先；完成后提交结果时保留资源句柄，终态仍只发布一次。
      if (canceledAtOutcome ?? controller.signal.aborted) terminal.state = 'canceled';
      await this.publishTerminal(job, terminal);
    } finally { this.running.delete(job.id); this.pump(); }
  }
  async publishTerminal(job, fields) {
    // long: 查询仍读取旧的queued/running对象，只有产物与完整元数据落盘后才一次发布终态。
    let terminal = { ...job, ...fields, finishedAt: new Date().toISOString() };
    try { await this.save(terminal); }
    catch (error) {
      const persistenceError = errorText(error);
      this.persistenceFailures.set(job.id, persistenceError);
      // long: 磁盘失败不能伪装成已持久化成功；本实例报告失败，退出账本保留未确认状态。
      terminal = { ...terminal, state: 'failed', recordedState: terminal.state, persistenceError, cleanupUnconfirmed: true };
    }
    this.records.set(job.id, terminal);
    return terminal;
  }
  cancelQueued(entry) {
    if (this.canceling.has(entry.job.id)) return this.canceling.get(entry.job.id);
    const pending = (async () => {
      let fields = { state: 'canceled' };
      try { entry.onQueuedCancel?.(); }
      catch (error) { fields = { state: 'failed', error: errorText(error), cleanupUnconfirmed: true }; }
      return this.publishTerminal(entry.job, fields);
    })();
    this.canceling.set(entry.job.id, pending);
    pending.finally(() => this.canceling.delete(entry.job.id));
    return pending;
  }
  nextSteps(job) {
    const step=(tool,args)=>({tool,arguments:args});
    if (['queued','running'].includes(job.state)) return [step('jobs',{action:'status',jobId:job.id})];
    if (['succeeded','partial'].includes(job.state) && job.result) return [step('artifacts',{action:'read',jobId:job.id,path:job.result})];
    if (job.cleanupUnconfirmed && job.errorArtifact) return [step('artifacts',{action:'read',jobId:job.id,path:job.errorArtifact})];
    if (job.state === 'failed') return [step('artifacts',job.errorArtifact?{action:'read',jobId:job.id,path:job.errorArtifact}:{action:'list',jobId:job.id})];
    return [];
  }
  summary(job) { return { nextSteps:this.nextSteps(job), id: job.id, label: job.label, state: job.state, createdAt: job.createdAt, finishedAt: job.finishedAt, result: job.result, error: job.error, errorArtifact: job.errorArtifact, diagnosticError: job.diagnosticError, persistenceError: job.persistenceError, evidence: job.evidence, evidenceWarning: job.evidenceWarning, ownership: job.ownership, recordedState: job.recordedState, recovery: job.recovery, cleanupUnconfirmed: job.cleanupUnconfirmed }; }
  async get(id) {
    if (!uuid.test(id || '')) throw new Error('无效任务 ID');
    if (this.records.has(id)) return this.records.get(id);
    const job = JSON.parse(await fs.readFile(path.join(this.root, id, 'job.json'), 'utf8'));
    job.dir = path.join(this.root, id);
    if (['queued', 'running'].includes(job.state)) {
      // long: 内存中没有任务可能只是另一个客户端实例；读取者不能改写原任务，且PID复用不能冒充原拥有者。
      let owner = null;
      if (uuid.test(job.owner?.instanceId || '')) owner = await fs.readFile(path.join(this.ownerRoot, job.owner.instanceId + '.json'), 'utf8').then(JSON.parse).catch(() => null);
      if (!owner || !Number.isSafeInteger(owner.pid) || owner.pid < 1 || owner.pid !== job.owner?.pid || !owner.processEpoch || owner.processEpoch !== job.owner?.processEpoch) {
        job.ownership = 'unconfirmed'; job.recovery = 'owner-identity-unavailable'; job.cleanupUnconfirmed = true;
      } else {
        const epoch = await processEpoch(owner.pid).catch(() => null);
        let exited = false;
        try { process.kill(owner.pid, 0); } catch (error) { exited = error.code === 'ESRCH'; }
        if (owner.state !== 'active' || exited || (epoch && epoch !== owner.processEpoch)) {
          job.recordedState = job.state; job.state = 'interrupted'; job.ownership = 'owner-inactive';
          job.recovery = 'owner-ended-device-cleanup-unconfirmed'; job.cleanupUnconfirmed = true;
        } else job.ownership = epoch ? 'external-active' : 'unconfirmed';
      }
    }
    return job;
  }
  async list() {
    const ids = (await fs.readdir(this.root)).filter(id => /^[0-9a-f-]{36}$/.test(id));
    const jobs = [];
    for (const id of ids) { try { jobs.push(this.summary(await this.get(id))); } catch {} }
    return jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50);
  }
  async cancel(id) {
    const registration = this.registrations.get(id);
    if (registration && !this.running.has(id) && !this.queue.some(entry => entry.job.id === id)) {
      registration.canceled = true;
      return registration.promise;
    }
    const job = await this.get(id);
    if (!this.records.has(id)) {
      if (['queued', 'running'].includes(job.state)) throw new Error('任务由其他服务实例创建，只能由原实例取消');
      return this.summary(job);
    }
    this.running.get(id)?.abort();
    if (job.state === 'queued') {
      // long: 先摘除队列再异步提交，close和第二次cancel不能重复释放设备预留或争写job.json.tmp。
      const index = this.queue.findIndex(entry => entry.job.id === id);
      if (index >= 0) await this.cancelQueued(this.queue.splice(index, 1)[0]);
      else if (this.canceling.has(id)) await this.canceling.get(id);
    }
    return this.summary(this.records.get(id));
  }
  close() {
    if (this.closing) return this.closing;
    this.stopping = true;
    this.closing = (async () => {
      const queued = this.queue;
      this.queue = [];
      const queuedCancellations = queued.map(entry => this.cancelQueued(entry));
      const active = [...this.running.values()]; active.forEach(c => c.abort());
      let warning;
      try { await withDeadline(async () => {
        const settled = await Promise.allSettled([...queuedCancellations, ...this.canceling.values(), ...active.map(c => c.completion), ...[...this.registrations.values()].map(ticket => ticket.promise)]);
        const failure = settled.find(result => result.status === 'rejected'); if (failure) throw failure.reason;
        if (this.persistenceFailures.size) throw new Error('任务终态持久化失败: ' + [...this.persistenceFailures.keys()].join(', '));
        if ([...this.records.values()].some(job => job.cleanupUnconfirmed)) throw new Error('任务清理未确认');
      }, { timeoutMs: this.closeTimeoutMs, label: '任务退出清理' }); }
      catch (error) { warning = errorText(error); }
      const unfinished = [...this.running.keys(), ...this.canceling.keys()], registering = [...this.registrations.keys()]; let closed = !warning && !unfinished.length && !registering.length;
      this.owner = { ...this.owner, state: closed ? 'closed' : 'cleanup-unconfirmed', closedAt: new Date().toISOString() };
      try { if (this.ownerFile) await fs.writeFile(this.ownerFile, JSON.stringify(this.owner), { mode: 0o600 }); }
      catch (error) { closed = false; warning = [warning, '拥有者退出账本保存失败: ' + errorText(error)].filter(Boolean).join('; '); this.owner.state = 'cleanup-unconfirmed'; }
      return { closed, unfinished, registering, ...(warning ? { warning } : {}) };
    })();
    return this.closing;
  }
}
