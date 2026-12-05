import { startMonoObserver } from '../../helpers/mono-observer.js';

export function monoTraceScript(args) {
  const target = args.monoTarget;
  if (!target || !/^[A-Za-z0-9_.-]{1,240}$/.test(target.assemblyName || '') || !/^[A-Za-z0-9_.]{0,240}$/.test(target.namespace ?? '') || !/^[A-Za-z0-9_]{1,200}$/.test(target.className || '') || !/^[A-Za-z0-9_]{1,200}$/.test(target.methodName || '')) throw new Error('Mono目标必须提供精确程序集、namespace、非泛型类和方法');
  if (!Array.isArray(target.argumentTypes) || target.argumentTypes.length > 4 || target.argumentTypes.some(t => !['int32', 'bool', 'long', 'float', 'string', 'int32[]', 'object'].includes(t)) || !['int32', 'bool', 'long', 'float', 'string', 'int32[]', 'object'].includes(target.returnType)) throw new Error('Mono目前只支持0–4个Int32/bool/long/float/string参数和对应返回值');
  const needsArray = [...target.argumentTypes, target.returnType].includes('int32[]');
  const needsObject = [...target.argumentTypes, target.returnType].includes('object');
  if (needsArray && (!Number.isInteger(target.projection?.arrayMaxLength) || target.projection.arrayMaxLength < 1 || target.projection.arrayMaxLength > 64)) throw new Error('数组投影必须显式arrayMaxLength=1..64');
  if (needsObject) {
    const schema = target.projection?.object;
    if (!schema || !/^[A-Za-z0-9_.]{0,240}$/.test(schema.namespace ?? '') || !/^[A-Za-z_][A-Za-z0-9_]{0,199}$/.test(schema.className || '') || !Array.isArray(schema.fields) || !schema.fields.length || schema.fields.length > 8 || new Set(schema.fields).size !== schema.fields.length || schema.fields.some(field => !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(field) || ['__proto__','constructor','prototype'].includes(field))) throw new Error('对象投影必须给出唯一类型及1..8个显式实例Int32字段');
  }
  if (target.instance !== undefined && typeof target.instance !== 'boolean') throw new Error('Mono instance必须是布尔值');
  if (target.captureReceiver !== undefined && typeof target.captureReceiver !== 'boolean') throw new Error('Mono captureReceiver必须是布尔值');
  if (target.allowRuntimeCompile !== true) throw new Error('必须显式allowRuntimeCompile=true，运行时解析可能准备JIT/AOT入口');
  const maxEvents = args.maxEvents ?? 50;
  if (!Number.isInteger(maxEvents) || maxEvents < 1 || maxEvents > 500) throw new Error('Mono maxEvents超预算');
  const config = { ...target, traceId: args.traceId, maxEvents };
  return `(${startMonoObserver.toString()})(${JSON.stringify(config)});`;
}
