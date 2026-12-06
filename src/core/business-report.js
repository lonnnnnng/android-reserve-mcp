import fs from 'node:fs/promises';
import path from 'node:path';
import {captureJob,pinCaptureFile,captureFile,captureHash} from './correlation-input.js';
import {replayExpected,replayDigest,readReplay,REPLAY_LIMIT} from './replay.js';

const safe=value=>String(value??'').replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c])).replace(/[\r\n]/g,' ').replace(/([\\`*_[\]{}|])/g,'\\$1').slice(0,2000);
export async function businessReport(context,args){
  const meta=await context.jobs.get(args.sourceJobId);
  if(!['框架显式因果关联 webview','框架显式因果关联 okhttp'].includes(meta.label))throw new Error('报告需要已完成Catalog或OkHttp关联任务');
  const job=await captureJob(context,args.sourceJobId,meta.label),pinned=await pinCaptureFile(context,path.join(job.dir,'correlation-input.json'),{job,file:'correlation-input.json'});
  return context.jobs.start('业务证据报告',async(signal,dir)=>{
    const resultBytes=await captureFile(context,job.input,signal,{job}),result=JSON.parse(resultBytes);
    if(!['catalog-request-v1','okhttp-owned-v1'].includes(result.contract))throw new Error('当前报告仅支持Catalog/OkHttp合同');
    const bytes=await captureFile(context,pinned,signal,{job,file:'correlation-input.json',maximum:REPLAY_LIMIT});
    if(result.input?.sha256!==captureHash(bytes)||result.input.bytes!==bytes.length)throw new Error('关联输入与原始结果哈希不符');
    // long: 报告内嵌所有重算输入，移动文件后无需原任务目录；哈希检测意外改动，不作为真实性签名。
    if(result.replay?.matchedExpected===false)throw new Error('离线重算不匹配，不能重新导出覆盖原期望');
    let payload=JSON.parse(bytes),prior;
    if(payload.schema==='business-replay-v1'){prior=readReplay(payload,result.profile);payload=prior.payload;}
    const replay={schema:'business-replay-v1',profile:result.profile,scriptId:prior?.scriptId||result.source?.scriptId,payload,payloadSha256:captureHash(Buffer.from(JSON.stringify(payload))),expected:prior?.expected||replayExpected(result),sourceReasons:prior?.sourceReasons||result.sourceReasons||[],originalInput:prior?.originalInput||{sha256:captureHash(bytes),base64:bytes.toString('base64')},origin:prior?.origin||{jobId:job.id,resultSha256:captureHash(resultBytes),inputSha256:captureHash(bytes),source:result.source,provenance:result.provenance},exports:[...(prior?.exports||[]),{jobId:job.id,resultSha256:captureHash(resultBytes)}]};
    if(replay.exports.length>16)throw new Error('离线导出历史超过16代');replay.bundleSha256=replayDigest(replay);
    const replayText=JSON.stringify(replay);if(Buffer.byteLength(replayText)>REPLAY_LIMIT)throw new Error('离线包超过16MiB');
    await fs.writeFile(path.join(dir,'replay.json'),replayText);
    const lines=['# 业务行为证据报告','',`合同：${safe(result.contract)}；状态：${safe(result.status)}`,'',`来源任务：${safe(job.id)}`,'',`来源边界：${safe(result.provenance)}`,'','## 输入证据支持的关系',''];
    for(const edge of result.chain||[])lines.push(`- ${safe(edge.from)} → ${safe(edge.to)}（${safe(edge.kind||edge.relation)}）`);
    if(!result.chain?.length)lines.push('当前证据未形成通过的完整关系链。');
    // long: 关系成立并不等于请求成功；报告必须保留HTTP错误、传输失败及实际业务值，partial中的操作仍只作为候选。
    lines.push('','## 业务结果','',result.partial?'以下操作含未通过核验的候选，请结合缺口阅读。':'以下操作已通过本合同核验。','');
    for(const operation of result.operations||[])lines.push(result.contract==='okhttp-owned-v1'
      ?`- 请求 ${safe(operation.httpRequestId||operation.requestInvocationId)}：${safe(operation.kind)}；状态 ${safe(operation.status)}；结果 ${safe(operation.result)}`
      :`- 请求 ${safe(operation.httpRequestId)}：SKU ${safe(operation.sku)}；库存 ${safe(operation.stock)}；Java调用 ${safe(operation.invocationId)}`);
    for(const observation of result.observations||[])lines.push(`- 请求 ${safe(observation.httpRequestId||observation.requestId)}：${safe(observation.kind)}；状态 ${safe(observation.status)}；${safe(observation.statement)}`);
    lines.push('','## 候选与缺失证据','');
    for(const candidate of result.candidates||[])lines.push('- '+safe(candidate));
    for(const gap of result.gaps||[])lines.push(`- ${safe(gap.code)} / ${safe(gap.role)} / ${safe(gap.kind)}：${safe(gap.message)}`);
    for(const reason of result.reasons||[])if(!result.gaps?.some(g=>g.code===reason))lines.push('- '+safe(reason));
    lines.push('','## 产物身份与引用','',safe(JSON.stringify(result.artifactIdentity||result.runtime||{})),'');
    for(const operation of result.operations||[])for(const [role,ref]of Object.entries(operation.references||{}))lines.push(`- ${safe(role)}：任务 ${safe(ref.jobId)} / ${safe(ref.artifact)} / ${safe(ref.jsonPointer||ref.selector)} / SHA ${safe(ref.sha256||'见replay原件')}`);
    for(const observation of result.observations||[])for(const ref of observation.references||[])lines.push(`- ${safe(observation.httpRequestId||observation.requestId)} ${safe(observation.kind)}：任务 ${safe(ref.jobId)} / ${safe(ref.artifact)} / ${safe(ref.jsonPointer)} / SHA ${safe(ref.sha256||'见replay原件')}`);
    lines.push('','## 离线复核','',`调用 framework.correlate，profile=${safe(result.profile)}，path 指向本报告的 replay.json。结果会标明调用方提供的离线来源；历史会话不可用于补采。`,'',safe(result.limitation),'');
    await fs.writeFile(path.join(dir,'report.md'),lines.join('\n'));
    const manifest={schema:1,files:[{path:'report.md',sha256:captureHash(Buffer.from(lines.join('\n')))},{path:'replay.json',sha256:captureHash(Buffer.from(replayText))}],sourceJobId:job.id};
    await fs.writeFile(path.join(dir,'manifest.json'),JSON.stringify(manifest,null,2));
    return {report:'report.md',replay:'replay.json',manifest:'manifest.json',replayPath:path.join(dir,'replay.json'),status:result.status,partial:result.partial,nextSteps:[{tool:'artifacts',arguments:{action:'read',jobId:path.basename(dir),path:'report.md'}}]};
  });
}
