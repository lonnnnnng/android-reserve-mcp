import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WebViews,pageSocket,webview,initiatorView } from '../src/core/webview.js';
import { createContext } from '../src/actions.js';
import { cdpFixture } from './cdp-fixture.js';

const wait=async(c,started)=>{for(let i=0;i<200;i++){const j=await c.jobs.get(started.id);if(!['queued','running'].includes(j.state))return{job:j,result:j.result?JSON.parse(await fs.readFile(path.join(j.dir,j.result))):null};await new Promise(r=>setTimeout(r,10));}throw new Error('任务超时');};
test('CDP initiator按真实scriptId/坐标关联，深栈截断不猜测缺失父栈',()=>{
  const view=initiatorView({type:'script',stack:{callFrames:[{scriptId:'1',functionName:'owned',url:'https://owned.invalid/main.js',lineNumber:2,columnNumber:9}],parentId:{id:'missing'}}});
  assert.equal(view.frames[0].lineNumber,2);assert.equal(view.coordinateBase,0);assert.equal(view.partial,true);assert.equal(view.frames.length,1);
});
test('CDP目标限定本地页面路径，外部URL和歧义ID不被连接',()=>{
  assert.equal(pageSocket({id:'owned',webSocketDebuggerUrl:'ws://localhost/devtools/page/owned'},1234),'ws://127.0.0.1:1234/devtools/page/owned');
  for(const url of ['ws://external.invalid/devtools/page/owned','ws://localhost/devtools/browser/owned','ws://localhost/devtools/page/other','ws://u:p@localhost/devtools/page/owned'])assert.throws(()=>pageSocket({id:'owned',webSocketDebuggerUrl:url},1234));
});
test('WebView固定CDP操作真实走WebSocket，采集DOM/脚本/正文并遮蔽鉴权头，取消和关闭释放自己的forward',async()=>{
  const f=await cdpFixture(),root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-cdp-')),c=await createContext({allowedRoots:[root],workspace:path.join(root,'work'),disabled:true,adb:f.adb});
  try{
    const opened=await wait(c,await webview(c,{action:'open',serial:'owned-device',packageName:'dev.owned.app',pid:42}));assert.equal(opened.job.state,'succeeded',opened.job.error);const sessionId=opened.result.sessionId;
    for(const [action,extra,marker]of[['dom',{},'OWNED_DOM'],['source',{scriptId:'1'},'OWNED_SCRIPT'],['body',{requestId:'r'},'OWNED_BODY']]){const result=await wait(c,await webview(c,{action,sessionId,...extra}));assert.equal(result.job.state,'succeeded',result.job.error);assert.match(await fs.readFile(path.join(result.job.dir,result.result.artifact),'utf8'),new RegExp(marker));}
    const network=await wait(c,await webview(c,{action:'network',sessionId}));assert.equal(network.result.requests[0].headers.Authorization,'<redacted>');assert.equal(network.result.requests[0].response.headers['set-cookie'],'<redacted>');
    assert.deepEqual(network.result.states,{pending:0,finished:1,failed:0});
    const controller=new AbortController(),entry=await c.webviews.use(sessionId);const pending=entry.cdp.call('Owned.neverReply',{},controller.signal);controller.abort();await assert.rejects(pending,/取消/);
    await c.webviews.close(sessionId);assert.equal(f.forward,false);assert.equal(c.webviews.entries.size,0);assert.ok(f.received.includes('Network.getResponseBody'));
  }finally{await c.close();await f.close();}
});
test('WebView进程代次变化会关闭会话，转发清理失败时保留句柄供重试',async()=>{
  const f=await cdpFixture(),manager=new WebViews(f.adb);
  try{
    const opened=await manager.open({serial:'owned-device',packageName:'dev.owned.app',pid:42});f.failRemove(true);
    await assert.rejects(manager.close(opened.sessionId),/cleanup/);assert.equal(manager.entries.size,1);f.failRemove(false);await manager.close(opened.sessionId);assert.equal(f.forward,false);
    const next=await manager.open({serial:'owned-device',packageName:'dev.owned.app',pid:42});f.restart();await assert.rejects(manager.use(next.sessionId),/重启/);assert.equal(f.forward,false);
  }finally{await manager.close();await f.close();}
});
test('WebView身份读取被取消不关闭会话，跨PID代次快照拒绝复用',async()=>{
  const f=await cdpFixture();let cancelRead=false,reads=0,race=false;
  const manager=new WebViews(async(serial,args,signal)=>{
    if(cancelRead&&args.join(' ').includes('/stat')){signal?.throwIfAborted();throw new Error('暂时ADB故障');}
    const result=await f.adb(serial,args,signal);
    if(race&&args.join(' ').includes('/stat')&&++reads===1)f.restart();
    return result;
  });
  try{
    const opened=await manager.open({serial:'owned-device',packageName:'dev.owned.app',pid:42});
    const controller=new AbortController();controller.abort();cancelRead=true;
    await assert.rejects(manager.use(opened.sessionId,controller.signal));assert.equal(manager.entries.size,1);assert.equal(f.forward,true);
    await assert.rejects(manager.use(opened.sessionId),/暂时ADB故障/);assert.equal(manager.entries.size,1);
    cancelRead=false;await manager.use(opened.sessionId);race=true;
    await assert.rejects(manager.use(opened.sessionId),/重启/);assert.equal(manager.entries.size,0);assert.equal(f.forward,false);
  }finally{await manager.close();await f.close();}
});
test('CDP保留重定向链和失败终态，脚本超预算标partial',async()=>{
  const f=await cdpFixture({scriptCount:205,networkEvents:[
    {method:'Network.requestWillBeSent',params:{requestId:'redirect',request:{url:'https://owned.invalid/start',method:'GET',headers:{}}}},
    {method:'Network.requestWillBeSent',params:{requestId:'redirect',redirectResponse:{url:'https://owned.invalid/start',status:302},request:{url:'https://owned.invalid/final',method:'GET',headers:{}}}},
    {method:'Network.responseReceived',params:{requestId:'redirect',response:{status:500,mimeType:'text/plain',headers:{}}}},
    {method:'Network.loadingFailed',params:{requestId:'redirect',errorText:'net::ERR_ABORTED',canceled:true}},
  ]}),manager=new WebViews(f.adb);
  try{
    const opened=await manager.open({serial:'owned-device',packageName:'dev.owned.app',pid:42});
    const scripts=await manager.use(opened.sessionId);assert.equal(scripts.cdp.scripts.size,200);assert.equal(scripts.cdp.partial,true);
    const request=scripts.cdp.requests.get('redirect');assert.equal(request.url,'https://owned.invalid/final');assert.deepEqual(request.redirects,[{url:'https://owned.invalid/start',status:302}]);assert.equal(request.response.status,500);assert.deepEqual(request.failure,{errorText:'net::ERR_ABORTED',canceled:true});
    f.broadcast({method:'Owned.oversized',params:{payload:'x'.repeat(4*1024*1024+1)}});await new Promise(r=>setTimeout(r,50));
    assert.equal(scripts.cdp.closed,true);assert.equal(scripts.cdp.partial,true);await manager.close(opened.sessionId);assert.equal(f.forward,false);
  }finally{await manager.close();await f.close();}
});

test('固定CDP样本区分pending、磁盘缓存和Service Worker并保留证据来源', async () => {
  const networkEvents = [
    {method:'Network.requestWillBeSent',params:{requestId:'pending',request:{url:'https://owned.invalid/pending',method:'GET',headers:{}}}},
    ...['disk','worker'].flatMap(requestId => [
      {method:'Network.requestWillBeSent',params:{requestId,request:{url:'https://owned.invalid/'+requestId,method:'GET',headers:{}}}},
      {method:'Network.responseReceived',params:{requestId,response:{status:200,mimeType:'text/plain',headers:{},fromDiskCache:requestId==='disk',fromServiceWorker:requestId==='worker'}}},
      {method:'Network.loadingFinished',params:{requestId,encodedDataLength:10}},
    ]),
  ];
  const f=await cdpFixture({networkEvents}),root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-cdp-origins-')),c=await createContext({allowedRoots:[root],workspace:path.join(root,'work'),disabled:true,adb:f.adb});
  try {
    const opened=await wait(c,await webview(c,{action:'open',serial:'owned-device',packageName:'dev.owned.app',pid:42})),sessionId=opened.result.sessionId;
    const network=await wait(c,await webview(c,{action:'network',sessionId}));
    assert.deepEqual(network.result.states,{pending:1,finished:2,failed:0});
    assert.equal(network.result.requests.find(row=>row.requestId==='disk').response.fromDiskCache,true);
    assert.equal(network.result.requests.find(row=>row.requestId==='worker').response.fromServiceWorker,true);
    const pending=await wait(c,await webview(c,{action:'body',sessionId,requestId:'pending'}));
    assert.equal(pending.job.state,'failed'); assert.ok(!f.received.includes('Network.getResponseBody'));
    const graph=JSON.parse(await fs.readFile(path.join(network.job.dir,'evidence.json')));
    assert.ok(graph.nodes.some(row=>row.kind==='webview-request'&&row.fromDiskCache===true));
    assert.ok(graph.nodes.some(row=>row.kind==='webview-request'&&row.fromServiceWorker===true));
    assert.ok(graph.nodes.filter(row=>row.kind==='webview-request').every(row=>row.observations.some(observation=>observation.source?.file==='result.json')));
  } finally {await c.close();await f.close();}
});

test('requestServedFromCache独立事件进入网络诊断及持久证据',async()=>{
 const f=await cdpFixture({networkEvents:[
  {method:'Network.requestWillBeSent',params:{requestId:'cached',request:{url:'https://owned.invalid/cache',method:'GET',headers:{}}}},
  {method:'Network.requestServedFromCache',params:{requestId:'cached'}},
  {method:'Network.responseReceived',params:{requestId:'cached',response:{status:200,fromDiskCache:false,headers:{}}}},
  {method:'Network.loadingFinished',params:{requestId:'cached'}},
 ]}),root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-cdp-cache-event-')),c=await createContext({allowedRoots:[root],workspace:path.join(root,'work'),disabled:true,adb:f.adb});
 try{const opened=await wait(c,await webview(c,{action:'open',serial:'owned-device',packageName:'dev.owned.app',pid:42}));const network=await wait(c,await webview(c,{action:'network',sessionId:opened.result.sessionId}));assert.equal(network.result.requests[0].servedFromCache,true);assert.equal(network.result.requests[0].diagnostic.source,'cache');const graph=JSON.parse(await fs.readFile(path.join(network.job.dir,'evidence.json')));assert.ok(graph.nodes.some(row=>row.kind==='webview-request'&&row.servedFromCache&&row.diagnostic.source==='cache'));}finally{await c.close();await f.close();}
});

test('正文快照保留缓存诊断，矛盾终态来源不能被合并成成功',async()=>{
 const f=await cdpFixture({networkEvents:[
  {method:'Network.requestWillBeSent',params:{requestId:'cached',request:{url:'https://owned.invalid/cache',method:'GET',headers:{}}}},
  {method:'Network.responseReceived',params:{requestId:'cached',response:{status:200,fromDiskCache:true,fromServiceWorker:false,protocol:'h2',headers:{}}}},
  {method:'Network.loadingFinished',params:{requestId:'cached',encodedDataLength:10}},
 ]}),root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-cdp-cache-body-')),c=await createContext({allowedRoots:[root],workspace:path.join(root,'work'),disabled:true,adb:f.adb});
 try{
  const opened=await wait(c,await webview(c,{action:'open',serial:'owned-device',packageName:'dev.owned.app',pid:42}));
  const body=await wait(c,await webview(c,{action:'body',sessionId:opened.result.sessionId,requestId:'cached'}));assert.equal(body.result.metadata.diagnostic.source,'disk-cache');
  const graph=JSON.parse(await fs.readFile(path.join(body.job.dir,'evidence.json')));assert.ok(graph.nodes.some(row=>row.kind==='webview-request'&&row.diagnostic.source==='disk-cache'));
 }finally{await c.close();await f.close();}
});

test('真实CDP时序与远端信息进入network/body和持久证据',async()=>{
 const f=await cdpFixture({networkEvents:[
  {method:'Network.requestWillBeSent',params:{requestId:'timed',timestamp:100,request:{url:'https://owned.invalid/timing',method:'GET',headers:{}}}},
  {method:'Network.responseReceived',params:{requestId:'timed',timestamp:100.5,response:{status:200,headers:{},protocol:'h2',remoteIPAddress:'192.0.2.1',remotePort:443,connectionReused:false,timing:{requestTime:100,dnsStart:0,dnsEnd:10,connectStart:10,connectEnd:80,sslStart:40,sslEnd:80,sendStart:81,sendEnd:82,receiveHeadersStart:480}}}},
  {method:'Network.loadingFinished',params:{requestId:'timed',timestamp:100.6,encodedDataLength:24}},
 ]}),root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-cdp-timing-')),c=await createContext({allowedRoots:[root],workspace:path.join(root,'work'),disabled:true,adb:f.adb});
 try {
  const opened=await wait(c,await webview(c,{action:'open',serial:'owned-device',packageName:'dev.owned.app',pid:42}));
  const network=await wait(c,await webview(c,{action:'network',sessionId:opened.result.sessionId}));const row=network.result.requests[0];
  assert.equal(row.elapsed.requestToTerminalMs,600);assert.equal(row.elapsed.dnsMs,10);assert.equal(row.elapsed.waitForHeadersMs,398);assert.equal(row.response.remoteIPAddress,'192.0.2.1');
  const body=await wait(c,await webview(c,{action:'body',sessionId:opened.result.sessionId,requestId:'timed'}));assert.deepEqual(body.result.metadata.elapsed,row.elapsed);
  const graph=JSON.parse(await fs.readFile(path.join(body.job.dir,'evidence.json')));assert.ok(graph.nodes.some(n=>n.kind==='webview-request'&&n.elapsed.requestToTerminalMs===600&&n.transport.remoteIPAddress==='192.0.2.1'));
 }finally{await c.close();await f.close();}
});

test('pending观测时长在CDP关闭后冻结，重定向计时不串到下一跳',async()=>{
 const {Cdp}=await import('../src/core/webview.js');let now=1000;
 const c=Object.assign(Object.create(Cdp.prototype),{now:()=>now,requests:new Map(),requestObservations:new WeakMap(),partial:false,pending:new Map(),socket:{close(){}}});
 c.observe('Network.requestWillBeSent',{requestId:'r',timestamp:50,request:{url:'https://owned.invalid/a'}});
 now=1100;assert.equal(c.snapshotRequest(c.requests.get('r')).elapsed.pendingObservedMs,100);
 c.observe('Network.requestWillBeSent',{requestId:'r',timestamp:50.1,redirectResponse:{url:'https://owned.invalid/a',status:302},request:{url:'https://owned.invalid/b'}});
 now=1300;const row=c.snapshotRequest(c.requests.get('r'));assert.equal(row.elapsed.pendingObservedMs,200);assert.equal(row.redirects[0].elapsed.requestToTerminalMs,100);assert.equal(row.redirects[0].elapsed.pendingObservedMs,null);
 c.close();now=9999;assert.equal(c.snapshotRequest(c.requests.get('r')).elapsed.pendingObservedMs,200);
});

test('正文等待期间同requestId被替换或响应改变时拒绝旧元数据拼接',async()=>{
 for(const mode of ['replace','response']) {
  const f=await cdpFixture(),root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-cdp-body-identity-')),c=await createContext({allowedRoots:[root],workspace:path.join(root,'work'),disabled:true,adb:f.adb});
  try {
   const opened=await wait(c,await webview(c,{action:'open',serial:'owned-device',packageName:'dev.owned.app',pid:42})),entry=await c.webviews.use(opened.result.sessionId),call=entry.cdp.call.bind(entry.cdp);
   entry.cdp.call=async(method,...args)=>{
    if(method==='Network.getResponseBody'){
     if(mode==='replace')entry.cdp.observe('Network.requestWillBeSent',{requestId:'r',timestamp:99,request:{url:'https://owned.invalid/other',method:'GET'}});
     else entry.cdp.observe('Network.responseReceived',{requestId:'r',timestamp:99,response:{status:201}});
     return{body:'NEW_BODY',base64Encoded:false};
    }
    return call(method,...args);
   };
   const body=await wait(c,await webview(c,{action:'body',sessionId:opened.result.sessionId,requestId:'r'}));assert.equal(body.job.state,'failed');assert.match(body.job.error,/请求身份或响应已改变/);
   assert.equal(await fs.access(path.join(body.job.dir,'captured.body')).then(()=>true).catch(()=>false),false);
  }finally{await c.close();await f.close();}
 }
});
