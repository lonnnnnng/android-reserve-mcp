// long: 两次真实点击用不同operationId贯穿JS、Java异步回执和DOM，原件交由正式MCP matcher复核。
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createContext, webview, frida, framework } from '../src/actions.js';
import { fixtureApp, packageName } from './fixture-app.mjs';
import { run, checked, tool } from '../src/core/process.js';
import { completeJob } from './smoke-utils.mjs';
const [serial,destination,signingKey,variant]=process.argv.slice(2);
if(!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(serial||'')||!destination||!signingKey)throw new Error('用法: webview-causal-smoke.mjs SERIAL NEW_DIRECTORY OWNED_FIXTURE_KEYSTORE');
if(variant && variant!=='inventory')throw new Error('未知fixture变体');
const inventory=variant==='inventory',contract=inventory?'webview-owned-inventory-v1':'webview-owned-v1';
const root=path.resolve(destination);if(await fs.stat(root).catch(()=>null))throw new Error('保留已有目录');await fs.mkdir(root,{recursive:true});
await fs.copyFile(signingKey,path.join(root,'fixture.jks'));
const context=await createContext({allowedRoots:[root],workspace:path.join(root,'work')}),records=[];
const complete=(handler,args)=>completeJob(context,handler(context,args),records);
const adb=async args=>checked(await run(await tool('adb'),['-s',serial,...args],{timeoutMs:30000,maxBytes:1024*1024}),'自有WebView因果样本');
const normal=value=>{const record=value.structuredContent||JSON.parse(value.content[0].text);return record.normalized_result||record;};
let report={passed:false},sessionId,webSession,scriptId,pid;
try {
  const sourceText=await fs.readFile(new URL('../examples/fixtures/webview/'+(inventory?'inventory':'causal')+'.js',import.meta.url),'utf8'),html=await fs.readFile(new URL('../examples/fixtures/webview/'+(inventory?'inventory':'causal')+'.html',import.meta.url),'utf8');
  const apk=await fixtureApp(root,{webviewCausal:inventory?'inventory':true,webviewAssets:{mainJs:sourceText,html,api:'{"owned":true}',binary:Buffer.from([1])}});
  await adb(['install','-r','--no-incremental',apk]);await adb(['shell','am','force-stop',packageName]);await adb(['shell','am','start','-W','-n',packageName+'/.MainActivity']);
  pid=Number((await adb(['shell','pidof',packageName])).stdout.trim());assert.ok(pid>0);
  const opened=await complete(webview,{action:'open',serial,packageName,pid,rootRead:true});webSession=opened.value.sessionId;
  let main;
  for(let i=0;i<20;i++){const scripts=await complete(webview,{action:'scripts',sessionId:webSession});main=scripts.value.scripts.find(row=>row.url==='https://owned-fixture.invalid/main.js');if(main)break;await new Promise(resolve=>setTimeout(resolve,200));}
  assert.ok(main);const source=await complete(webview,{action:'source',sessionId:webSession,scriptId:main.scriptId});assert.equal(await fs.readFile(path.join(source.job.dir,source.value.artifact),'utf8'),sourceText);
  sessionId=normal((await complete(frida,{action:'attach',rootRead: process.env.ANDROID_RESERVE_ROOT_READ === '1', deviceId:serial,pid})).value).session_id;
  scriptId=normal((await complete(frida,{action:'trace-java-group',sessionId,maxEvents:24,javaHooks:['submit','complete'].map(id=>({id,className:packageName+'.MainActivity$OwnedBridge',methodName:inventory?(id==='submit'?'submitReservation':'settleReservation'):id,argumentTypes:Array(inventory?(id==='submit'?3:4):2).fill('int'),returnType:'void',captureReceiver:true}))})).value).script_id;
  let state;
  for(let i=0;i<20;i++){state=await complete(frida,{action:'status',sessionId});if(normal(state.value).messages.some(row=>row.script_id===scriptId&&row.payload?.event==='java-group-ready'))break;await new Promise(resolve=>setTimeout(resolve,200));}
  assert.ok(normal(state.value).messages.some(row=>row.script_id===scriptId&&row.payload?.event==='java-group-ready'));
  const domSnapshots=[],domJobs=[];let network;
  for(let round=0;round<(inventory?1:2);round++) {
    const entry=await context.webviews.use(webSession);
    assert.equal(Number((await adb(['shell','pidof',packageName])).stdout.trim()),pid);
    assert.ok((await adb(['shell','dumpsys','activity','activities'])).stdout.split('\n').some(line=>/ResumedActivity/.test(line)&&line.includes(packageName+'/')));
    const ui='/data/local/tmp/reserve-webview-causal-'+pid+'.xml';await adb(['shell','uiautomator','dump',ui]);const xml=(await adb(['shell','cat',ui])).stdout;await fs.writeFile(path.join(root,'ui-'+round+'.xml'),xml);
    const nodes=[...xml.matchAll(/<node\b[^>]*>/g)].map(m=>Object.fromEntries([...m[0].matchAll(/([\w-]+)="([^"]*)"/g)].map(a=>[a[1],a[2]])));
    const views=[...new Set(nodes.filter(n=>n.class==='android.webkit.WebView').map(n=>n.bounds))];assert.equal(views.length,1);
    const bounds=views[0].match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/),document=await entry.cdp.call('DOM.getDocument',{depth:0}),button=await entry.cdp.call('DOM.querySelector',{nodeId:document.root.nodeId,selector:'#run'});
    const {model}=await entry.cdp.call('DOM.getBoxModel',{nodeId:button.nodeId}),layout=await entry.cdp.call('Page.getLayoutMetrics'),viewport=layout.cssLayoutViewport,quad=model.border,scale=(+bounds[3]- +bounds[1])/viewport.clientWidth;
    const x=Math.round(+bounds[1]+((quad[0]+quad[2]+quad[4]+quad[6])/4-viewport.pageX)*scale),y=Math.round(+bounds[2]+((quad[1]+quad[3]+quad[5]+quad[7])/4-viewport.pageY)*scale);
    assert.ok(x>+bounds[1]&&x<+bounds[3]&&y>+bounds[2]&&y<+bounds[4]);await adb(['shell','input','tap',String(x),String(y)]);
    let done=false;
    for(let i=0;i<40;i++){network=await complete(webview,{action:'network',sessionId:webSession});if(network.value.requests.filter(row=>row.url.includes('phase=ack')&&row.finished).length===(inventory?2:round+1)){done=true;break;}await new Promise(resolve=>setTimeout(resolve,150));}
    assert.ok(done,'缺少JS实际回执');const dom=await complete(webview,{action:'dom',sessionId:webSession});domJobs.push(dom.job.id);domSnapshots.push({capture:dom.value,html:await fs.readFile(path.join(dom.job.dir,dom.value.artifact),'utf8')});
  }
  state=await complete(frida,{action:'status',sessionId});
  const capture={contract,web:{opened:opened.value,source:source.value,sourceText,network:network.value,domSnapshots},frida:{sessionId,scriptId,status:state.value}};
  const input=path.join(root,'capture.json');await fs.writeFile(input,JSON.stringify(capture,null,2));
  const correlated=await complete(framework,{action:'correlate',profile:'webview',contract,scriptId,sourceJobs:{open:opened.job.id,source:source.job.id,network:network.job.id,frida:state.job.id,dom:domJobs}});assert.equal(correlated.value.status,'passed',JSON.stringify(correlated.value.reasons));
  await complete(frida,{action:'unload',sessionId,scriptId});await complete(frida,{action:'close',sessionId});sessionId=null;
  await complete(webview,{action:'close',sessionId:webSession});webSession=null;
  report={passed:true,pid,serial,correlation:correlated.value,capture:'capture.json',records};
}catch(error){report.error=String(error.stack||error);throw error;}
finally {
  report.cleanup=await context.close();report.passed&&=report.cleanup.closed;
  try{if(pid){report.alive=Number((await adb(['shell','pidof',packageName])).stdout.trim())===pid;report.passed&&=report.alive;}await adb(['shell','am','force-stop',packageName]);}catch(error){report.passed=false;report.stopError=String(error);}
  await fs.writeFile(path.join(root,'validation.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({passed:report.passed,error:report.error,operations:report.correlation?.operations.length}));if(!report.passed)process.exitCode=1;
}
