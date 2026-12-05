// long: 只驱动显式测试App按钮；固定观测窗口保留全部失败，不通过重试或迟到响应改写本轮结果。
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createContext, webview } from '../src/actions.js';
import { classifyPublicCapture, terminalObservedWithin } from '../src/core/webview-network.js';
import { withDeadline } from '../src/core/deadline.js';
import { run, tool, checked } from '../src/core/process.js';
const [serial,packageName,expectedUrl,workspaceArg]=process.argv.slice(2);
if(!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(serial||'')||!/^[A-Za-z][A-Za-z0-9_.]+$/.test(packageName||'')||!expectedUrl?.startsWith('https://')||!workspaceArg)throw new Error('用法: webview-public-smoke.mjs SERIAL TEST_PACKAGE EXPECTED_HTTPS_URL NEW_WORKSPACE');
const workspace=path.resolve(workspaceArg),results=[],errors=[];
if(await fs.stat(workspace).catch(()=>null))throw new Error('保留已有验收目录: '+workspace);
await fs.mkdir(workspace,{recursive:true});
let c,sessionId,opened,classification={outcome:'setup-failed',passed:false},cleanup,body,priorRequestIds=[],trigger,window;
let stage='initialization';
const recordError=(where,error)=>errors.push({stage:where,error:String(error?.stack||error).slice(0,3000)});
const adb=async args=>{const r=checked(await run(await tool('adb'),['-s',serial,...args],{timeoutMs:15000,maxBytes:1024*1024}),'公网测试App');if(r.truncated)throw new Error('ADB证据截断');return r;};
async function complete(args){
 const start=await webview(c,args),deadline=performance.now()+20000;
 while(performance.now()<deadline){
  const job=await c.jobs.get(start.id);
  if(!['queued','running'].includes(job.state)){
   results.push({action:args.action,...c.jobs.summary(job)});assert.ok(['succeeded','partial'].includes(job.state),job.error);
   return{job,result:JSON.parse(await fs.readFile(path.join(job.dir,'result.json')))};
  }
  await new Promise(r=>setTimeout(r,40));
 }
 const summary=c.jobs.summary(await c.jobs.get(start.id));results.push({action:args.action,...summary,waitTimedOut:true});
 await withDeadline(()=>c.jobs.cancel(start.id),{timeoutMs:2000,label:'取消验收任务'}).catch(e=>recordError('cancel:'+start.id,e));
 throw new Error('WebView任务超时: '+start.id);
}
try {
 c=await createContext({allowedRoots:[workspace],workspace,disabled:true});
 stage='discovery';const discovery=await complete({action:'discover',serial,packageName});assert.equal(discovery.result.targets.length,1,'测试App须唯一调试进程');
 opened=await complete({action:'open',serial,packageName,pid:discovery.result.targets[0].pid});sessionId=opened.result.sessionId;
 const entry=await c.webviews.use(sessionId);
 await entry.cdp.call('Network.setCacheDisabled',{cacheDisabled:true});await entry.cdp.call('Network.setBypassServiceWorker',{bypass:true});
 stage='page-ready';const before=await complete({action:'dom',sessionId});assert.match(await fs.readFile(path.join(before.job.dir,before.result.artifact),'utf8'),/<pre id="status">PUBLIC_READY<\/pre>/);
 assert.ok((await adb(['shell','dumpsys','activity','activities'])).stdout.split('\n').some(line=>/ResumedActivity/.test(line)&&line.includes(packageName+'/')),'测试App不在前台');
 const xml=(await adb(['exec-out','uiautomator','dump','/proc/self/fd/1'])).stdout;await fs.writeFile(path.join(workspace,'ui-before.xml'),xml);
 const nodes=[...xml.matchAll(/<node\b[^>]*>/g)].map(m=>Object.fromEntries([...m[0].matchAll(/([\w-]+)="([^"]*)"/g)].map(a=>[a[1],a[2]])));
 const views=[...new Map(nodes.filter(n=>n.class==='android.webkit.WebView').map(n=>[n.bounds,n])).values()];assert.equal(views.length,1,'WebView容器须唯一');
 const bounds=views[0].bounds.match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/);assert.ok(bounds);
 const document=await entry.cdp.call('DOM.getDocument',{depth:0});
 const button=await entry.cdp.call('DOM.querySelector',{nodeId:document.root.nodeId,selector:'#run'});assert.ok(button.nodeId);
 const {model}=await entry.cdp.call('DOM.getBoxModel',{nodeId:button.nodeId});
 const layout=await entry.cdp.call('Page.getLayoutMetrics');const viewport=layout.cssLayoutViewport;assert.ok(viewport?.clientWidth>0);
 const quad=model.border,cssX=(quad[0]+quad[2]+quad[4]+quad[6])/4,cssY=(quad[1]+quad[3]+quad[5]+quad[7])/4;
 const scale=(+bounds[3]- +bounds[1])/viewport.clientWidth;
 trigger={x:Math.round(+bounds[1]+(cssX-viewport.pageX)*scale),y:Math.round(+bounds[2]+(cssY-viewport.pageY)*scale),bounds:views[0].bounds,quad,viewport};
 assert.ok(trigger.x>+bounds[1]&&trigger.x<+bounds[3]&&trigger.y>+bounds[2]&&trigger.y<+bounds[4],'按钮不在可见WebView内');
 priorRequestIds=[...entry.cdp.requests.keys()];
 const triggerClock=performance.now(),deadline=triggerClock+30000;window={triggeredAt:new Date().toISOString(),limitMs:30000};
 stage='trigger';await adb(['shell','input','tap',String(trigger.x),String(trigger.y)]);
 stage='capture';
 const snapshot=()=>({requests:structuredClone([...entry.cdp.requests.values()].map(row=>entry.cdp.snapshotRequest(row))),captureClosed:entry.cdp.closed,partial:entry.cdp.partial});
 let captured;
 while(true){
  captured=snapshot();classification=classifyPublicCapture({...captured,priorRequestIds,expectedUrl});
  if(performance.now()>=deadline||!['request-not-observed','awaiting-response','response-incomplete'].includes(classification.outcome))break;
  await new Promise(r=>setTimeout(r,Math.min(250,Math.max(1,deadline-performance.now()))));
 }
 window.observedMs=Math.round(performance.now()-triggerClock);
 // long: 事件循环唤醒可能晚于deadline，必须用事件到达单调时刻拒绝窗口外终态，而不是接受随后保存的200。
 const candidate=entry.cdp.requests.get(classification.requestId),arrival=candidate&&entry.cdp.requestObservations.get(candidate);
 const terminalInWindow=terminalObservedWithin(candidate,arrival,deadline);
 window.terminalInWindow=terminalInWindow;
 if(candidate&&(candidate.finished||candidate.failure)&&!terminalInWindow)classification={...classification,outcome:'terminal-after-deadline',passed:false};
 await fs.writeFile(path.join(workspace,'window-network.json'),JSON.stringify(captured,null,2));
 const network=await complete({action:'network',sessionId});await fs.writeFile(path.join(workspace,'network.json'),JSON.stringify(network.result,null,2));
 let bodyData;
 if(classification.outcome==='body-not-validated'){
  stage='body';body=await complete({action:'body',sessionId,requestId:classification.requestId});bodyData=JSON.parse(await fs.readFile(path.join(body.job.dir,body.result.artifact)));
  assert.equal(body.result.sessionId,opened.result.sessionId);assert.equal(body.result.processEpoch,opened.result.processEpoch);
  const frozen=classification.candidates[0];
  for(const field of ['requestId','url','timestamp','responseTimestamp','terminalTimestamp','captureRevision'])assert.equal(body.result.metadata[field],frozen[field],'正文与窗口请求不一致: '+field);
  assert.deepEqual(body.result.metadata.response,frozen.response);
  assert.equal(body.result.partial,false,'正文采集不完整');
  const frame=classification.candidates[0].initiator?.frames?.find(frame=>frame.functionName==='runOwnedPublicRequest'&&frame.url==='https://owned-fixture.invalid/main.js');
  assert.ok(frame&&entry.cdp.scripts.has(frame.scriptId),'缺少本会话样本发起函数');
  assert.ok(['newYork','sanFrancisco','london'].every(city=>typeof bodyData[city]?.currentTemp==='number'));
 }
 stage='page-result';const dom=await complete({action:'dom',sessionId}),finalDom=await fs.readFile(path.join(dom.job.dir,dom.result.artifact),'utf8');
 await fs.writeFile(path.join(workspace,'dom-after.html'),finalDom);
 if(bodyData){
  const status=finalDom.match(/<pre id="status">PUBLIC_DONE:200:([\s\S]*?)<\/pre>/);assert.ok(status,'页面未完成本轮请求');
  const text=status[1].replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&amp;/g,'&');
  assert.deepEqual(JSON.parse(text),bodyData,'页面与CDP正文不一致');
  classification=classifyPublicCapture({...captured,priorRequestIds,expectedUrl,bodyValid:true});
 }
} catch(e){recordError(stage,e);}
finally {
 if(c){
  if(sessionId)await complete({action:'close',sessionId}).catch(e=>recordError('session-close',e));
  cleanup=await withDeadline(()=>c.close(),{timeoutMs:15000,label:'验收退出'}).catch(e=>{recordError('context-close',e);return{closed:false};});
 }
 const report={passed:classification.passed&&cleanup?.closed===true&&!errors.length,serial,packageName,expectedUrl,opened:opened?.result,window,priorRequestIds,trigger,classification,body:body?.result,errors,cleanup,results};
 await fs.writeFile(path.join(workspace,'validation.json.tmp'),JSON.stringify(report,null,2));await fs.rename(path.join(workspace,'validation.json.tmp'),path.join(workspace,'validation.json'));
 console.log(JSON.stringify({passed:report.passed,outcome:classification.outcome,errors:errors.length,pid:opened?.result.pid,elapsedMs:window?.observedMs}));
 if(!report.passed)process.exitCode=1;
}
