import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createContext, webview, frida, device, dex, framework, evidence, apk as apkTool } from '../src/actions.js';
import { parseMapping } from '../src/core/mapping.js';
import { sameProcess } from '../src/core/process-identity.js';
import { run, checked, tool } from '../src/core/process.js';
import { completeJob } from './smoke-utils.mjs';
import { verifyMappingBody } from './r8-mapping-integrity.mjs';
import { startCatalogServer } from './catalog-server.mjs';
const [serial,buildArg,destination,r8Jar]=process.argv.slice(2);
if(serial!=='31936bb6'||!buildArg||!destination||!r8Jar)throw new Error('用法: catalog-device-smoke.mjs 31936bb6 BUILD NEW_DIRECTORY R8_JAR；仅POCO');
const root=path.resolve(destination),build=path.resolve(buildArg),packageName='dev.androidreserve.catalog',apk=path.join(build,'app/build/outputs/apk/release/app-release.apk'),mappingPath=path.join(build,'app/build/outputs/mapping/release/mapping.txt');
if(await fs.stat(root).catch(()=>null))throw new Error('保留已有验证目录');await fs.mkdir(root,{recursive:true});
const context=await createContext({workspace:path.join(root,'work'),allowedRoots:[root,build]}),records=[];
const complete=(handler,args)=>completeJob(context,handler(context,args),records);
const adb=async args=>checked(await run(await tool('adb'),['-s',serial,...args],{timeoutMs:30000,maxBytes:2*1024*1024}),'Catalog POCO');
const normal=value=>value.structuredContent?.normalized_result||value.structuredContent;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
let server,reverse=false,started=false,sessionId,webSession,pid,report={passed:false};
try{
 assert.equal((await adb(['shell','getprop','ro.product.model'])).stdout.trim(),'POCO F2 Pro');
 const manifest=JSON.parse(await fs.readFile(path.join(build,'manifest.json')));
 for(const row of [...manifest.sources,...manifest.artifacts])assert.equal(sha(await fs.readFile(path.join(build,row.path))),row.sha256);
 const mappingBytes=await fs.readFile(mappingPath),mapping=parseMapping(mappingBytes.toString('utf8'));verifyMappingBody(mappingBytes);
 const marker=checked(await run(await tool('java'),['-cp',path.resolve(r8Jar),'com.android.tools.r8.ExtractMarker',apk]),'Catalog R8 marker');
 const markers=[...marker.stdout.matchAll(/~~R8(\{[^\n]*\})/g)].map(match=>JSON.parse(match[1]));assert.ok(mapping.metadata.mapId&&markers.length&&markers.every(row=>row['pg-map-id']===mapping.metadata.mapId));
 await complete(apkTool,{action:'signature',path:apk});
 const methodsJob=await complete(dex,{action:'class',path:apk,mappingPath,className:mapping.aliases.get('dev.androidreserve.catalog.StockStore')}),methods=JSON.parse(await fs.readFile(path.join(methodsJob.job.dir,methodsJob.value.report))).methods;
 const hooks=['selectProduct','updateInventory'].map(id=>{const row=methods.find(m=>m.mapping?.originalMethodName===id);assert.ok(row);return{id,...row.runtimeSelector,captureReceiver:true};});
 const methodIds=['selectProduct','updateInventory'].map(name=>methods.find(m=>m.mapping?.originalMethodName===name).methodId);
 const observationPlan=await complete(dex,{action:'observe-plan',sourceJobId:methodsJob.job.id,methodIds});assert.equal(observationPlan.value.partial,false);
 assert.ok(hooks.every(h=>h.className!=='dev.androidreserve.catalog.StockStore'));
 await fs.writeFile(path.join(root,'trace-config.json'),JSON.stringify({javaHooks:hooks},null,2));
 server=await startCatalogServer(path.join(build,'app/src/main/assets'));
 const mappings=(await adb(['reverse','--list'])).stdout;assert.ok(!mappings.split('\n').some(line=>line.split(/\s+/).includes('tcp:18765')),'不覆盖已有reverse');
 await adb(['reverse','--no-rebind','tcp:18765','tcp:18765']);reverse=true;
 await adb(['install','-r','--no-incremental',apk]);await adb(['shell','am','force-stop',packageName]);started=true;await adb(['shell','am','start','-W','-n',packageName+'/.MainActivity']);
 pid=Number((await adb(['shell','pidof',packageName])).stdout.trim());assert.ok(pid>0);
 const opened=await complete(webview,{action:'open',serial,packageName,pid,rootRead:true});webSession=opened.value.sessionId;
 const scripts=await complete(webview,{action:'scripts',sessionId:webSession}),main=scripts.value.scripts.find(row=>row.url==='http://127.0.0.1:18765/app.js');assert.ok(main);
 const source=await complete(webview,{action:'source',sessionId:webSession,scriptId:main.scriptId});assert.equal(source.value.sha256,sha(await fs.readFile(path.join(build,'app/src/main/assets/app.js'))));
 const attached=await complete(frida,{action:'attach',deviceId:serial,pid,rootRead:true});sessionId=normal(attached.value).session_id;assert.ok(sameProcess(attached.value.processIdentity,opened.value.processIdentity));
 const traced=await complete(frida,{action:'trace-java-group',sessionId,javaHooks:hooks,maxEvents:24}),scriptId=normal(traced.value).script_id;
 let status;
 for(let i=0;i<30;i++){status=await complete(frida,{action:'status',sessionId});if(normal(status.value).messages.some(m=>m.script_id===scriptId&&m.payload?.event==='java-group-ready'))break;await new Promise(r=>setTimeout(r,200));}
 assert.ok(normal(status.value).messages.some(m=>m.script_id===scriptId&&m.payload?.event==='java-group-ready'));
 const entry=context.webviews.entries.get(webSession),snapshots=[];
 async function tap(selector){
  const front=(await adb(['shell','dumpsys','activity','activities'])).stdout;assert.ok(front.split('\n').some(line=>/(?:topResumedActivity=|mResumedActivity:|ResumedActivity:)/.test(line)&&line.includes(packageName+'/')));
  const remote='/data/local/tmp/reserve-catalog-'+randomUUID()+'.xml';let xml;
  try{await adb(['shell','uiautomator','dump',remote]);xml=(await adb(['shell','cat',remote])).stdout;}finally{await adb(['shell','rm',remote]);}
  assert.ok(xml.startsWith('<?xml'));
  const nodes=[...xml.matchAll(/<node\b[^>]*>/g)].map(m=>Object.fromEntries([...m[0].matchAll(/([\w-]+)="([^"]*)"/g)].map(a=>[a[1],a[2]])));
  const boxes=[...new Set(nodes.filter(n=>n.class==='android.webkit.WebView').map(n=>n.bounds))];assert.equal(boxes.length,1);const bounds=boxes[0].match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
  const doc=await entry.cdp.call('DOM.getDocument',{depth:0}),button=await entry.cdp.call('DOM.querySelector',{nodeId:doc.root.nodeId,selector});assert.ok(button.nodeId);
  const {model}=await entry.cdp.call('DOM.getBoxModel',{nodeId:button.nodeId}),{cssLayoutViewport:viewport}=await entry.cdp.call('Page.getLayoutMetrics'),q=model.border,scale=(+bounds[3]- +bounds[1])/viewport.clientWidth;
  const x=Math.round(+bounds[1]+((q[0]+q[2]+q[4]+q[6])/4-viewport.pageX)*scale),y=Math.round(+bounds[2]+80+((q[1]+q[3]+q[5]+q[7])/4-viewport.pageY)*scale);
  assert.ok(x>+bounds[1]&&x<+bounds[3]&&y>+bounds[2]&&y<+bounds[4]);await adb(['shell','input','tap',String(x),String(y)]);
 }
 async function snapshot(name,expected){
  let dom,html;
  for(let i=0;i<40;i++){dom=await complete(webview,{action:'dom',sessionId:webSession});html=await fs.readFile(path.join(dom.job.dir,dom.value.artifact),'utf8');if(html.includes(expected))break;await new Promise(r=>setTimeout(r,150));}
  assert.ok(html.includes(expected),name+': '+html);
  const shot=await adb(['shell','screencap -p | base64']);await fs.writeFile(path.join(root,name+'.png'),Buffer.from(shot.stdout.replace(/\s/g,''),'base64'));
  snapshots.push({name,jobId:dom.job.id,sha256:dom.value.sha256,processIdentity:dom.value.processIdentity});
 }
 await snapshot('home','浏览商品');await tap('#load');await snapshot('list','查看详情');await tap('#product-41');await snapshot('detail','库存待查询');await tap('#inventory');await snapshot('error','库存服务暂时不可用');
 const failedInventory=server.requests.find(row=>row.path==='/api/inventory/41'&&row.status===503);assert.ok(failedInventory);
 const errorStatus=await complete(frida,{action:'status',sessionId});
 assert.equal(normal(errorStatus.value).messages.filter(m=>m.script_id===scriptId&&m.payload?.event==='java-enter'&&m.payload.hookId==='updateInventory').length,0,'503不能调用库存缓存更新');
 const successIds=[];
 for(const name of ['updated','refreshed']){
  const beforeCount=server.requests.length;await tap('#inventory');
  let response;
  for(let i=0;i<40;i++){response=server.requests.slice(beforeCount).find(row=>row.path==='/api/inventory/41'&&row.status===200);if(response)break;await new Promise(r=>setTimeout(r,100));}
  assert.ok(response);successIds.push(response.requestId);
  // long: 两次成功的库存值相同；等待真实响应ID进入DOM，防止旧页面文本让第二次请求假通过。
  await snapshot(name,'data-request-id="'+response.requestId+'"');
 }
 assert.equal(new Set(successIds).size,2);
 const network=await complete(webview,{action:'network',sessionId:webSession});status=await complete(frida,{action:'status',sessionId});
 assert.ok(sameProcess(network.value.processIdentity,status.value.processIdentity));
 const logs=await complete(device,{action:'logcat',serial,pid,packageName,rootRead:true,limit:50});assert.ok(sameProcess(logs.value.processIdentity,status.value.processIdentity));assert.equal(logs.value.logOwnership,'unverified-buffer');
 const rows=network.value.requests.filter(row=>new URL(row.url).pathname.startsWith('/api/'));assert.equal(rows.length,5);assert.deepEqual(rows.map(row=>row.response.status),[200,200,503,200,200]);
 const bodies=[];
 for(const row of rows){
  assert.ok(row.finished&&!row.failure);assert.ok(row.initiator.frames.some(frame=>frame.scriptId===main.scriptId&&frame.scriptObserved));
  const body=await complete(webview,{action:'body',sessionId:webSession,requestId:row.requestId});
  const requestId=Object.entries(row.response.headers).find(([key])=>key.toLowerCase()==='x-request-id')?.[1],serverRecord=server.requests.find(record=>record.requestId===requestId);assert.ok(serverRecord);assert.equal(serverRecord.status,row.response.status);assert.equal(body.value.sha256,serverRecord.bodySha256);
  const value=JSON.parse(await fs.readFile(path.join(body.job.dir,body.value.artifact),'utf8'));
  bodies.push({requestId:row.requestId,serverRequestId:requestId,jobId:body.job.id,sha256:body.value.sha256,status:row.response.status,value});
 }
 const events=normal(status.value).messages.filter(m=>m.script_id===scriptId).map(m=>m.payload),enters=events.filter(e=>e.event==='java-enter');
 assert.deepEqual(enters.map(e=>[e.hookId,e.arguments.map(a=>a.value)]),[['selectProduct',[41]],...successIds.map(id=>['updateInventory',[41,7,id]])]);
 for(const enter of enters)assert.ok(events.some(e=>e.event==='java-exit'&&e.invocationId===enter.invocationId&&e.outcome==='return'));
 assert.ok(enters.every(enter=>enter.receiverIdentity.objectId===enters[0].receiverIdentity.objectId));
 const requestLinks=[];
 for(const [index,requestId] of successIds.entries()){
  const matches=bodies.filter(body=>body.serverRequestId===requestId);assert.equal(matches.length,1);const body=matches[0];assert.deepEqual(body.value,{sku:41,stock:7});
  const enter=enters[index+1];assert.notEqual(enter.arguments[2].truncated,true);
  const exits=events.filter(event=>event.event==='java-exit'&&event.invocationId===enter.invocationId);assert.equal(exits.length,1);const exit=exits[0];assert.notEqual(exit.returnValue?.truncated,true);
  const receipt=JSON.parse(exit.returnValue.value);assert.deepEqual(receipt,{sku:41,stock:7,requestId});
  const dom=snapshots.find(s=>s.name===(index?'refreshed':'updated')),domJob=await context.jobs.get(dom.jobId),domResult=JSON.parse(await fs.readFile(path.join(domJob.dir,'result.json'))),html=await fs.readFile(path.join(domJob.dir,domResult.artifact),'utf8');
  assert.ok(html.includes('可售库存：7 件')&&html.includes('data-sku="41"')&&html.includes('data-request-id="'+requestId+'"'));assert.ok(!html.includes(failedInventory.requestId));
  requestLinks.push({serverRequestId:requestId,cdpRequestId:body.requestId,bodyJobId:body.jobId,bodySha256:body.sha256,invocationId:enter.invocationId,receiverObjectId:enter.receiverIdentity.objectId,receipt,domJobId:dom.jobId,domSha256:dom.sha256});
 }
 const inventoryIds=new Set(rows.filter(row=>row.url.includes('/api/inventory/')).map(row=>row.requestId));
 const catalogArgs={action:'correlate',profile:'webview',contract:'catalog-request-v1',scriptId,methodId:methodIds[1],sourceJobs:{open:opened.job.id,source:source.job.id,network:network.job.id,frida:status.job.id,dex:methodsJob.job.id,body:bodies.filter(b=>inventoryIds.has(b.requestId)).map(b=>b.jobId),dom:requestLinks.map(link=>link.domJobId)}};
 // long: 在同一活会话故意省略一份正文，验证补采指向真实requestId，再消费补读任务而非伪造正文。
 const missingArgs=structuredClone(catalogArgs);missingArgs.sourceJobs.body.splice(1,1);
 const missingStart=await framework(context,missingArgs);let missing;
 for(let i=0;i<120;i++){missing=await context.jobs.get(missingStart.id);if(!['running','queued'].includes(missing.state))break;await new Promise(r=>setTimeout(r,50));}
 assert.equal(missing.state,'partial',missing.error);const missingResult=JSON.parse(await fs.readFile(path.join(missing.dir,'result.json')));assert.equal(missingResult.nextSteps.length,1);
 const recovered=await complete(webview,missingResult.nextSteps[0].arguments);catalogArgs.sourceJobs.body[1]=recovered.job.id;
 const linked=await complete(framework,catalogArgs);assert.equal(linked.value.status,'passed');assert.equal(linked.value.operations.length,2);
 const reportJob=await complete(evidence,{action:'report',sourceJobId:linked.job.id}),replay=await complete(framework,{action:'correlate',profile:'webview',path:reportJob.value.replayPath});assert.equal(replay.value.replay.matchedExpected,true);
 await tap('#back');await snapshot('back-to-list','查看详情');
 report={passed:true,serial,pid,processIdentity:opened.value.processIdentity,manifest,mappingId:mapping.metadata.mapId,markers,sourceJobId:source.job.id,networkJobId:network.job.id,logcatJobId:logs.job.id,fridaJobId:status.job.id,errorFridaJobId:errorStatus.job.id,scriptId,selectors:hooks,bodies,snapshots,requestLinks,formalCorrelation:{args:catalogArgs,jobId:linked.job.id,result:linked.value,missingJobId:missing.id,recovery:missingResult.nextSteps[0],reportJobId:reportJob.job.id,replayJobId:replay.job.id,replayMatched:true},observationPlanJobId:observationPlan.job.id,
  proven:['同一设备启动和进程代次内的WebView与Frida采集','CDP requestId到initiator scriptId及已取源码SHA','HTTP响应X-Request-ID与服务端日志、响应正文SHA一致','R8 marker/mapping与DEX runtimeSelector；Java精确调用和正常返回','同一StockStore receiver对象上的选择/库存写入方法收到参数并正常返回（不认证磁盘持久化）','真实点击后的列表、详情、503错误、重试成功、库存更新及返回列表快照'],
  requestIdentityProof:'两次相同库存值的不同真实HTTP响应ID，分别贯穿CDP响应/服务端正文SHA、精确Java入参及同调用正常返回回执、对应DOM快照；503没有缓存更新',
  candidates:['JS Promise调度与JS到Java的连续执行栈未独立观测；显式HTTP身份传播不等于任意调度器的完整因果','响应到DOM写入的具体执行帧未采集；DOM属性证明快照中的身份一致'],limitations:['自有Release验证App显式开放WebView调试、HTTP明文与限定keep规则','单POCO、单进程、单DEX业务样本；不是任意第三方生产App验收','正式catalog-request-v1仍固定自有源码与协议；不泛化任意业务App','源码可重新构建，但debug签名/工具环境变化不承诺APK字节复现'],records};
}catch(error){report.error=String(error.stack||error);throw error;}
finally{
 const cleanupErrors=[];
 const attempt=async(name,operation)=>{try{return await operation();}catch(error){cleanupErrors.push({name,error:String(error)});}};
 report.cleanup=await attempt('MCP cleanup',()=>context.close());
 if(server){report.serverRequests=server.requests;await attempt('HTTP close',()=>server.close());}
 if(reverse)await attempt('reverse removal',async()=>{const list=(await adb(['reverse','--list'])).stdout;if(list.split('\n').some(line=>line.trim().endsWith('tcp:18765 tcp:18765')))await adb(['reverse','--remove','tcp:18765']);else throw new Error('reverse映射归属未确认');});
 if(started)await attempt('fixture stop',()=>adb(['shell','am','force-stop',packageName]));
 report.cleanupErrors=cleanupErrors;report.passed&&=!!report.cleanup?.closed&&!cleanupErrors.length;
 await fs.writeFile(path.join(root,'validation.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({passed:report.passed,error:report.error,root}));if(!report.passed)process.exitCode=1;
}
