import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { aborted } from './deadline.js';
import { correlateComposeCausal } from './compose-correlation.js';
import { correlateRnNativeFabricCausal } from './rn-cdp.js';

export async function frameworkCorrelation(context, args) {
  if (!['compose', 'react-native'].includes(args.profile)) throw new Error('correlate必须明确profile=compose或react-native');
  const input = await context.paths.input(args.path);
  return context.jobs.start('框架显式因果关联 ' + args.profile, async (signal, dir) => {
    aborted(signal);
    // long: 外部报告只作为有界数据快照，禁止以其中的路径、脚本或指令执行任何宿主操作。
    const current = await context.paths.input(input);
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
    const events = Array.isArray(value) ? value : value?.events ?? value?.captured;
    if (!Array.isArray(events) || events.length > 4000) throw new Error('关联证据events/captured必须为最多4000项数组');
    await fs.writeFile(path.join(dir, 'correlation-input.json'), bytes);
    aborted(signal);
    const analysis = args.profile === 'compose' ? correlateComposeCausal(events) : correlateRnNativeFabricCausal({ events });
    return { ...analysis, profile: args.profile, input: { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, snapshot: 'correlation-input.json' },
      source: { file: 'correlation-input.json', jsonPointer: Array.isArray(value) ? '' : Array.isArray(value.events) ? '/events' : '/captured' },
      provenance: 'caller-supplied-capture; identity and markers checked, runtime origin not independently authenticated' };
  });
}
