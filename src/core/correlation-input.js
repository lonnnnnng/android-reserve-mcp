import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { validProcessIdentity } from './process-identity.js';
import { aborted } from './deadline.js';

export const captureHash=bytes=>createHash('sha256').update(bytes).digest('hex');
export const CAPTURE_LIMIT=4*1024*1024;
const identity=stat=>[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs];
const same=(a,b)=>a.every((v,index)=>v===b[index]);

export async function pinCaptureFile(context,original,{job,file='result.json'}={}){
  const canonical=await context.paths.input(job?await context.paths.artifact(job.dir,file):original);
  return {original:path.resolve(original),canonical,identity:identity(await fs.stat(canonical,{bigint:true}))};
}

export async function captureFile(context,input,signal,{job,file='result.json',maximum=CAPTURE_LIMIT}={}) {
  const current=await context.paths.input(job?await context.paths.artifact(job.dir,file):input.original);
  const before=await fs.stat(current,{bigint:true});
  if(current!==input.canonical||!same(identity(before),input.identity))throw new Error('关联输入在排队期间改变');
  const handle=await fs.open(current,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    const opened=await handle.stat({bigint:true}),verified=await context.paths.input(job?await context.paths.artifact(job.dir,file):input.original),after=await fs.stat(verified,{bigint:true});
    // long: 每个角色只能读取自己的任务目录；允许根内的另一任务也不能冒充原sourceJobId。
    if(!same(identity(opened),input.identity)||verified!==current||!same(identity(after),input.identity))throw new Error('关联输入在打开期间改变');
    if(!opened.isFile()||opened.size>maximum)throw new Error('关联证据超过4MiB总预算或角色字节预算');
    const buffer=Buffer.alloc(maximum+1);let size=0;
    while(size<buffer.length){aborted(signal);const read=await handle.read(buffer,size,buffer.length-size,null);if(!read.bytesRead)break;size+=read.bytesRead;}
    if(size>maximum)throw new Error('关联证据超过4MiB总预算或角色字节预算');
    if(!same(identity(await handle.stat({bigint:true})),input.identity))throw new Error('关联输入在读取期间改变');
    return buffer.subarray(0,size);
  }finally{await handle.close();}
}

export async function captureJob(context,id,label) {
  const job=await context.jobs.get(id);
  if(job.id!==id||job.label!==label||!['succeeded','partial'].includes(job.state)||job.result!=='result.json')throw new Error('来源必须是ID一致且已完成的'+label+'任务');
  return {...job,input:await pinCaptureFile(context,path.join(job.dir,'result.json'),{job})};
}

export function fridaCapture(value,scriptId) {
  const record=value?.structuredContent,observation=record?.normalized_result,reasons=[];
  if(record?.operation!=='frida_session_status'||typeof observation?.session_id!=='string'||!observation.session_id||record.parameters?.session_id!==observation.session_id||!Array.isArray(observation.messages))throw new Error('来源不是完整的Frida状态快照');
  if(observation.messages.length>4000||observation.messages.some(message=>!message||typeof message!=='object'||Array.isArray(message)))throw new Error('状态快照包含无效消息结构或超过4000消息');
  const selected=observation.messages.map((message,index)=>({message,index})).filter(({message})=>message.script_id===scriptId);
  if(!selected.length)throw new Error('状态快照中没有指定scriptId的消息');
  if(observation.messages_truncated!==false||record.partial||observation.partial||value.isError)reasons.push('source-capture-incomplete');
  if(selected.some(({message})=>message.type!=='send'||typeof message.payload?.event!=='string'||message.partial||Object.entries(message).some(([key,v])=>(key==='truncated'||key.endsWith('_truncated'))&&v!==false)))reasons.push('source-message-incomplete');
  const eventMessages=selected.filter(({message})=>typeof message.payload?.event==='string');
  const events=eventMessages.map(({message})=>message.payload);
  if (!validProcessIdentity(value.processIdentity)) reasons.push('source-process-identity-unverified');
  else if (value.processIdentity.pid !== observation.pid || value.processIdentity.serial !== observation.device_id) reasons.push('source-process-identity-mismatch');
  if(events.some(event=>event.pid!==observation.pid))reasons.push('source-process-mismatch');
  return{events,reasons,source:{processIdentity:value.processIdentity,scriptId,sessionId:observation.session_id,deviceId:observation.device_id,pid:observation.pid,messageIndices:eventMessages.map(({index})=>index)}};
}

export async function captureWebviewJobs(context,args) {
  const ids=args.sourceJobs;
  if(!ids||!args.scriptId||!['webview-owned-v1','webview-owned-inventory-v1'].includes(args.contract)||!Array.isArray(ids.dom)||ids.dom.length<1||ids.dom.length>2)throw new Error('WebView任务输入需要contract、scriptId及open/source/network/dom/frida角色');
  const roles=[['open',ids.open,'WebView open'],['source',ids.source,'WebView source'],['network',ids.network,'WebView network'],['frida',ids.frida,'Frida status'],...ids.dom.map((id,index)=>['dom'+index,id,'WebView dom'])];
  if(new Set(roles.map(row=>row[1])).size!==roles.length)throw new Error('来源任务角色不能重复');
  const jobs=[];for(const [role,id,label]of roles){const job=await captureJob(context,id,label);const file=role==='source'?'captured.js':role.startsWith('dom')?'captured.html':null;jobs.push({role,job,body:file?await pinCaptureFile(context,path.join(job.dir,file),{job,file}):null});}
  return async(signal,dir)=>{
    let total=0;const values={},manifest=[],reasons=[];
    await fs.mkdir(path.join(dir,'sources'));
    async function read(role,job,input,file='result.json',maximum=CAPTURE_LIMIT){
      const bytes=await captureFile(context,input,signal,{job,file,maximum:Math.min(maximum,CAPTURE_LIMIT-total)});total+=bytes.length;
      const snapshot='sources/'+role+'-'+file;await fs.writeFile(path.join(dir,snapshot),bytes);
      manifest.push({role,jobId:job.id,artifact:file,snapshot,sha256:captureHash(bytes),bytes:bytes.length});return bytes;
    }
    for(const {role,job} of jobs){values[role]=JSON.parse((await read(role,job,job.input)).toString('utf8'));if(job.state==='partial')reasons.push('source-job-partial');}
    for(const {role,job,body}of jobs.filter(row=>row.role==='source'||row.role.startsWith('dom'))){
      const meta=values[role],kind=role==='source'?'js':'html',file='captured.'+kind;
      if(meta?.artifact!==file||meta.kind!==kind)throw new Error('来源产物kind/名称不匹配: '+role);
      const bytes=await read(role,job,body,file,kind==='js'?32000:2*1024*1024);
      if(meta.bytes!==bytes.length||meta.sha256!==captureHash(bytes))throw new Error('来源产物正文SHA/字节数不匹配: '+role);
      values[role+'Text']=bytes.toString('utf8');
    }
    const status=values.frida,observation=status?.structuredContent?.normalized_result;
    return {value:{contract:args.contract,web:{opened:values.open,source:values.source,sourceText:values.sourceText,network:values.network,domSnapshots:ids.dom.map((_,index)=>({capture:values['dom'+index],html:values['dom'+index+'Text']}))},frida:{sessionId:observation?.session_id,scriptId:args.scriptId,status}},manifest,reasons};
  };
}
