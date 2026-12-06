import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {createContext,frida,dex,framework,evidence,apk as apkTool} from '../src/actions.js';
import {okhttpHooks} from '../src/core/okhttp-correlation.js';
import {run,tool,checked} from '../src/core/process.js';
import {completeJob} from './smoke-utils.mjs';

const [serial,buildArg,destination]=process.argv.slice(2);
if(serial!=='31936bb6'||!buildArg||!destination)throw new Error('用法: okhttp-device-smoke.mjs 31936bb6 BUILD NEW_DIRECTORY；仅项目已选POCO');
const root=path.resolve(destination),build=path.resolve(buildArg),packageName='dev.androidreserve.network',apk=path.join(build,'app/build/outputs/apk/release/app-release.apk');
if(await fs.stat(root).catch(()=>null))throw new Error('保留已有验收目录');await fs.mkdir(root,{recursive:true});
const c=await createContext({workspace:path.join(root,'work'),allowedRoots:[root,build]}),records=[],serverRequests=[];
const complete=(fn,args)=>completeJob(c,fn(c,args),records),normal=value=>value.structuredContent?.normalized_result||value.structuredContent;
const adb=async args=>checked(await run(await tool('adb'),['-s',serial,...args],{timeoutMs:30000,maxBytes:2*1024*1024}),'OkHttp POCO');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
let server,reverse=false,started=false,report={passed:false};
try{
 const manifest=JSON.parse(await fs.readFile(path.join(build,'manifest.json')));assert.equal(manifest.okhttp,'4.12.0');
 for(const file of ['app/build/outputs/apk/release/app-release.apk','app/build/outputs/mapping/release/mapping.txt'])assert.equal(manifest.artifacts.filter(r=>r.path===file).length,1,'制品身份清单不完整');
 for(const name of ['MainActivity','RequestRunner','ResultCallback','NetworkStore'])assert.equal(manifest.sources.filter(r=>r.path==='app/src/main/java/dev/androidreserve/network/'+name+'.java').length,1,'源码清单不完整');
 for(const row of [...manifest.sources,...manifest.artifacts])assert.equal(sha(await fs.readFile(path.join(build,row.path))),row.sha256);
 await complete(apkTool,{action:'signature',path:apk});
 const planned=[],javaHooks=[];
 for(const className of [...new Set(okhttpHooks.map(h=>h.className))]){
  const selected=okhttpHooks.filter(h=>h.className===className);
  const queried=await complete(dex,{action:'class',path:apk,className,mappingPath:path.join(build,'app/build/outputs/mapping/release/mapping.txt')});
  const body=JSON.parse(await fs.readFile(path.join(queried.job.dir,'dex.json'))),methodIds=selected.map(h=>{const row=body.methods.find(r=>r.methodName===h.methodName&&JSON.stringify(r.runtimeSelector.argumentTypes)===JSON.stringify(h.argumentTypes));assert.ok(row);return row.methodId;});
  const plan=await complete(dex,{action:'observe-plan',sourceJobId:queried.job.id,methodIds});assert.equal(plan.value.partial,false);
  for(const [i,h]of selected.entries()){const generated=plan.value.groupTemplate.argumentsTemplate.javaHooks[i];assert.equal(generated.returnType,h.returnType);javaHooks.push({...generated,id:h.id,...(h.correlation?{correlation:h.correlation}:{})});}
  planned.push({sourceJobId:queried.job.id,planJobId:plan.job.id,methodIds});
 }
 const reverseList=(await adb(['reverse','--list'])).stdout;assert.ok(!reverseList.includes('tcp:18766')&&!reverseList.includes('tcp:18767'));
 const listeners=(await adb(['shell','ss','-ltn'])).stdout;assert.ok(!/:18767\s/.test(listeners),'连接失败端口已监听，拒绝覆盖目标');
 server=http.createServer((req,res)=>{const status=req.url==='/ok'?200:503,requestId=randomUUID(),body=JSON.stringify({status,message:status===200?'stock-ready':'temporarily-unavailable'});serverRequests.push({requestId,status,path:req.url,bodySha256:sha(body)});res.writeHead(status,{'Content-Type':'application/json','X-Request-ID':requestId});res.end(body);});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(18766,'127.0.0.1',resolve);});
 await adb(['reverse','--no-rebind','tcp:18766','tcp:18766']);reverse=true;
 await adb(['install','-r','--no-incremental',apk]);started=true;await adb(['shell','am','force-stop',packageName]);
 await adb(['shell','am','start','-W','-n',packageName+'/.MainActivity']);
 const pid=Number((await adb(['shell','pidof',packageName])).stdout.trim());assert.ok(pid>0);
 const attached=await complete(frida,{action:'attach',deviceId:serial,pid,rootRead:true}),sessionId=normal(attached.value).session_id;
 const loaded=await complete(frida,{action:'trace-java-group',sessionId,javaHooks,maxEvents:32,objectTtlMs:120000}),scriptId=normal(loaded.value).script_id;
 let status;
 const messages=value=>normal(value).messages.filter(m=>m.script_id===scriptId).map(m=>m.payload);
 for(let i=0;i<40;i++){status=await complete(frida,{action:'status',sessionId});if(messages(status.value).some(e=>e.event==='java-group-ready'))break;await new Promise(r=>setTimeout(r,150));}
 assert.ok(messages(status.value).some(e=>e.event==='java-group-ready'));
 for(const [index,label]of ['HTTP 200','HTTP 503','CONNECTION FAILURE'].entries()){
  const front=(await adb(['shell','dumpsys','activity','activities'])).stdout;assert.ok(front.split('\n').some(line=>/ResumedActivity/.test(line)&&line.includes(packageName+'/')));
  const remote='/data/local/tmp/reserve-okhttp-'+randomUUID()+'.xml';let xml;
  try{await adb(['shell','uiautomator','dump',remote]);xml=(await adb(['shell','cat',remote])).stdout;}finally{await adb(['shell','rm',remote]);}
  await fs.writeFile(path.join(root,'before-'+index+'.xml'),xml);
  const nodes=[...xml.matchAll(/<node\b[^>]*>/g)].map(m=>Object.fromEntries([...m[0].matchAll(/([\w-]+)="([^"]*)"/g)].map(a=>[a[1],a[2]]))),matches=nodes.filter(n=>n.text===label);assert.equal(matches.length,1);
  const b=matches[0].bounds.match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);assert.ok(b);await adb(['shell','input','tap',String(Math.round((+b[1]+ +b[3])/2)),String(Math.round((+b[2]+ +b[4])/2))]);
  for(let i=0;i<50;i++){status=await complete(frida,{action:'status',sessionId});const events=messages(status.value);if(events.filter(e=>e.correlation?.state==='reply-returned').length>=index+1)break;await new Promise(r=>setTimeout(r,150));}
  assert.equal(messages(status.value).filter(e=>e.correlation?.state==='reply-returned').length,index+1);
  const shot=await adb(['shell','screencap -p | base64']);await fs.writeFile(path.join(root,'after-'+index+'.png'),Buffer.from(shot.stdout.replace(/\s/g,''),'base64'));
 }
 const correlated=await complete(framework,{action:'correlate',profile:'okhttp',sourceJobId:status.job.id,scriptId});assert.equal(correlated.value.status,'passed');
 assert.deepEqual(correlated.value.operations.map(o=>o.status),[200,503,-1]);assert.equal(new Set(correlated.value.operations.map(o=>o.callObjectId)).size,3);
 assert.equal(correlated.value.operations[2].result,'java.net.ConnectException');
 for(const operation of correlated.value.operations.filter(o=>o.status>0)){const serverRow=serverRequests.find(r=>r.requestId===operation.httpRequestId);assert.ok(serverRow);assert.equal(operation.status,serverRow.status);assert.equal(sha(operation.result),serverRow.bodySha256);}
 const exported=await complete(evidence,{action:'report',sourceJobId:correlated.job.id});
 const replay=await complete(framework,{action:'correlate',profile:'okhttp',path:exported.value.replayPath});assert.equal(replay.value.status,'passed');assert.equal(replay.value.replay.matchedExpected,true);
 report={passed:true,serial,pid,processIdentity:attached.value.processIdentity,manifest,planned,scriptId,statusJobId:status.job.id,correlationJobId:correlated.job.id,correlation:correlated.value,reportJobId:exported.job.id,replayJobId:replay.job.id,replayMatched:true,serverRequests,records};
}catch(error){report.error=String(error.stack||error);throw error;}
finally{
 const errors=[];
 const attempt=async(fn)=>{try{return await fn();}catch(error){errors.push(String(error));}};
 report.cleanup=await attempt(()=>c.close());
 if(server)await attempt(()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve())));
 if(reverse)await attempt(async()=>{const list=(await adb(['reverse','--list'])).stdout;assert.ok(list.split('\n').some(line=>line.trim().endsWith('tcp:18766 tcp:18766')));await adb(['reverse','--remove','tcp:18766']);assert.ok(!(await adb(['reverse','--list'])).stdout.includes('tcp:18766'));});
 if(started)await attempt(async()=>{await adb(['shell','am','force-stop',packageName]);const result=await run(await tool('adb'),['-s',serial,'shell','pidof',packageName],{timeoutMs:10000});assert.equal(result.code,1);assert.equal(result.stdout.trim(),'');});
 report.cleanupErrors=errors;report.passed&&=!!report.cleanup?.closed&&!errors.length;
 await fs.writeFile(path.join(root,'validation.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({passed:report.passed,error:report.error,root}));if(!report.passed)process.exitCode=1;
}
