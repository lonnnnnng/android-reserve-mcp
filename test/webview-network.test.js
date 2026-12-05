import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyPublicCapture,classifyWebviewRequest} from '../src/core/webview-network.js';
const url='https://owned.invalid/weather.json';
const request=extra=>({requestId:'new',url,method:'GET',encodedDataLength:454,...extra,...(extra.response?{response:{fromDiskCache:false,fromServiceWorker:false,protocol:'h2',...extra.response}}:{})});
test('公网验收隔离旧请求并区分缺失、pending、headers、失败与正文',()=>{
 const classify=(rows,extra={})=>classifyPublicCapture({requests:rows,expectedUrl:url,...extra}).outcome;
 assert.equal(classify([request({finished:true,encodedDataLength:0,response:{status:200}})],{bodyValid:true}),'network-source-unconfirmed');
 assert.equal(classify([]),'request-not-observed');
 assert.equal(classify([request({finished:true,response:{status:200}})],{priorRequestIds:['new']}),'request-not-observed');
 assert.equal(classify([request({})]),'awaiting-response');
 assert.equal(classify([request({response:{status:200}})]),'response-incomplete');
 assert.equal(classify([request({failure:{errorText:'net::ERR_NAME_NOT_RESOLVED'}})]),'loading-failed');
 assert.equal(classify([request({finished:true,response:{status:503}})]),'http-non-200');
 assert.equal(classify([request({finished:true,response:{status:200}})]),'body-not-validated');
 assert.equal(classify([request({finished:true,response:{status:200}})],{bodyValid:false}),'body-invalid-or-unavailable');
 assert.equal(classify([request({finished:true,response:{status:200}})],{bodyValid:true}),'passed');
 for(const extra of [{response:{status:200,fromPrefetchCache:true}},{servedFromCache:true},{response:{status:200,fromDiskCache:true}},{response:{status:200,fromServiceWorker:true}}])assert.equal(classify([request({finished:true,response:{status:200},...extra})],{bodyValid:true}),'cache-or-service-worker');
 assert.equal(classify([request({}),request({requestId:'another'})]),'ambiguous-request');
 assert.equal(classify([request({finished:true,response:{status:200}})],{captureClosed:true,bodyValid:true}),'capture-incomplete');
 assert.equal(classify([request({url:'https://owned.invalid/final',redirects:[{url,status:302}],finished:true,response:{status:200}})],{bodyValid:true}),'redirected-target');
});
test('CDP错误仅依原文分类，不从pending推断DNS或TLS',()=>{
 for(const [errorText,expected]of[['net::ERR_NAME_NOT_RESOLVED','dns'],['net::ERR_CERT_DATE_INVALID','tls'],['net::ERR_ABORTED','canceled'],['net::ERR_CONNECTION_TIMED_OUT','timeout'],['net::ERR_CONNECTION_RESET','connection'],['unknown','other-network']])assert.equal(classifyWebviewRequest(request({failure:{errorText}})).failureCategory,expected);
 assert.equal(classifyWebviewRequest(request({})).failureCategory,null);
});

test('相同请求的矛盾缓存来源保留冲突', async()=>{
 const {mergeEvidenceNode}=await import('../src/core/evidence.js');
 const base={kind:'webview-request',finished:true,status:200,url,method:'GET'};
 const result=mergeEvidenceNode({...base,fromDiskCache:true},{...base,fromDiskCache:false});
 assert.equal(result.partial,true);assert.equal(result.node.terminalConflict,true);assert.equal(result.node.observations.length,2);
});

test('CDP秒、ResourceTiming毫秒和宿主观测时钟分别计算，未知及复用不补造耗时',async()=>{
 const {requestTiming,responseTransport}=await import('../src/core/webview-network.js');
 const response=responseTransport({connectionReused:false,remoteIPAddress:'192.0.2.1',remotePort:443,timing:{requestTime:100,dnsStart:0,dnsEnd:4,connectStart:4,connectEnd:30,sslStart:10,sslEnd:30,sendStart:31,sendEnd:32,receiveHeadersStart:85,secret:'discarded'}});
 const t=requestTiming({timestamp:100,responseTimestamp:100.1,terminalTimestamp:100.2,finished:true,response},{start:500,end:710},900);
 assert.equal(t.requestToResponseMs,100);assert.equal(t.requestToTerminalMs,200);assert.equal(t.observedElapsedMs,210);assert.equal(t.pendingObservedMs,null);assert.equal(t.dnsMs,4);assert.equal(t.tlsMs,20);assert.equal(t.waitForHeadersMs,53);assert.equal(response.timing.secret,undefined);
 const reused=requestTiming({response:{...response,connectionReused:true}},{start:0},100);assert.equal(reused.dnsMs,null);assert.equal(reused.connectMs,null);assert.equal(reused.pendingObservedMs,100);
 const unknown=requestTiming({timestamp:2,responseTimestamp:1,response:{timing:{dnsStart:-1,dnsEnd:-1,sendStart:8,sendEnd:4}}});assert.equal(unknown.requestToResponseMs,null);assert.equal(unknown.dnsMs,null);assert.equal(unknown.sendMs,null);
 assert.deepEqual(responseTransport({remoteIPAddress:'example.com',remotePort:99999,timing:{dnsStart:'0',dnsEnd:Infinity}}),{timing:{}});
});

test('固定窗口同时要求响应头与终态到达，不接受迟到响应',async()=>{
 const {terminalObservedWithin,responseTransport}=await import('../src/core/webview-network.js');
 assert.equal(terminalObservedWithin({finished:true},{end:30999,response:31001},31000),false);
 assert.equal(terminalObservedWithin({finished:true},{end:30999,response:30998},31000),true);
 assert.equal(terminalObservedWithin({failure:{}},{end:30999},31000),true);
 assert.equal(terminalObservedWithin({finished:true},{end:31001,response:30998},31000),false);
 assert.equal(responseTransport({remoteIPAddress:'[2001:db8::1]'}).remoteIPAddress,'2001:db8::1');
});
