import fs from 'node:fs/promises';
import path from 'node:path';
import { CAPTURE_LIMIT, captureHash, pinCaptureFile, captureFile, captureJob, captureWebviewJobs, fridaCapture } from './correlation-input.js';
import { correlateKmpCausal } from './kmp-correlation.js';
import { aborted } from './deadline.js';
import { correlateComposeCausal } from './compose-correlation.js';
import { correlateRnNativeFabricCausal, parseRnLogcatCapture } from './rn-cdp.js';
import { correlateWebviewCausal } from './webview-correlation.js';
import { captureCatalogJobs } from './business-input.js';
import { correlateCatalog,catalogRecovery,materializeCatalogReferences } from './catalog-correlation.js';
import { correlateOkHttp } from './okhttp-correlation.js';
import {readReplay,replayExpected,REPLAY_LIMIT} from './replay.js';

export async function frameworkCorrelation(context, args) {
  if (!['compose','react-native','webview','kmp','okhttp'].includes(args.profile)) throw new Error('correlate必须明确profile=compose/react-native/webview/kmp/okhttp');
  if ([args.path,args.sourceJobId,args.sourceJobs].filter(Boolean).length!==1) throw new Error('关联输入必须在path/sourceJobId/sourceJobs中选择一个');
  let sourceJob, input, assemble;
  if(args.sourceJobs){
    if(args.profile!=='webview')throw new Error('sourceJobs仅支持webview');
    assemble=args.contract==='catalog-request-v1'?await captureCatalogJobs(context,args):await captureWebviewJobs(context,args);
  }else if(args.sourceJobId){
    if(args.profile==='webview')throw new Error('WebView需要按角色指定sourceJobs');
    if(args.profile==='react-native'){
      if(args.scriptId||!args.operationId)throw new Error('RN任务输入需要operationId，不能传scriptId');
      sourceJob=await captureJob(context,args.sourceJobId,'ADB logcat');
    }else{
      if(!args.scriptId)throw new Error('状态任务输入必须明确scriptId');
      sourceJob=await captureJob(context,args.sourceJobId,'Frida status');
    }
    input=sourceJob.input;
  }else{
    if(args.scriptId||args.operationId||args.contract||args.methodId)throw new Error('path输入不能混用任务选择参数');
    input=await pinCaptureFile(context,args.path);
  }
  return context.jobs.start('框架显式因果关联 '+args.profile,async(signal,dir)=>{
    aborted(signal);
    let bytes,value,manifest,sourceReasons=[];
    if(assemble){const combined=await assemble(signal,dir);value=combined.value;manifest=combined.manifest;sourceReasons=combined.reasons;bytes=Buffer.from(JSON.stringify(value));if(bytes.length>CAPTURE_LIMIT)throw new Error('关联快照超过4MiB');}
    else{
      bytes=await captureFile(context,input,signal,{job:sourceJob,maximum:sourceJob?CAPTURE_LIMIT:REPLAY_LIMIT});
      // long: 只有可解析且通过后续校验的离线封套才能扩展读取预算，损坏的大文件仍按原始采集上限拒绝。
      try{value=JSON.parse(bytes.toString('utf8'));}catch(error){
        if(bytes.length>CAPTURE_LIMIT)throw new Error('关联原始输入超过4MiB，且不是有效的离线JSON包',{cause:error});
        throw error;
      }
      if(value?.schema!=='business-replay-v1'&&bytes.length>CAPTURE_LIMIT)throw new Error('关联原始输入超过4MiB');
    }
    let replay;
    if(value?.schema==='business-replay-v1'){
      if(assemble||sourceJob)throw new Error('离线包仅用于path');
      replay=readReplay(value,args.profile);value=replay.payload;sourceReasons.push(...replay.sourceReasons);
    }
    let events=Array.isArray(value)?value:value?.events??value?.captured;
    let source={file:'correlation-input.json',jsonPointer:(replay?'/payload':'')+(Array.isArray(value)?'':Array.isArray(value?.events)?'/events':'/captured')};
    if(replay&&args.profile==='okhttp'&&replay.scriptId){const projected=fridaCapture(value,replay.scriptId);events=projected.events;sourceReasons.push(...projected.reasons);source={file:'correlation-input.json',jsonPointer:'/payload/structuredContent/normalized_result/messages',...projected.source};}
    if(sourceJob){
      if(sourceJob.state==='partial')sourceReasons.push('source-job-partial');
      if(args.profile==='react-native'){
        const parsed=parseRnLogcatCapture(value,{operationId:args.operationId,captureId:sourceJob.id});events=parsed.events;sourceReasons.push(...parsed.reasons);
        source={file:'correlation-input.json',jsonPointer:'/stdout',jobId:sourceJob.id,operationId:args.operationId,lineNumbers:events.map(row=>row.sequence),captureProfile:value.capture?.profile,processIdentity:value.capture?.processIdentity,...(value.capture?.window?{window:value.capture.window}:{})};
      }else{
        const projected=fridaCapture(value,args.scriptId);events=projected.events;sourceReasons.push(...projected.reasons);
        source={file:'correlation-input.json',jsonPointer:'/structuredContent/normalized_result/messages',jobId:sourceJob.id,...projected.source};
      }
    }
    if(args.profile!=='webview'&&(!Array.isArray(events)||events.length>4000))throw new Error('关联证据events/captured必须为最多4000项数组');
    // long: 正式状态来源必须属于固定自有样本；只有离线事件时仍明确标注调用方提供的来源边界。
    if(args.profile==='okhttp'&&value.structuredContent&&value.processIdentity?.packageName!=='dev.androidreserve.network')sourceReasons.push('okhttp-target-package-mismatch');
    await fs.writeFile(path.join(dir,'correlation-input.json'),bytes);aborted(signal);
    const catalog=args.profile==='webview'&&value.contract==='catalog-request-v1';
    const analysis=catalog?catalogRecovery(await correlateCatalog(value,{dir,signal}),value,assemble?context:null):args.profile==='okhttp'?correlateOkHttp(events):args.profile==='webview'?correlateWebviewCausal(value):args.profile==='compose'?correlateComposeCausal(events):args.profile==='kmp'?correlateKmpCausal(events):correlateRnNativeFabricCausal({events});
    if(catalog)manifest=await materializeCatalogReferences(value,analysis,dir);
    // long: JSON pointer属于本次任务保留的快照；原状态任务只作来源记录，离线搬迁后也能按引用直接打开原件。
    if(args.profile==='okhttp')for(const operation of analysis.operations)for(const ref of Object.values(operation.references)){ref.jobId=path.basename(dir);ref.file='correlation-input.json';ref.artifact='correlation-input.json';ref.sha256=captureHash(bytes);ref.jsonPointer=source.messageIndices?source.jsonPointer+'/'+source.messageIndices[ref.eventIndex]+'/payload':source.jsonPointer+'/'+ref.eventIndex;if(source.jobId)ref.originJobId=source.jobId;}
    if(args.profile==='webview')source={file:'correlation-input.json',jsonPointer:replay?'/payload':'',...(manifest||replay?.origin?.source?.artifacts?{artifacts:manifest||replay.origin.source.artifacts}:{})};
    if(sourceReasons.length){analysis.status='partial';analysis.partial=true;analysis.chain=[];analysis.reasons=[...new Set([...analysis.reasons,...sourceReasons])];if(analysis.gaps)for(const code of [...new Set(sourceReasons)])analysis.gaps.push({code,role:'source',kind:'recapture',message:'来源任务或消息不完整，重新采集；不得以完整的下游片段覆盖来源缺口'});}
    const matchedExpected=replay?JSON.stringify(replayExpected(analysis))===JSON.stringify(replay.expected):undefined;
    if(replay&&!matchedExpected){analysis.status='partial';analysis.partial=true;analysis.chain=[];analysis.reasons.push('replay-result-mismatch');}
    return {...analysis,profile:args.profile,sourceReasons:[...new Set(sourceReasons)],input:{sha256:captureHash(bytes),bytes:bytes.length,snapshot:'correlation-input.json'},source,...(replay?{replay:{matchedExpected,sourceJobId:replay.origin?.jobId,originalInputSha256:replay.originalInput.sha256}}:{}),
      provenance:sourceJob||assemble?'workspace-task-snapshots; identities checked, persisted files are not cryptographically authenticated':'caller-supplied-capture; identity and markers checked, runtime origin not independently authenticated'};
  });
}
