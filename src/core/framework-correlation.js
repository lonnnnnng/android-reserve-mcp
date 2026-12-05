import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { aborted } from './deadline.js';
import { correlateComposeCausal } from './compose-correlation.js';
import { correlateRnNativeFabricCausal } from './rn-cdp.js';
import { correlateWebviewCausal } from './webview-correlation.js';

export async function frameworkCorrelation(context, args) {
  if (!['compose', 'react-native', 'webview'].includes(args.profile)) throw new Error('correlate必须明确profile=compose/react-native/webview');
  if (Boolean(args.path) === Boolean(args.sourceJobId)) throw new Error('关联输入必须在path与sourceJobId中选择一个');
  let sourceJob;
  if (args.sourceJobId) {
    if (args.profile !== 'compose' || !args.scriptId) throw new Error('状态任务关联仅支持compose，必须明确scriptId');
    sourceJob = await context.jobs.get(args.sourceJobId);
    if (sourceJob.label !== 'Frida status' || sourceJob.state !== 'succeeded' || sourceJob.result !== 'result.json') throw new Error('sourceJobId必须指向已成功完成的Frida status任务');
  } else if (args.scriptId) throw new Error('scriptId仅用于sourceJobId输入');
  const input = await context.paths.input(sourceJob ? await context.paths.artifact(sourceJob.dir, 'result.json') : args.path);
  return context.jobs.start('框架显式因果关联 ' + args.profile, async (signal, dir) => {
    aborted(signal);
    // long: 外部报告只作为有界数据快照，禁止以其中的路径、脚本或指令执行任何宿主操作。
    const current = await context.paths.input(sourceJob ? await context.paths.artifact(sourceJob.dir, 'result.json') : input);
    if (current !== input) throw new Error('关联输入在排队期间改变');
    const identity = await fs.stat(current);
    const handle = await fs.open(current, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let bytes;
    try {
      // long: 排队期间路径可能被替换；打开后的inode必须与允许根内的复核一致，再读取内容。
      const opened = await handle.stat();
      const verified = await context.paths.input(current);
      const after = await fs.stat(verified);
      if (opened.dev !== identity.dev || opened.ino !== identity.ino || verified !== current || after.dev !== opened.dev || after.ino !== opened.ino) throw new Error('关联输入在打开期间改变');
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error('关联证据必须为不超过4MiB的普通JSON文件');
      const buffer = Buffer.alloc(4 * 1024 * 1024 + 1);
      let size = 0;
      while (size < buffer.length) { const read = await handle.read(buffer, size, buffer.length - size, null); if (!read.bytesRead) break; size += read.bytesRead; aborted(signal); }
      if (size > 4 * 1024 * 1024) throw new Error('关联证据超过4MiB');
      bytes = buffer.subarray(0, size);
    } finally { await handle.close(); }
    const value = JSON.parse(bytes.toString('utf8'));
    let events = Array.isArray(value) ? value : value?.events ?? value?.captured;
    let source = { file: 'correlation-input.json', jsonPointer: Array.isArray(value) ? '' : Array.isArray(value?.events) ? '/events' : '/captured' };
    const sourceReasons = [];
    if (sourceJob) {
      // long: 只投影指定脚本的原始状态快照，不拼接多轮轮询、不排序去重，以免掩盖漏采或重复事件。
      const record = value?.structuredContent, observation = record?.normalized_result;
      if (record?.operation !== 'frida_session_status' || !observation?.session_id || record.parameters?.session_id !== observation.session_id || !Array.isArray(observation.messages)) throw new Error('来源不是完整的Frida状态快照');
      if (observation.messages.some(message => !message || typeof message !== 'object' || Array.isArray(message))) throw new Error('状态快照包含无效消息结构');
      const selected = observation.messages.map((message, index) => ({ message, index })).filter(({ message }) => message.script_id === args.scriptId);
      if (!selected.length) throw new Error('状态快照中没有指定scriptId的消息');
      if (observation.messages_truncated !== false || record.partial || observation.partial || value.isError) sourceReasons.push('source-capture-incomplete');
      if (selected.some(({ message }) => message.type !== 'send' || !message.payload?.event || message.partial || Object.entries(message).some(([key, value]) => (key === 'truncated' || key.endsWith('_truncated')) && value !== false))) sourceReasons.push('source-message-incomplete');
      events = selected.filter(({ message }) => message.payload?.event).map(({ message }) => message.payload);
      if (events.some(event => event.pid !== observation.pid)) sourceReasons.push('source-process-mismatch');
      source = { file: 'correlation-input.json', jsonPointer: '/structuredContent/normalized_result/messages', jobId: sourceJob.id, scriptId: args.scriptId, sessionId: observation.session_id, deviceId: observation.device_id, pid: observation.pid, messageIndices: selected.map(({ index }) => index) };
    }
    if (args.profile !== 'webview' && (!Array.isArray(events) || events.length > 4000)) throw new Error('关联证据events/captured必须为最多4000项数组');
    await fs.writeFile(path.join(dir, 'correlation-input.json'), bytes);
    aborted(signal);
    const analysis = args.profile === 'webview' ? correlateWebviewCausal(value) : args.profile === 'compose' ? correlateComposeCausal(events) : correlateRnNativeFabricCausal({ events });
    if(args.profile==='webview') source={file:'correlation-input.json',jsonPointer:''};
    if (sourceReasons.length) { analysis.status = 'partial'; analysis.partial = true; analysis.chain = []; analysis.reasons = [...new Set([...analysis.reasons, ...sourceReasons])]; }
    return { ...analysis, profile: args.profile, input: { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, snapshot: 'correlation-input.json' },
      source,
      provenance: sourceJob ? 'workspace-frida-status-snapshot; script and process checked, persisted files are not cryptographically authenticated' : 'caller-supplied-capture; identity and markers checked, runtime origin not independently authenticated' };
  });
}
