import { run, tool, checked } from './process.js';

export const identityError = message => Object.assign(new Error(message), { identityMismatch: true });
const bootPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const validSerial = value => { if (!/^[A-Za-z0-9._:-]+$/.test(value || '') || value.startsWith('-')) throw new Error('必须提供有效serial'); };
export const validPackage = value => { if (!/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(value || '')) throw new Error('必须提供精确Android包名'); };
export async function deviceAdb(serial, args, signal) {
  validSerial(serial);
  const result = checked(await run(await tool('adb'), ['-s', serial, ...args], { signal, timeoutMs: 15000, maxBytes: 1024 * 1024 }), '进程身份 ADB');
  if (result.truncated) throw new Error('ADB输出超预算');
  return result;
}
export const readProc = async (adb, serial, file, rootRead, signal) => (await adb(serial, rootRead ? ['shell', `su -c 'cat ${file}'`] : ['shell', 'cat', file], signal)).stdout;
export async function readBootId(adb, args, signal) {
  validSerial(args.serial);
  const bootId = (await readProc(adb, args.serial, '/proc/sys/kernel/random/boot_id', args.rootRead, signal)).trim();
  if (!bootPattern.test(bootId)) throw new Error('无法验证设备启动代次');
  return bootId;
}
export function validProcessIdentity(value) {
  return !!value && typeof value.serial === 'string' && /^[A-Za-z0-9._:-]+$/.test(value.serial) && !value.serial.startsWith('-') && Number.isSafeInteger(value.pid) && value.pid > 0 && bootPattern.test(value.bootId || '') && /^[0-9]+$/.test(value.starttime || '') && typeof value.cmdline === 'string' && value.cmdline.length > 0 && value.packageName === value.cmdline.split(':')[0];
}
export function sameProcess(a, b) {
  return validProcessIdentity(a) && validProcessIdentity(b) && ['serial', 'pid', 'bootId', 'starttime', 'packageName', 'cmdline'].every(key => a[key] === b[key]);
}
export async function readProcessIdentity(adb, args, signal) {
  validSerial(args.serial); if (args.packageName) validPackage(args.packageName);
  if (!Number.isSafeInteger(args.pid) || args.pid < 1) throw new Error('必须明确pid');
  const generation = async () => {
    const stat = await readProc(adb, args.serial, `/proc/${args.pid}/stat`, args.rootRead, signal);
    const start = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/)[19];
    if (!stat.startsWith(args.pid + ' (') || !/^[0-9]+$/.test(start || '')) throw new Error('无法验证进程启动代次');
    return start;
  };
  // long: boot和starttime都前后采样，防止设备重启或PID复用时拼接两个进程的字段。
  const bootId = await readBootId(adb, args, signal), starttime = await generation();
  const cmdline = (await readProc(adb, args.serial, `/proc/${args.pid}/cmdline`, args.rootRead, signal)).split('\0')[0].trim();
  if (!cmdline || cmdline.length > 256) throw new Error('无法验证进程cmdline');
  if (args.packageName && cmdline !== args.packageName && !cmdline.startsWith(args.packageName + ':')) throw identityError('PID不属于所选包');
  if (await generation() !== starttime || await readBootId(adb, args, signal) !== bootId) throw identityError('身份检查期间进程或设备已重启');
  return { serial: args.serial, pid: args.pid, bootId, starttime, packageName: cmdline.split(':')[0], cmdline };
}
