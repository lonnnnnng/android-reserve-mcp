import { validProcessIdentity } from './process-identity.js';
import { businessReport } from './business-report.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { within } from './paths.js';
const key = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);

function requestSnapshot(row, source, capturedAt) {
  return { source, capturedAt: capturedAt ?? null, state: row.failure ? 'failed' : row.finished ? 'finished' : 'pending',
    url: row.url, method: row.method, status: row.response?.status ?? row.status, failure: row.failure,
    timestamp: row.timestamp, encodedDataLength: row.encodedDataLength, captureRevision: row.captureRevision, elapsed: row.elapsed, responseTimestamp: row.responseTimestamp, terminalTimestamp: row.terminalTimestamp, transport: row.response ? { protocol: row.response.protocol, remoteIPAddress: row.response.remoteIPAddress, remotePort: row.response.remotePort, connectionReused: row.response.connectionReused, timing: row.response.timing } : row.transport,
    servedFromCache: row.servedFromCache, fromPrefetchCache: row.response?.fromPrefetchCache ?? row.fromPrefetchCache, diagnostic: row.diagnostic,
    fromDiskCache: row.response?.fromDiskCache ?? row.fromDiskCache, fromServiceWorker: row.response?.fromServiceWorker ?? row.fromServiceWorker,
    redirects: row.redirects, redirectsTruncated: row.redirectsTruncated, captureClosed: row.captureClosed, closeReason: row.closeReason };
}

export function mergeEvidenceNode(prior, next) {
  if (next.kind !== 'webview-request') {
    let mismatch = next.kind === 'artifact' && prior?.bytes !== undefined && next.bytes !== undefined && prior.bytes !== next.bytes;
    const node = { ...prior, ...next };
    if (next.kind === 'artifact') {
      // long: 同一内容可能来自多份文件；双方累计来源和矛盾字节数都保留，不能由后合并的快照抹掉。
      const paths = [...new Set([...(prior?.sourcePaths || []), ...(next.sourcePaths || []), prior?.sourcePath, next.sourcePath].filter(Boolean))].sort();
      if (paths.length) { node.sourcePaths = paths; node.sourcePath = paths[0]; }
      const counts = [...new Set([...(prior?.byteCounts || []), ...(next.byteCounts || []), prior?.bytes, next.bytes].filter(value => value !== undefined))].sort((a, b) => a - b);
      if (counts.length > 1) { mismatch = true; node.byteCounts = counts; node.bytes = undefined; }
    }
    return { node, partial: !!mismatch };
  }
  const snapshots = new Map();
  for (const node of [prior, next].filter(Boolean)) {
    for (const snapshot of node.observations || [requestSnapshot(node, { legacy: true }, null)]) snapshots.set(key(snapshot), snapshot);
  }
  const observations = [...snapshots.values()].sort((a, b) => key(a).localeCompare(key(b)));
  const finished = observations.filter(row => row.state === 'finished'), failed = observations.filter(row => row.state === 'failed');
  const sourceConflict = ['servedFromCache','fromDiskCache','fromServiceWorker','fromPrefetchCache'].some(field => new Set(finished.map(row=>row[field]).filter(value=>typeof value==='boolean')).size>1);
  const terminalConflict = !!prior?.terminalConflict || !!next.terminalConflict || sourceConflict || (finished.length > 0 && failed.length > 0) ||
    new Set(finished.map(row => key([row.status ?? null, row.url ?? null, row.method ?? null]))).size > 1 ||
    new Set(failed.map(row => key(row.failure))).size > 1;
  const candidates = finished.length ? finished : failed.length ? failed : observations;
  const selected = [...candidates].sort((a, b) => {
    const time = row => typeof row.capturedAt === 'number' ? row.capturedAt : Date.parse(row.capturedAt) || 0;
    return time(a) - time(b) || key(a).localeCompare(key(b));
  }).at(-1) || {};
  const truncated = observations.length > 128 || !!prior?.observationsTruncated || !!next.observationsTruncated;
  // long: 同一CDP请求的旧pending快照不能覆盖终态；冲突终态保留双方原件并标partial，不凭输入顺序挑选成功。
  const node = { ...prior, ...next, ...selected, state: terminalConflict ? 'conflicting-terminal' : selected.state,
    finished: !terminalConflict && selected.state === 'finished', status: terminalConflict ? undefined : selected.status,
    failure: terminalConflict ? undefined : selected.failure, observations: observations.slice(-128),
    ...(terminalConflict ? { terminalConflict: true } : {}), ...(truncated ? { observationsTruncated: true } : {}) };
  return { node, partial: terminalConflict || truncated || observations.some(row => row.redirectsTruncated) };
}

export function indexEvidence(jobId, sources) {
  const nodes = new Map(), edges = new Map(); let partial = false, scanned = 0, graphBytes = 0;
  const take = (values, maximum) => {
    if (!Array.isArray(values)) { if (values != null) partial = true; return []; }
    // long: 专用索引预算比通用遍历更小；每次裁剪都须传播partial，不能依赖后续walk替它标记遗漏。
    if (values.length > maximum) partial = true;
    return values.slice(0, maximum);
  };
  const add = (kind, identity, data) => {
    const id=kind+':'+key(identity), prior=nodes.get(id); if(!prior&&nodes.size>=20000){partial=true;return null;}
    const merged=mergeEvidenceNode(prior,{id,kind,...Object.fromEntries(Object.entries(data).filter(([,v])=>v!==undefined))});partial ||= merged.partial;
    const bytes=Buffer.byteLength(JSON.stringify(merged.node))-(prior?Buffer.byteLength(JSON.stringify(prior)):0);
    // long: 完整DEX身份和累计请求快照会扩大单节点；证据图同时限制UTF-8总量，省略后必须降为partial。
    if(graphBytes+bytes>16*1024*1024-16384){partial=true;return prior?id:null;}
    graphBytes+=bytes;nodes.set(id,merged.node);return id;
  };
  const edge = (from,to,relation,source,strength) => {
    if(!from||!to)return;const e={from,to,relation,source,strength},id=key(e);if(edges.has(id))return;
    const bytes=Buffer.byteLength(JSON.stringify(e))+1;
    if(edges.size>=40000||graphBytes+bytes>16*1024*1024-16384){partial=true;return;}graphBytes+=bytes;edges.set(id,e);
  };
  const run=add('run',jobId,{jobId});
  function dexDefinition(row, citation) {
    if(!sha(row?.definitionId)||!sha(row.identity?.dexSha256)||!sha(row.identity?.inputSha256))return null;
    const origin=row.identity, dex=add('artifact',origin.dexSha256.toLowerCase(),{sha256:origin.dexSha256.toLowerCase()});
    const definition=add(row.methodId?'dex-method-definition':'dex-class-definition',row.definitionId,{definitionId:row.definitionId,className:row.className,methodName:row.methodName,methodId:row.methodId,descriptor:row.descriptor,identity:origin,runtimeSelector:row.runtimeSelector});
    edge(run,dex,'indexes-raw-dex',citation,'dex-content-hash');
    if(origin.dexEntry!=='<standalone-dex>'){
      const input=add('artifact',origin.inputSha256.toLowerCase(),{sha256:origin.inputSha256.toLowerCase()});
      const member=add('dex-member',[origin.inputSha256,origin.source,origin.dexEntry,origin.zipIndex,origin.dexSha256],{source:origin.source,dexEntry:origin.dexEntry,zipIndex:origin.zipIndex,dexSha256:origin.dexSha256});
      edge(input,member,'contains-root-dex-member',citation,'reported-zip-entry');edge(member,dex,'has-content',citation,'dex-content-hash');
    }
    edge(dex,definition,row.methodId?'defines-raw-method':'defines-raw-class',citation,'raw-dex-index');
    if(row.methodId&&sha(row.classDefinitionId)){
      const cls=add('dex-class-definition',row.classDefinitionId,{definitionId:row.classDefinitionId,className:row.className});
      edge(cls,definition,'declares-raw-method',citation,'raw-dex-class-method-index');
    }
    return definition;
  }
  function walk(value, pointer, source, scope, parentArtifact, depth=0) {
    if(!value||typeof value!=='object')return;
    if(++scanned>50000||depth>24){partial=true;return;}
    if(Array.isArray(value)){take(value,12000).forEach((v,i)=>walk(v,pointer+'/'+i,source,scope,parentArtifact,depth+1));return;}
    if(value.partial === true || value.truncated === true) partial = true;
    scope={...scope}; for(const [field,target] of [['session_id','session'],['device_id','device'],['script_id','script'],['traceId','trace']])if(typeof value[field]==='string')scope[target]=value[field];
    if(sha(value.mapping?.input?.sha256))scope.mappingHash=value.mapping.input.sha256.toLowerCase();
    if(Number.isSafeInteger(value.pid))scope.pid=value.pid;
    const citation={jobId,file:source,jsonPointer:pointer};
    if(validProcessIdentity(value.processIdentity)){
      const identity=value.processIdentity;
      scope.process=add('android-process',[identity.serial,identity.bootId,identity.pid,identity.starttime,identity.cmdline],{...identity});
      edge(run,scope.process,'captures-process',citation,'adb-boot-starttime-cmdline; not-causality');
    }
    let artifact=parentArtifact;
    const hash=sha(value.sha256)?value.sha256:sha(value.inputSha256)?value.inputSha256:sha(value.input?.sha256)?value.input.sha256:null;
    if(hash){artifact=add('artifact',hash.toLowerCase(),{sha256:hash.toLowerCase(),bytes:value.bytes,sourcePath:typeof value.path==='string'?value.path.slice(0,4096):undefined});edge(run,artifact,'uses-or-produces',citation,'content-hash');if(parentArtifact&&parentArtifact!==artifact)edge(artifact,parentArtifact,'reported-derived-from',citation,'report-structure');}
    if(typeof value.sessionId==='string'&&typeof value.processEpoch==='string'&&artifact){
      // long: CDP采集会话与进程代次是采集来源，不等于Frida的调用关联；只按实际正文哈希连到静态产物。
      const capture=add('webview-capture',[value.sessionId,value.processEpoch,jobId],{sessionId:value.sessionId,processEpoch:value.processEpoch,serial:value.serial,pid:value.pid,kindOfContent:value.kind,metadata:value.metadata});
      edge(capture,artifact,'captured-content',citation,'cdp-content-hash');
      if(scope.process)edge(capture,scope.process,'observed-in-process',citation,'adb-process-identity; not-causality');
      if(value.kind==='body'&&typeof value.metadata?.requestId==='string'){
        const row=value.metadata,request=add('webview-request',[[value.sessionId,value.processEpoch],row.requestId],{sessionId:value.sessionId,processEpoch:value.processEpoch,requestId:row.requestId,observations:[requestSnapshot(row,{...citation,jsonPointer:pointer+'/metadata'},value.capturedAt)]});
        edge(request,artifact,'captured-response-body',citation,'same-cdp-session-request-id-content-hash');
      }
    }
    if(typeof value.event==='string'&&scope.script){
      // long: PID/类名/RVA不能跨任务当唯一身份；只在会话+脚本+trace范围按报告的调用ID关联。
      const runtime=[scope.device,scope.session,scope.pid,scope.script,scope.trace,...(scope.process?[scope.process]:[])];
      const data={event:value.event,pid:value.pid,sequence:value.sequence,methodKey:value.methodKey,className:value.className,address:value.address,rva:value.rva,module:value.module,outcome:value.outcome};
      const event=add('runtime-event',[runtime,value.sequence,key(value)],data);edge(run,event,'observed-result',citation,'reported-runtime-event');
      if(scope.process)edge(event,scope.process,'observed-in-process',citation,'adb-process-identity; not-causality');
      if(value.receiverIdentity?.association==='jni-object-identity-history'&&typeof value.receiverIdentity.objectId==='string'){
        const object=add('java-runtime-object',[runtime,value.receiverIdentity.objectId],{scope,objectId:value.receiverIdentity.objectId});
        edge(event,object,'observes-receiver-identity',citation,'same-agent-jni-object-identity-history');
      }
      if(value.runtime==='mono'&&value.association==='mono-jit-info-method-identity'&&typeof value.imageGuid==='string'&&typeof value.metadataToken==='string'){
        // long: MVID和MethodDef只在本运行会话的Mono回核范围关联，不自动冒充与磁盘DLL哈希同构建。
        const method=add('managed-method',[runtime,value.imageGuid,value.metadataToken],{runtime:'mono',imageGuid:value.imageGuid,metadataToken:value.metadataToken,assemblyName:value.assemblyName,fullName:value.fullName,address:value.address,module:value.module,rva:value.rva});
        edge(event,method,'observes-resolved-managed-method',citation,'mono-jit-info-method-identity');
      }
      for(const field of ['invocationId','javaInvocationId'])if(typeof value[field]==='string'){
        const call=add('runtime-call',[runtime,value[field]],{scope,reportedInvocationId:value[field]});edge(event,call,field==='javaInvocationId'?'reported-within-java-call':'reported-call-phase',citation,'reported-same-script-call-id');
        if(field==='invocationId'&&typeof value.parentInvocationId==='string'){
          const parent=add('runtime-call',[runtime,value.parentInvocationId],{scope,reportedInvocationId:value.parentInvocationId});
          edge(call,parent,'within-java-original-call',citation,'same-agent-thread-call-stack');
        }
      }
      if(value.correlation?.association==='jni-isSameObject'&&typeof value.correlation.requestId==='string'&&typeof value.invocationId==='string'){
        const request=add('runtime-call',[runtime,value.correlation.requestId],{scope,reportedInvocationId:value.correlation.requestId});
        const reply=add('runtime-call',[runtime,value.invocationId],{scope,reportedInvocationId:value.invocationId});
        const relation=value.correlation.state==='reply-returned'?'reply-returned-for-object':value.correlation.state==='reply-threw'?'reply-threw-for-object':'reply-attempt-for-object';
        edge(reply,request,relation,citation,'same-agent-jni-object-identity');
      }
      if(typeof value.registrationId==='string'){const registration=add('jni-registration',[runtime,value.registrationId],{scope,registrationId:value.registrationId});edge(event,registration,'reported-registration-phase',citation,'reported-same-script-call-id');}
    }
    if(value.className&&Array.isArray(value.functions))for(const f of take(value.functions,1000))if(f.jvmSignature){
      const method=add('java-method',[artifact||jobId,value.className,f.jvmSignature,...(value.identity?[value.identity.dexSha256,value.identity.classIndex]:[])],{className:value.className,signature:f.jvmSignature,suspend:f.suspend,inline:f.inline,rawMethodId:f.rawMethodId,definitionResolution:f.definitionResolution});
      edge(artifact||run,method,f.exactDexMatch?'metadata-signature-matches-dex':'metadata-declares',citation,f.exactDexMatch?'exact-signature-in-same-artifact':'metadata-declaration');
      for(const candidate of take(f.definitionCandidates,16)){
        const definition=dexDefinition({definitionId:candidate.definitionId,identity:candidate.identity,className:value.className,methodId:f.rawMethodId},citation);
        edge(method,definition,f.exactDexMatch?'metadata-matches-raw-definition':'metadata-definition-candidate',citation,f.exactDexMatch?'raw-dex-complete-signature':'static-definition-candidate');
      }
      if(f.mapping?.status==='mapped'){
        const name=add('mapped-method-name',[scope.mappingHash||jobId,f.rawMethodId,f.mapping.originalSignature],{...f.mapping,mappingHash:scope.mappingHash});
        edge(method,name,'projects-original-method-name',citation,'caller-supplied-build-match-unverified');
      }
    }
    if(value.className&&Array.isArray(value.composeSignals))for(const item of take(value.composeSignals,1000))if(typeof item.jvmSignature==='string'&&item.signals&&typeof item.signals==='object'){
      const method=add('compose-method',[artifact||jobId,value.className,item.jvmSignature],{className:value.className,signature:item.jvmSignature,evidence:'composer-parameter-in-compiled-dex'});
      edge(artifact||run,method,'declares-compose-method-candidate',citation,'composer-signature-candidate');
      for(const [signal,count] of take(Object.entries(item.signals),32))if(Number.isSafeInteger(count)&&count>0){
        const candidate=add('compose-signal-candidate',[method,signal],{className:value.className,signature:item.jvmSignature,signal,count});
        edge(method,candidate,'has-compiled-compose-signal',citation,'compiled-invoke-reference-candidate');
      }
      for(const call of take(item.callsites,2000))if(Number.isSafeInteger(call.dexOffset)&&call.dexOffset>=0&&typeof call.targetSignature==='string'){
        const site=add('compose-callsite-candidate',[method,call.dexOffset,call.targetClass,call.targetSignature],{className:value.className,signature:item.jvmSignature,...call});
        edge(method,site,'contains-compiled-callsite',citation,'dex-invoke-offset-candidate');
      }
    }
    if(artifact&&Array.isArray(value.functions)&&!value.className){
      const location = row => ({ line:row.line,column:row.column,end:row.end });
      const functions=new Map();for(const f of take(value.functions,12000))if(Number.isInteger(f.start)){const node=add('js-function',[artifact,f.start,f.name],{name:f.name,start:f.start,location:location(f)});functions.set(f.start,node);edge(artifact,node,'contains-function',citation,'static-parser');}
      for(const c of take(value.calls,12000))if(functions.has(c.bindingFunctionStart)){const call=add('js-callsite',[artifact,c.start,c.callee],{callee:c.callee,start:c.start,location:location(c)});edge(call,functions.get(c.bindingFunctionStart),'lexical-binding-reference',citation,'static-lexical-resolution');}
    }
    if(Array.isArray(value.frameworks))for(const f of take(value.frameworks,100))if(f.name){const candidate=add('framework-candidate',[artifact||jobId,f.name],{name:f.name});edge(artifact||run,candidate,'candidate-framework',citation,'candidate-only');}
    for(const [field,child] of Object.entries(value))if(!['content','raw_result','annotations'].includes(field)&&!(value.kind==='source-map-position'&&field==='map'))walk(child,pointer+'/'+field.replaceAll('~','~0').replaceAll('/','~1'),source,scope,artifact,depth+1);
  }
  for(const source of sources){const hash=sha(source.artifactHash)?source.artifactHash.toLowerCase():null;const anchor=hash?add('artifact',hash,{sha256:hash}):null;walk(source.value,'',source.file,{},anchor);}
  for(const source of sources){
    // long: result.json中的classes/methods是计数摘要，完整数组只在DEX报告中；摘要不能被当作畸形数组而误标partial。
    const value=source.value;if(value?.kind!=='raw-dex-query'||!Array.isArray(value.classes))continue;
    const citation=pointer=>({jobId,file:source.file,jsonPointer:pointer}), definitions=new Map();
    const scope=key([...new Set((value.dexes||[]).map(row=>row.inputSha256))].sort());
    for(const field of ['classes','methods','targetDefinitions'])take(value[field],20000).forEach((row,index)=>{
      const node=dexDefinition(row,citation('/'+field+'/'+index));if(node)definitions.set(row.definitionId,node);
      if(node&&row.mapping?.status==='mapped'){
        const hash=sha(value.mapping?.input?.sha256)?value.mapping.input.sha256.toLowerCase():jobId;
        const mapped=add(row.methodId?'mapped-method-name':'mapped-class-name',[hash,row.definitionId,row.mapping],row.mapping);
        edge(node,mapped,'projects-original-name',citation('/'+field+'/'+index+'/mapping'),'caller-supplied-build-match-unverified');
      }
    });
    take(value.references,20000).forEach((row,index)=>{
      const pointer='/references/'+index, from=dexDefinition(row.sourceMethod,citation(pointer+'/sourceMethod')), target=row.target;
      if(!from||!target)return;
      const kind=target.methodId?'dex-method-symbol':target.fieldName?'dex-field-symbol':'dex-class-symbol';
      const symbol=add(kind,[scope,target.methodId||target.className,target.fieldName,target.fieldType],{...target,scope,dispatch:row.dispatch});
      const site=add('dex-reference-site',[row.sourceMethod.definitionId,row.dexOffset,row.opcode,target],{dexOffset:row.dexOffset,offsetUnit:row.offsetUnit,opcode:row.opcode,dispatch:row.dispatch});
      // long: 静态指令只指向符号；重复定义各自保留候选边，definitionId选择不改变实际运行时dispatch。
      edge(from,site,'contains-static-reference',citation(pointer),'raw-dex-instruction-offset');edge(site,symbol,'references-declared-symbol',citation(pointer+'/target'),'symbolic-reference-not-runtime-dispatch');
      for(const id of take(target.definitionCandidates,32))edge(symbol,definitions.get(id),'has-static-definition-candidate',citation(pointer+'/target/definitionCandidates'),'raw-dex-declaration-not-runtime-dispatch');
      for(const id of take(target.ownerClassDefinitionCandidates,32))edge(symbol,definitions.get(id),'has-declaring-class-candidate',citation(pointer+'/target/ownerClassDefinitionCandidates'),'raw-dex-owner-class-declaration');
    });
  }
  for(const source of sources){
    const value=source.value,citation=(jsonPointer)=>({jobId,file:source.file,jsonPointer});
    if(typeof value?.sessionId==='string'&&typeof value?.processEpoch==='string'){
      const runtime=[value.sessionId,value.processEpoch];
      const script=(scriptId)=>add('webview-script',[runtime,scriptId],{sessionId:value.sessionId,processEpoch:value.processEpoch,scriptId});
      if(value.kind==='js'&&value.metadata?.scriptId&&sha(value.sha256)){
        const artifact=add('artifact',value.sha256.toLowerCase(),{sha256:value.sha256.toLowerCase(),bytes:value.bytes});
        edge(script(value.metadata.scriptId),artifact,'captured-script-content',citation('/metadata'),'same-cdp-script-id-content-hash');
      }
      for(const [index,row] of take(value.requests,200).entries()){
        const request=add('webview-request',[runtime,row.requestId],{sessionId:value.sessionId,processEpoch:value.processEpoch,requestId:row.requestId,observations:[requestSnapshot({...row,captureClosed:value.captureClosed,closeReason:value.closeReason},citation('/requests/'+index),value.capturedAt)]});
        for(const [i,frame] of take(row.initiator?.frames,64).entries()){
          const site=add('webview-initiator-frame',[runtime,row.requestId,index,i],{...frame,coordinateBase:0,sessionId:value.sessionId,processEpoch:value.processEpoch});
          edge(request,site,'reported-initiator-frame',citation('/requests/'+index+'/initiator/frames/'+i),'cdp-runtime-initiator-stack');
          if(frame.scriptObserved)edge(site,script(frame.scriptId),'references-observed-script',citation('/requests/'+index+'/initiator/frames/'+i),'same-cdp-session-script-id');
        }
      }
    }
    if(value?.kind==='flutter-channel-candidates')for(const [i,row] of take(value.matches,10000).entries()){
      const scope=sha(value.input?.sha256)?value.input.sha256:jobId;
      const dart=add('flutter-dart-callsite-candidate',[scope,row.dart?.source,row.channel,row.method],{channel:row.channel,method:row.method,source:row.dart?.source,analysisJobId:value.analysisJobId});
      const android=add('flutter-android-handler-candidate',[scope,row.android?.source,row.android?.handlerClass,row.android?.handlerMethod],{...row.android,channel:row.channel,method:row.method,registration:row.registration});
      edge(run,dart,'reports-dart-callsite',citation('/matches/'+i+'/dart'),'aot-template-candidate');
      edge(dart,android,'matches-static-channel-protocol',citation('/matches/'+i),'static-protocol-candidate-not-runtime');
    }
    if(value?.kind==='source-map-position'&&sha(value.input?.sha256)&&value.generated&&value.original?.source){
      const generatedArtifact=add('artifact',value.input.sha256.toLowerCase(),{sha256:value.input.sha256.toLowerCase(),bytes:value.input.bytes});
      const mapHash=sha(value.map?.sha256)?value.map.sha256.toLowerCase():null;
      const map=mapHash?add('source-map',mapHash,{sha256:mapHash,path:typeof value.map.path==='string'?value.map.path.slice(0,4096):undefined,association:'caller-supplied-build-match-unverified'}):null;
      const generated=add('source-location',[generatedArtifact,'generated',value.generated.line,value.generated.column],{artifactHash:value.input.sha256.toLowerCase(),coordinate:'generated',line:value.generated.line,column:value.generated.column});
      const original=add('source-location',[generatedArtifact,'original',value.original.source,value.original.line,value.original.column],{artifactHash:value.input.sha256.toLowerCase(),coordinate:'source-map-original',source:value.original.source,line:value.original.line,column:value.original.column,name:value.original.name||undefined});
      edge(generatedArtifact,generated,'has-generated-position',citation('/generated'),'report-coordinate');
      edge(map,generated,'maps-generated-position',citation('/map'),'source-map-report');
      edge(generated,original,'maps-to-original-position',citation('/original'),'caller-supplied-source-map');
    }
    if(!Array.isArray(value?.containers)||!Array.isArray(value?.entries))continue;
    const rootEntry=value.entries.find(row=>Array.isArray(row.chain)&&row.chain.length===0&&sha(row.sha256));
    const rootHash=rootEntry?.sha256?.toLowerCase();
    const scope=rootHash||jobId,containers=new Map();
    take(value.containers,12000).forEach((row,index)=>{
      if(!Array.isArray(row.chain)||row.chain.length>4)return;
      const id=add('artifact-container',[scope,row.chain],{chain:row.chain,containerKind:row.kind,entries:row.entries,coverage:row.coverage});
      containers.set(JSON.stringify(row.chain),id);
      const parent=containers.get(JSON.stringify(row.chain.slice(0,-1)));
      if(parent)edge(parent,id,'contains-nested-container',citation(`/containers/${index}`),'reported-container-layout');
      if(row.chain.length===0&&rootHash){const root=add('artifact',rootHash,{sha256:rootHash,bytes:rootEntry.bytes});edge(root,id,'inspected-as-container',citation(`/containers/${index}`),'reported-container-layout');}
    });
    take(value.entries,12000).forEach((row,index)=>{
      if(!Array.isArray(row.chain)||row.chain.length>4)return;
      const member=add('container-member',[scope,row.chain],{chain:row.chain,name:row.chain.at(-1)||row.name,entryKind:row.kind,bytes:row.bytes,status:row.status,abi:row.abi});
      const parent=containers.get(JSON.stringify(row.chain.slice(0,-1)));
      if(parent)edge(parent,member,'contains-member',citation(`/entries/${index}`),'reported-container-layout');
      if(sha(row.sha256)){
        const child=add('artifact',row.sha256.toLowerCase(),{sha256:row.sha256.toLowerCase(),bytes:row.bytes});
        edge(member,child,'has-content',citation(`/entries/${index}/sha256`),'content-hash');
      }
      const nested=containers.get(JSON.stringify(row.chain));
      if(nested&&nested!==member)edge(member,nested,'contains-container-content',citation(`/entries/${index}`),'reported-container-layout');
    });
  }
  for(const source of sources){
    const value=source.value;
    if(value?.kind!=='android-view-onclick-declarations'||!Array.isArray(value.events))continue;
    take(value.events,10000).forEach((row,index)=>{
      const citation={jobId,file:source.file,jsonPointer:`/events/${index}`};
      const node=add('view-event-candidate',[jobId,row.layout,row.viewId,row.handler,row.candidateClass],{layout:row.layout,viewClass:row.viewClass,viewId:row.viewId,handler:row.handler,candidateClass:row.candidateClass,candidateSignature:row.candidateSignature,resolution:row.resolution});
      edge(run,node,'declares-view-handler',citation,'xml-declaration-candidate');
    });
  }
  return {schema:1,jobId,nodes:[...nodes.values()],edges:[...edges.values()],partial,limitation:'跨任务仅按内容哈希合并产物；运行关联按会话/脚本/trace及报告调用ID，不按路径、时间或PID猜测'};
}

export async function evidenceForJob(job, result) {
  const sources=[{file:'result.json',value:result}]; let bytes=0; const skipped=[];
  // long: 只读固定报告名，拒绝外部解析器生成的越界符号链接；目标文本不能指定新的宿主文件。
  for(const name of ['script.json','inventory.json','kotlin.json','kotlin-dex-index.json','dex.json','managed.json','packages.json','layout-events.json']){
    const file=await fs.realpath(path.join(job.dir,name)).catch(()=>null);if(!file)continue;if(!within(job.dir,file)){skipped.push(name+':outside-job');continue;}
    const stat=await fs.stat(file),maximum=name==='kotlin.json'?32*1024*1024:16*1024*1024;if(!stat.isFile()||stat.size>maximum||bytes+stat.size>64*1024*1024){skipped.push(name+':budget');continue;}
    bytes+=stat.size;try{sources.push({file:name,value:JSON.parse(await fs.readFile(file,'utf8')),artifactHash:result.input?.sha256||result.inputSha256});}catch{skipped.push(name+':invalid-json');}
  }
  const graph=indexEvidence(job.id,sources);graph.partial ||= skipped.length>0;graph.skipped=skipped;await fs.writeFile(path.join(job.dir,'evidence.json'),JSON.stringify(graph));return {artifact:'evidence.json',nodes:graph.nodes.length,edges:graph.edges.length,partial:graph.partial};
}

export async function evidence(context,args){
  if(args.action==='report')return businessReport(context,args);
  if(args.action==='query'){
    const job=await context.jobs.get(args.graphJobId),file=await context.paths.artifact(job.dir,'graph.json');
    if((await fs.stat(file)).size>32*1024*1024)throw new Error('证据图超过32MiB');
    const graph=JSON.parse(await fs.readFile(file,'utf8')),q=(args.query||'').toLowerCase(),offset=args.offset||0,limit=args.limit||50;
    const filtered=graph.nodes.filter(n=>(!args.kind||n.kind===args.kind)&&JSON.stringify(n).toLowerCase().includes(q));const nodes=filtered.slice(offset,offset+limit),ids=new Set(nodes.map(n=>n.id));
    return {nodes,edges:graph.edges.filter(e=>ids.has(e.from)||ids.has(e.to)).slice(0,200),nextOffset:filtered.length>offset+limit?offset+limit:null,partial:graph.partial};
  }
  if(!args.jobIds?.length)throw new Error('merge必须提供jobIds');
  return context.jobs.start('合并证据索引',async(signal,dir)=>{
    const nodes=new Map(),edges=new Map();let bytes=0,partial=false;
    for(const id of [...new Set(args.jobIds)]){
      if(signal.aborted)throw new Error('任务已取消');const job=await context.jobs.get(id),file=await context.paths.artifact(job.dir,'evidence.json');
      const size=(await fs.stat(file)).size;bytes+=size;if(size>16*1024*1024||bytes>64*1024*1024)throw new Error('证据合并超过读取预算');
      const graph=JSON.parse(await fs.readFile(file,'utf8'));partial ||= graph.partial;
      for(const node of graph.nodes){if(nodes.size>=20000&&!nodes.has(node.id)){partial=true;continue;}const merged=mergeEvidenceNode(nodes.get(node.id),node);partial ||= merged.partial;nodes.set(node.id,merged.node);}
      for(const e of graph.edges){if(edges.size>=40000){partial=true;break;}edges.set(key(e),e);}
    }
    const graph={schema:1,nodes:[...nodes.values()],edges:[...edges.values()].filter(e=>nodes.has(e.from)&&nodes.has(e.to)),partial};
    const serialized=JSON.stringify(graph,null,2);if(Buffer.byteLength(serialized)>32*1024*1024)throw new Error('合并证据报告超过32MiB');
    await fs.writeFile(path.join(dir,'graph.json'),serialized);return {graph:'graph.json',nodes:nodes.size,edges:graph.edges.length,partial};
  });
}
