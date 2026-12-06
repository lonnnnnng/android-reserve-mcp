import fs from 'node:fs/promises';
import path from 'node:path';
import {captureJob,pinCaptureFile,captureFile,captureHash} from './correlation-input.js';
import {parseMethodId,runtimeSelector} from './method-id.js';

export function buildObservePlan(report,methodIds) {
  if(!Array.isArray(methodIds)||!methodIds.length||methodIds.length>8||new Set(methodIds).size!==methodIds.length)throw new Error('必须显式选择1到8个不同完整methodId');
  const normalized=methodIds.map(id=>parseMethodId(id).methodId);if(new Set(normalized).size!==normalized.length)throw new Error('不同写法指向重复methodId');
  const blockers=[],candidates=[],hooks=[];
  if(report.kind!=='raw-dex-query'||!['class','method'].includes(report.action))throw new Error('观测计划只消费原始DEX class/method');
  if(report.partial||report.rawCoverageIncomplete||report.projectionTruncation||report.resolution?.status!=='unique'||report.selection?.definitionId)blockers.push('raw-definition-coverage-unverified');
  for(const [index,id]of methodIds.entries()){
    const identity=parseMethodId(id),rows=(report.methods||[]).filter(row=>row.methodId===identity.methodId);
    if(rows.length!==1||(report.classes||[]).filter(row=>row.className===identity.className).length!==1){blockers.push('method-definition-ambiguous:'+id);continue;}
    const row=rows[0],selector=runtimeSelector(identity);
    if(JSON.stringify(selector)!==JSON.stringify(row.runtimeSelector)||!row.definitionId||!row.classDefinitionId||report.classes.find(c=>c.className===identity.className)?.definitionId!==row.classDefinitionId){blockers.push('selector-identity-invalid:'+id);continue;}
    const candidate={methodId:row.methodId,definitionId:row.definitionId,identity:row.identity,runtimeSelector:selector,mapping:row.mapping||null,javascriptInterface:row.javascriptInterface??'unknown',native:!!(row.accessFlags&0x100),source:'static-declaration-candidate'};candidates.push(candidate);
    if(selector.methodName.startsWith('<')||row.accessFlags&0x400||!row.hasCode&&!(row.accessFlags&0x100)||selector.argumentTypes.length>16||selector.argumentTypes.some(type=>type.length>200)||selector.returnType.length>200){blockers.push('method-runtime-shape-unsupported:'+id);continue;}
    hooks.push({id:'method'+(index+1),...selector});
    if(candidate.native)candidate.jniSuggestions=[{tool:'native',argumentsTemplate:{action:'jni',path:'$apkOrSoPath',className:selector.className},requiredInputs:['apkOrSoPath']},{tool:'frida',argumentsTemplate:{action:'trace-jni',sessionId:'$sessionId',className:selector.className},requiredInputs:['sessionId'],match:{methodName:selector.methodName,descriptor:identity.descriptor},guard:'注册成功并核对撤销状态后才使用当前模块RVA；先卸载JNI observer，不猜测静态候选地址'}];
  }
  // long: definitionId只是磁盘定义选择；运行时loader和安装构建仍须另核对，不能自动附加或注入。
  return {status:blockers.length?'partial':'ready-for-runtime-verification',partial:!!blockers.length,reasons:blockers,candidates,
    templates:blockers.length?[]:hooks.map(h=>({tool:'frida',argumentsTemplate:{action:'trace-java',sessionId:'$sessionId',...Object.fromEntries(Object.entries(h).filter(([k])=>k!=='id'))},requiredInputs:['sessionId']})),
    groupTemplate:blockers.length?null:{tool:'frida',argumentsTemplate:{action:'trace-java-group',sessionId:'$sessionId',javaHooks:hooks},requiredInputs:['sessionId']},
    verification:candidates.map(c=>({tool:'frida',argumentsTemplate:{action:'java-methods',sessionId:'$sessionId',className:c.runtimeSelector.className,methodName:c.runtimeSelector.methodName},requiredInputs:['sessionId'],guard:'读取本次枚举脚本的完整重载后先unload；默认loader不符时java-loaders枚举并唯一选择，静态报告不推断loaderSelector'})),
    artifactInputs:report.inputs||[],nextSteps:[],limitation:'只生成候选观测参数；R8原名是调用方提供映射投影，不认证运行中APK或loader，不自动执行Frida动作。'};
}

export async function observePlan(context,args){
  if(Object.entries(args).some(([key,value])=>value!==undefined&&!['action','sourceJobId','methodIds'].includes(key)))throw new Error('observe-plan只接受sourceJobId和methodIds');
  const meta=await context.jobs.get(args.sourceJobId);
  if(!['原始DEX class','原始DEX method'].includes(meta.label))throw new Error('来源必须为原始DEX class/method');
  const job=await captureJob(context,args.sourceJobId,meta.label),pinned=await pinCaptureFile(context,path.join(job.dir,'dex.json'),{job,file:'dex.json'});
  return context.jobs.start('DEX观测计划',async(signal,dir)=>{
    const summary=JSON.parse((await captureFile(context,job.input,signal,{job})).toString('utf8'));
    if(summary.kind!=='raw-dex-query'||summary.report!=='dex.json')throw new Error('原始DEX摘要不符');
    const bytes=await captureFile(context,pinned,signal,{job,file:'dex.json',maximum:16*1024*1024}),report=JSON.parse(bytes);
    if(!summary.reportSha256)throw new Error('旧DEX摘要没有正文校验信息，请重新执行原始DEX查询');
    if(summary.reportSha256!==captureHash(bytes)||summary.reportBytes!==bytes.length)throw new Error('DEX报告SHA/长度与摘要不符');
    if('原始DEX '+report.action!==job.label)throw new Error('DEX报告操作不符');
    for(const field of ['resolution','inputs','mapping','partial'])if(JSON.stringify(summary[field])!==JSON.stringify(report[field]))throw new Error('DEX摘要与正文身份冲突:'+field);
    const plan=buildObservePlan(report,args.methodIds);
    await fs.writeFile(path.join(dir,'dex-input.json'),bytes);
    return {...plan,source:{jobId:job.id,artifact:'dex.json',snapshot:'dex-input.json',sha256:captureHash(bytes)}};
  });
}
