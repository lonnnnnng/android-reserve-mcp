import fs from 'node:fs/promises';
import path from 'node:path';
import { CAPTURE_LIMIT, captureHash, pinCaptureFile, captureFile, captureJob, captureWebviewJobs, fridaCapture } from './correlation-input.js';
import { correlateKmpCausal } from './kmp-correlation.js';
import { aborted } from './deadline.js';
import { correlateComposeCausal } from './compose-correlation.js';
import { correlateRnNativeFabricCausal, parseRnLogcatCapture } from './rn-cdp.js';
import { correlateWebviewCausal } from './webview-correlation.js';

export async function frameworkCorrelation(context, args) {
  if (!['compose','react-native','webview','kmp'].includes(args.profile)) throw new Error('correlate必须明确profile=compose/react-native/webview/kmp');
  if ([args.path,args.sourceJobId,args.sourceJobs].filter(Boolean).length!==1) throw new Error('关联输入必须在path/sourceJobId/sourceJobs中选择一个');
  let sourceJob, input, assemble;
  if(args.sourceJobs){
    if(args.profile!=='webview')throw new Error('sourceJobs仅支持webview');
    assemble=await captureWebviewJobs(context,args);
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
    if(args.scriptId||args.operationId||args.contract)throw new Error('path输入不能混用任务选择参数');
    input=await pinCaptureFile(context,args.path);
  }
  return context.jobs.start('框架显式因果关联 '+args.profile,async(signal,dir)=>{
    aborted(signal);
    let bytes,value,manifest,sourceReasons=[];
    if(assemble){const combined=await assemble(signal,dir);value=combined.value;manifest=combined.manifest;sourceReasons=combined.reasons;bytes=Buffer.from(JSON.stringify(value));if(bytes.length>CAPTURE_LIMIT)throw new Error('关联快照超过4MiB');}
    else{bytes=await captureFile(context,input,signal,{job:sourceJob});value=JSON.parse(bytes.toString('utf8'));}
    let events=Array.isArray(value)?value:value?.events??value?.captured;
    let source={file:'correlation-input.json',jsonPointer:Array.isArray(value)?'':Array.isArray(value?.events)?'/events':'/captured'};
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
    await fs.writeFile(path.join(dir,'correlation-input.json'),bytes);aborted(signal);
    const analysis=args.profile==='webview'?correlateWebviewCausal(value):args.profile==='compose'?correlateComposeCausal(events):args.profile==='kmp'?correlateKmpCausal(events):correlateRnNativeFabricCausal({events});
    if(args.profile==='webview')source={file:'correlation-input.json',jsonPointer:'',...(manifest?{artifacts:manifest}:{})};
    if(sourceReasons.length){analysis.status='partial';analysis.partial=true;analysis.chain=[];analysis.reasons=[...new Set([...analysis.reasons,...sourceReasons])];}
    return {...analysis,profile:args.profile,input:{sha256:captureHash(bytes),bytes:bytes.length,snapshot:'correlation-input.json'},source,
      provenance:sourceJob||assemble?'workspace-task-snapshots; identities checked, persisted files are not cryptographically authenticated':'caller-supplied-capture; identity and markers checked, runtime origin not independently authenticated'};
  });
}
