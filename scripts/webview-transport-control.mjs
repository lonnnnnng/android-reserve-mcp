// long: 固定公开样本、TLS域名与两个已观察到的IP，有限零重试对照；不改设备DNS/代理/证书配置。
import fs from 'node:fs/promises';
import path from 'node:path';
import { run, tool } from '../src/core/process.js';
const [serial, destination]=process.argv.slice(2);
if(!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(serial||'')||!destination)throw new Error('用法: webview-transport-control.mjs SERIAL NEW_DIRECTORY');
const root=path.resolve(destination);
if(await fs.stat(root).catch(()=>null))throw new Error('保留已有目录: '+root);
await fs.mkdir(root,{recursive:true});
const url='https://raw.githubusercontent.com/android/views-widgets-samples/main/WebView/sampleData/weather.json';
const fields=['http_code','exitcode','errormsg','remote_ip','remote_port','proxy_used','http_version','ssl_verify_result','time_namelookup','time_connect','time_appconnect','time_starttransfer','time_total','size_download','num_retries'];
const report={schema:1,url,serial,httpVersion:'1.1',maxSeconds:20,retries:0,results:[],limitation:'宿主与设备的指定IP HTTP/1.1对照不替代WebView h2验收；代理或实际端点不符时不形成同IP结论'};
const adb=await tool('adb'),curl=await tool('curl');
for(const [family,ip] of [['ipv4','185.199.111.133'],['ipv6','2606:50c0:8000::154']]) {
 for(let round=1;round<=2;round++) {
  const results=await Promise.allSettled(['host','device'].map(async target=>{
   const args=['--disable','--silent','--show-error','--http1.1',family==='ipv4'?'--ipv4':'--ipv6','--connect-timeout','10','--max-time','20','--retry','0','--resolve',`raw.githubusercontent.com:443:${family==='ipv6'?'['+ip+']':ip}`,'--output','/dev/null','--write-out','%{json}',url];
   const startedAt=new Date().toISOString();
   const r=await run(target==='host'?curl:adb,target==='host'?args:['-s',serial,'shell','curl',...args],{timeoutMs:25000,maxBytes:128*1024});
   let data;try{data=JSON.parse(r.stdout);}catch{}
   const metrics=data?Object.fromEntries(fields.filter(k=>data[k]!==undefined).map(k=>[k,data[k]])):null;
   return {target,family,expectedIp:ip,round,startedAt,metrics,process:{code:r.code,timedOut:r.timedOut,truncated:r.truncated},error:!data?r.stderr.slice(0,1000):undefined,endpointMatched:!!data&&data.remote_ip===ip&&data.proxy_used===0};
  }));
  for(const [i,r]of results.entries()){const row=r.status==='fulfilled'?r.value:{target:i?'device':'host',family,round,error:String(r.reason)};report.results.push(row);console.log(JSON.stringify(row));}
  await fs.writeFile(path.join(root,'validation.json'),JSON.stringify(report,null,2));
 }
}
report.completed=report.results.length===8;
report.passed=report.completed&&report.results.every(row=>row.endpointMatched&&row.process.code===0&&!row.process.timedOut&&!row.process.truncated&&row.metrics.http_code===200&&row.metrics.exitcode===0&&row.metrics.ssl_verify_result===0&&row.metrics.size_download===454);
if(!report.passed)process.exitCode=1;
await fs.writeFile(path.join(root,'validation.json'),JSON.stringify(report,null,2));
