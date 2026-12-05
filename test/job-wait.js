import { aborted, withDeadline } from '../src/core/deadline.js';

// long: 假引擎需要真实子进程和证据落盘，等待完成事件避免把并发启动抖动误判为业务失败。
export async function waitForJob(jobs, initial, timeoutMs = 10000) {
  try {
    await withDeadline(async signal => {
      const completion = jobs.running.get(initial.id)?.completion;
      if (completion) await completion;
      while (['queued', 'running'].includes((await jobs.get(initial.id)).state)) {
        aborted(signal);
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    }, { timeoutMs, label: `测试任务 ${initial.id}` });
  } catch (error) {
    const job = jobs.summary(await jobs.get(initial.id));
    await jobs.cancel(initial.id);
    throw new Error(`${error.message}; job=${JSON.stringify(job)}`, { cause: error });
  }
  return jobs.get(initial.id);
}
