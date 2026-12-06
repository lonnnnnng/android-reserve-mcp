import fs from 'node:fs/promises';
import path from 'node:path';
import {CAPTURE_LIMIT,captureJob,pinCaptureFile,captureFile,captureHash} from './correlation-input.js';

export async function captureCatalogJobs(context,args) {
  if(args.contract!=='catalog-request-v1'||!args.scriptId||!args.methodId)throw new Error('Catalog需要contract、scriptId和精确methodId');
  const ids=args.sourceJobs, roles=[];
  for(const [role,label]of [['open','WebView open'],['source','WebView source'],['network','WebView network'],['frida','Frida status']])if(ids[role])roles.push({role,id:ids[role],label});
  for(const role of ['body','dom']){
    if(ids[role]!==undefined&&(!Array.isArray(ids[role])||ids[role].length>8))throw new Error(role+'最多8个任务');
    for(const [i,id]of (ids[role]||[]).entries())roles.push({role:role+i,id,label:'WebView '+role});
  }
  if(ids.dex){const job=await context.jobs.get(ids.dex);if(!['原始DEX class','原始DEX method'].includes(job.label))throw new Error('dex来源必须为原始DEX class/method');roles.push({role:'dex',id:ids.dex,label:job.label});}
  if(!roles.length||new Set(roles.map(r=>r.id)).size!==roles.length)throw new Error('Catalog来源不能为空或重复使用同一任务');
  const jobs=[];
  for(const role of roles){
    const job=await captureJob(context,role.id,role.label),file=role.role==='source'?'captured.js':role.role==='dex'?'dex.json':role.role.startsWith('body')?'captured.body':role.role.startsWith('dom')?'captured.html':null;
    jobs.push({...role,job,file,pinned:file?await pinCaptureFile(context,path.join(job.dir,file),{job,file}):null});
  }
  return async(signal,dir)=>{
    let total=0;const records={},manifest=[],reasons=[];
    await fs.mkdir(path.join(dir,'sources'));
    const read=async(row,file,pinned)=>{
      const bytes=await captureFile(context,pinned,signal,{job:row.job,file,maximum:Math.min(row.role==='source'?64000:CAPTURE_LIMIT,CAPTURE_LIMIT-total)});total+=bytes.length;
      const snapshot=`sources/${row.role}-${file}`;await fs.writeFile(path.join(dir,snapshot),bytes);
      const reference={role:row.role,jobId:row.id,artifact:file,snapshot,sha256:captureHash(bytes),bytes:bytes.length};manifest.push(reference);
      return {bytes,reference};
    };
    for(const row of jobs){
      const meta=await read(row,'result.json',row.job.input),value=JSON.parse(meta.bytes.toString('utf8'));
      const record={value,rawResult:meta.bytes.toString('utf8'),reference:meta.reference};records[row.role]=record;
      if(row.job.state==='partial')reasons.push('source-job-partial:'+row.role);
      if(row.file){
        const body=await read(row,row.file,row.pinned);record.text=body.bytes.toString('utf8');record.artifact=body.reference;
        if(row.role==='dex'){
          if(value.kind!=='raw-dex-query'||value.report!=='dex.json')throw new Error('DEX来源摘要不匹配');
          if(value.reportSha256&&(value.reportSha256!==body.reference.sha256||value.reportBytes!==body.bytes.length))throw new Error('DEX报告SHA/长度与摘要不符');
          record.report=JSON.parse(record.text);if(record.report.kind!=='raw-dex-query'||'原始DEX '+record.report.action!==row.label)throw new Error('DEX报告与任务不符');
        }else{
          const kind=row.role==='source'?'js':row.role.startsWith('body')?'body':'html';
          // long: 报告与正文一起固定，不能让另一任务的同名文件或后来换掉的正文补齐原角色。
          if(value.artifact!==row.file||value.kind!==kind||value.bytes!==body.bytes.length||value.sha256!==body.reference.sha256)throw new Error('来源正文SHA/长度/kind不匹配:'+row.role);
        }
      }
    }
    return {value:{contract:args.contract,scriptId:args.scriptId,methodId:args.methodId,records},manifest,reasons};
  };
}
