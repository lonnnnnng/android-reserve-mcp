import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { aborted } from './deadline.js';
import { checked } from './process.js';
import { sameProcess, validProcessIdentity, validSerial, identityError } from './process-identity.js';

export const WINDOW_TAG = 'AndroidReserveWindow';
export const WINDOW_TTL_MS = 120000;
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const windowMarker = (id, phase) => `AR_WINDOW_${phase}:${id}`;
export function logcatRow(line) {
  const row = /^\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d+\s+(\d+)\s+(\d+)\s+([VDIWEF])\s+([^:]+):\s*(.*)$/.exec(line);
  return row ? {pid:Number(row[1]),tid:Number(row[2]),priority:row[3],tag:row[4].trim(),message:row[5]} : null;
}
function markerLines(stdout, id, phase) {
  const text = windowMarker(id, phase);
  return stdout.split('\n').flatMap((line, index) => {
    const row = logcatRow(line);
    return row?.tag === WINDOW_TAG && row.priority === 'I' && row.message === text ? [{line,index}] : [];
  });
}
export function windowBounds(value) {
  const capture = value?.capture, window = capture?.window, reasons = [];
  if (!window || window.protocol !== 'logcat-main-window-v1' || !idPattern.test(window.id || '') || window.buffer !== 'main' || window.closed !== true || window.beginConfirmed !== true) return {reasons:['logcat-window-unverified']};
  if (!validProcessIdentity(capture.processIdentity) || !sameProcess(capture.processIdentity, value.processIdentity) || !sameProcess(window.identityBefore, window.identityAfter) || !sameProcess(window.identityBefore, capture.processIdentity)) reasons.push('logcat-window-process-mismatch');
  if (!Number.isFinite(window.elapsedMs) || window.elapsedMs < 0 || window.elapsedMs > WINDOW_TTL_MS) reasons.push('logcat-window-expired');
  const begin = markerLines(value.stdout, window.id, 'BEGIN'), end = markerLines(value.stdout, window.id, 'END');
  if (begin.length !== 1 || end.length !== 1 || begin[0].index >= end[0].index || begin[0].line !== window.begin || begin[0].index + 1 !== window.beginLine || end[0].index + 1 !== window.endLine) reasons.push('logcat-window-boundaries-invalid');
  if (!Number.isSafeInteger(window.lineLimit) || window.lineLimit < 1 || window.lineLimit > 500 || end[0]?.index - begin[0]?.index - 1 > window.lineLimit) reasons.push('logcat-window-line-budget');
  return {reasons, begin:begin[0]?.index, end:end[0]?.index};
}
async function dump(context, args, signal, markerOnly = false) {
  // long: -t会在tag过滤前截取整个main尾部，无关日志可能把尚在缓冲内的开始标记挤出；按字节限制全量过滤结果。
  const parameters = ['logcat','-b','main','-d','-v','threadtime','-s',WINDOW_TAG+':I'];
  if (!markerOnly) parameters.push('RNReserveCausal:I','RNReserveFabric:I','ReactNativeJS:I');
  const result = checked(await context.adb(args.serial, parameters, signal), '日志窗口读取');
  if (result.truncated || Buffer.byteLength(result.stdout) > 512000) throw new Error('日志窗口输出超过预算');
  return result;
}
function live(entry, signal) {
  aborted(signal);
  if (performance.now() - entry.started > WINDOW_TTL_MS) throw new Error('日志窗口已过期');
}
async function mark(context, entry, id, phase, signal) {
  live(entry, signal);
  // long: 只写本服务生成的固定诊断标记，不拼接App文本，也不清空共享日志缓冲区。
  checked(await context.adb(entry.args.serial, ['shell','log','-p','i','-t',WINDOW_TAG,windowMarker(id,phase)], signal), '日志窗口标记');
  aborted(signal);
}
async function readBoundary(context, entry, id, phase, signal) {
  // long: log写入socket返回不保证logd已入缓冲；有限重读，绝不重复写同一个边界以免制造歧义。
  for (let attempt=0;attempt<3;attempt++) {
    live(entry, signal);
    const result=await dump(context,entry.args,signal,phase==='BEGIN');
    live(entry, signal);
    if (markerLines(result.stdout,id,phase).length || attempt===2) return result;
    await delay(75,undefined,{signal});
  }
}
export async function logcatWindow(context, args) {
  const windows = context.logcatWindows;
  for (const [id, entry] of windows) if (performance.now() - entry.started > WINDOW_TTL_MS || ['failed','canceled','interrupted'].includes(context.jobs.records.get(entry.startJobId)?.state)) windows.delete(id);
  if (args.action === 'logcat-start') {
    validSerial(args.serial);
    if (args.allowLogMarker !== true || args.captureProfile !== 'rn-owned-v3' || args.packageName !== 'com.facebook.react.uiapp' || !Number.isSafeInteger(args.pid) || args.pid < 1) throw new Error('新鲜RN窗口需要明确serial、pid、自有RNTester包、rn-owned-v3及allowLogMarker:true');
    if (args.sessionId || args.limit !== undefined) throw new Error('开始窗口不接受sessionId或limit');
    if (windows.size >= 8) throw new Error('最多8个日志窗口，请先停止已有窗口或等待过期');
    const id = randomUUID(), entry = {args:{...args},started:performance.now(),ready:false};
    // long: 排队也占用预算；没有常驻ADB或设备句柄，取消只释放本地窗口，已写日志保留为诊断。
    windows.set(id, entry);
    const forget = () => windows.delete(id);
    try {
      const started = await context.jobs.start('ADB logcat-start', async signal => {
        signal.addEventListener('abort', forget, {once:true});
        try {
          live(entry,signal);
          entry.identity = await context.processIdentity(args, signal);
          await mark(context, entry, id, 'BEGIN', signal);
          const raw = await readBoundary(context, entry, id, 'BEGIN', signal), begin = markerLines(raw.stdout, id, 'BEGIN');
          if (begin.length !== 1) throw new Error('无法确认唯一开始日志标记');
          if (!sameProcess(entry.identity, await context.processIdentity(args, signal))) throw identityError('开始日志窗口时进程身份改变');
          aborted(signal);
          if (performance.now() - entry.started > WINDOW_TTL_MS || windows.get(id) !== entry) throw new Error('日志窗口已过期');
          entry.begin = begin[0].line; entry.ready = true;
          return {sessionId:id,ready:true,processIdentity:entry.identity,expiresInMs:Math.floor(WINDOW_TTL_MS-(performance.now()-entry.started)),nextSteps:[{tool:'device',arguments:{action:'logcat-stop',sessionId:id}}],instruction:'开始边界已确认；现在执行自有App操作，再调用logcat-stop读取同一窗口。'};
        } catch (error) { forget(); throw error; }
        finally { signal.removeEventListener('abort', forget); }
      }, {onQueuedCancel:forget});
      entry.startJobId=started.id;
      return started;
    } catch (error) { forget(); throw error; }
  }
  const entry = windows.get(args.sessionId);
  if (!entry?.ready || entry.stopping) throw new Error('日志窗口不存在、尚未就绪、正在停止或已过期');
  if (['serial','pid','packageName','captureProfile','rootRead','allowLogMarker'].some(key => args[key] !== undefined)) throw new Error('停止窗口只接受sessionId和limit，设备身份沿用开始窗口');
  if (args.limit !== undefined && (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 500)) throw new Error('limit必须为1到500');
  // long: 停止只消费一次，失败或取消不能把同一窗口重试成不同终点的证据。
  entry.stopping=true;
  try { return await context.jobs.start('ADB logcat', async signal => {
    windows.delete(args.sessionId);
    const target = {...entry.args,limit:args.limit};
    if (performance.now() - entry.started > WINDOW_TTL_MS) throw new Error('日志窗口已过期');
    if (!sameProcess(entry.identity, await context.processIdentity(target, signal))) throw identityError('日志窗口期间进程身份改变');
    await mark(context, entry, args.sessionId, 'END', signal);
    const result = await readBoundary(context, entry, args.sessionId, 'END', signal), after = await context.processIdentity(target, signal);
    if (!sameProcess(entry.identity, after)) throw identityError('日志窗口读取期间进程身份改变');
    const begin = markerLines(result.stdout, args.sessionId, 'BEGIN'), end = markerLines(result.stdout, args.sessionId, 'END');
    const value = {serial:target.serial,...result,processIdentity:entry.identity,capture:{profile:'rn-owned-v3',pid:target.pid,packageName:target.packageName,format:'threadtime',processIdentity:entry.identity,logOwnership:'same-process-bracketed-main-buffer',window:{protocol:'logcat-main-window-v1',id:args.sessionId,buffer:'main',closed:true,beginConfirmed:true,begin:entry.begin,beginLine:begin[0]?.index+1,endLine:end[0]?.index+1,identityBefore:entry.identity,identityAfter:after,elapsedMs:performance.now()-entry.started,lineLimit:args.limit||500}},limitation:'在可信ADB/logd的main缓冲区内按标记顺序归属保留日志；不认证恶意伪造、日志无丢失、APK构建身份或任意框架因果。'};
    const {reasons} = windowBounds(value);
    return {...value,partial:reasons.length>0,reasons};
  },{onQueuedCancel:()=>windows.delete(args.sessionId)}); }
  catch(error) {
    entry.stopping=false;
    // long: Jobs登记写盘失败也会调用排队取消回调；尚未执行END时恢复有效窗口，允许调用方重试。
    if (!context.jobs.stopping && performance.now()-entry.started<=WINDOW_TTL_MS) windows.set(args.sessionId,entry);
    throw error;
  }
}
